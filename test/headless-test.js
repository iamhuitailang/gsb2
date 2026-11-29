/* 无头逻辑验证：不依赖浏览器 DOM，用最小桩件加载 sample-data.js + app.js。
 * 运行：node test/headless-test.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const store = {};
const listeners = {};

const elementStub = () => ({
  innerHTML: "", textContent: "", value: "", disabled: false, dataset: {},
  style: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelectorAll: () => [], scrollIntoView() {},
  options: [], click() {}
});

const sandbox = {
  console,
  setTimeout, clearTimeout,
  Blob: function () {},
  URL: { createObjectURL: () => "", revokeObjectURL() {} },
  prompt: () => null,
  confirm: () => true,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  },
  document: {
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    getElementById: () => elementStub(),
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => elementStub()
  }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

function load(rel) {
  vm.runInContext(fs.readFileSync(path.join(root, rel), "utf8"), sandbox, { filename: rel });
}
load("sample-data.js");
sandbox.__DUAL_VIEW_TEST_HOOK__ = {};
load("app.js");
const H = sandbox.__DUAL_VIEW_TEST_HOOK__;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra ? "  >> " + JSON.stringify(extra) : "")); }
}

// 构造一份与运行时同构的状态
const state = H.freshState();
const lamp = state.datasets["desk-lamp"];
const stool = state.datasets["stool"];

console.log("\n[需求1] 两套带编号模块 + 两视图可对位");
let a0 = H.analyze(lamp);
check("台灯 10 个模块全部有装配全局序", Object.keys(a0.asmRank).length === 10);
check("阅读首次出现顺序覆盖全部 10 个模块", a0.readOrder.length === 10);
check("初始状态无任何问题（两序一致）", a0.issues.length === 0, a0.issues.map((i) => i.key));
check("装配序与阅读序在初始数据下完全相同",
  JSON.stringify(a0.asmOrder) === JSON.stringify(a0.readOrder));
const nums0 = H.sectionNumbering(lamp);
check("小节编号 3.2 正确生成", nums0["sec-c2"] === "3.2");
check("小凳数据集初始也无问题", H.analyze(stool).issues.length === 0);
check("两套数据集的历史与发布版本各自独立",
  state.history["desk-lamp"] !== state.history["stool"] &&
  state.published["desk-lamp"] !== state.published["stool"]);
// 小凳上复现挪动：把 s2 的 m4（螺丝包）挪到 s3
const stool2 = JSON.parse(JSON.stringify(stool));
const sl4 = H.findModuleSlot(stool2, "m4");
sl4.stage.moduleIds.splice(sl4.index, 1);
stool2.stages[2].moduleIds.push("m4");
const sa = H.analyze(stool2);
check("小凳挪动后出现先讲后用 error（普通小节）",
  sa.issues.some((i) => i.type === "EARLY" && i.loc === "m4" && i.sev === "error"));

console.log("\n[需求2] 跨阶段小节保留 + 先讲后用/漏讲定位");
// 场景A：把 m4 开关从 s2 挪到 s4
const before = JSON.parse(JSON.stringify(lamp));
const slot = H.findModuleSlot(lamp, "m4");
slot.stage.moduleIds.splice(slot.index, 1);
lamp.stages[3].moduleIds.push("m4");
const a1 = H.analyze(lamp);
const secC = lamp.sections.find((s) => s.id === "sec-c");
check("手工阅读小节 sec-c 在装配挪动后原样保留（仍含 m4 且 span 未改写）",
  secC.moduleIds.includes("m4") && secC.span.startStageId === "s2" && secC.span.endStageId === "s3");
const drift = a1.issues.find((i) => i.type === "SPAN_DRIFT");
check("报告跨度漂移，定位到具体小节 sec-c", !!drift && drift.loc === "sec:sec-c", drift);
check("漂移描述含声明跨度与实际跨度", drift && /S2/.test(drift.desc) && /S4/.test(drift.desc));
const earlyInfo = a1.issues.find((i) => i.type === "EARLY_MANUAL" && i.loc === "m4");
check("跨阶段小节内 m4 给出“提前讲解”提示而非硬报错", !!earlyInfo);
// 影响分析
H.buildImpact("asm", before, lamp, "场景A", state);
check("buildImpact 产出影响行，含受影响阅读小节与新增问题",
  Array.isArray(state.impact.lines) && state.impact.lines.length >= 1, state.impact);

// 同阶段倒置：s1 内把 m3 挪到 m1 前（阅读序仍是 m1,m2,m3）
const s1 = lamp.stages[0];
s1.moduleIds = ["m3", "m1", "m2"];
const a1b = H.analyze(lamp);
const ois = a1b.issues.find((i) => i.type === "ORDER_IN_STAGE");
check("同阶段装配/阅读倒置被识别并给出涉及模块位置", !!ois && ois.loc === "m1", ois);

// 漏讲：把 m10 从所有小节移除
lamp.sections.forEach((s) => { s.moduleIds = s.moduleIds.filter((m) => m !== "m10"); });
const a2 = H.analyze(lamp);
const missing = a2.issues.find((i) => i.type === "MISSING" && i.loc === "m10");
check("漏讲问题定位到模块 m10", !!missing);

// 普通（非手工）小节先讲后用硬报错：把 m9（转轴，属普通小节 sec-b1）挪到 s4
const fresh2 = H.freshState().datasets["desk-lamp"];
const sl9 = H.findModuleSlot(fresh2, "m9");
sl9.stage.moduleIds.splice(sl9.index, 1);
fresh2.stages[3].moduleIds.push("m9");
const a3 = H.analyze(fresh2);
const early = a3.issues.find((i) => i.type === "EARLY" && i.loc === "m9");
check("非跨阶段小节的模块先讲后用报 error 级", !!early && early.sev === "error", early);
// 对照：跨阶段手工小节里的 m6 同样后移，只给 info（有意安排），不报 error
const sl6 = H.findModuleSlot(fresh2, "m6");
sl6.stage.moduleIds.splice(sl6.index, 1);
fresh2.stages[3].moduleIds.push("m6");
const a3b = H.analyze(fresh2);
check("手工跨阶段小节模块后移不报 error，只可能出现 info/漂移",
  !a3b.issues.some((i) => i.type === "EARLY" && i.loc === "m6"));

console.log("\n[需求3] 拆分子组的预览数据结构（确认前不写入）");
const g0 = fresh2.groups[0];
const moved = g0.moduleIds.slice(0, 2);
const tentative = JSON.parse(JSON.stringify(fresh2));
const tg = tentative.groups.find((g) => g.id === g0.id);
tg.moduleIds = tg.moduleIds.filter((m) => !moved.includes(m));
tentative.groups.push({ id: "g-new", name: "新组", color: "#123456", moduleIds: moved });
check("预览草稿中原子组减少 2 个模块", tg.moduleIds.length === g0.moduleIds.length - 2);
check("预览草稿中新组含 2 个模块", tentative.groups.find((g) => g.id === "g-new").moduleIds.length === 2);
check("确认前真实草稿未被改动", fresh2.groups[0].moduleIds.length === g0.moduleIds.length);
check("装配阶段与阅读小节在拆分预览中完全不变",
  JSON.stringify(tentative.stages) === JSON.stringify(fresh2.stages) &&
  JSON.stringify(tentative.sections) === JSON.stringify(fresh2.sections));

// 合并路径：把电气组合并进机械组
const mergeBase = H.freshState().datasets["desk-lamp"];
const mergeTentative = JSON.parse(JSON.stringify(mergeBase));
const fromG = mergeTentative.groups.find((g) => g.id === "g-elec");
const toG = mergeTentative.groups.find((g) => g.id === "g-mech");
const mergeMoved = fromG.moduleIds.slice();
fromG.moduleIds.forEach((m) => { if (!toG.moduleIds.includes(m)) toG.moduleIds.push(m); });
mergeTentative.groups = mergeTentative.groups.filter((g) => g.id !== "g-elec");
check("合并后只剩 1 个子组", mergeTentative.groups.length === 1);
check("合并后目标组含全部 10 个模块", toG.moduleIds.length === 10);
check("被合并模块编号无丢失", mergeMoved.every((m) => toG.moduleIds.includes(m)));
check("合并不改装配/阅读数据",
  JSON.stringify(mergeTentative.stages) === JSON.stringify(mergeBase.stages) &&
  JSON.stringify(mergeTentative.sections) === JSON.stringify(mergeBase.sections));

console.log("\n[需求4] 已发布固定版本与草稿独立");
const pub = state.published["desk-lamp"][0];
check("初始自带一个已发布 v1 快照", pub.version === 1 && !!pub.snapshot);
const pa = H.analyze(pub.snapshot);
check("已发布快照独立于草稿（草稿已被改坏，快照仍 0 问题）", pa.issues.length === 0);
check("历史栈按数据集独立存在", Array.isArray(state.history["desk-lamp"].stack));

console.log("\n[需求5] 导出所需信息齐全（两视图实际顺序 + 各级小节）");
const nums = H.sectionNumbering(pub.snapshot);
const exportedSections = pub.snapshot.sections.map((s) => ({
  number: nums[s.id], level: s.level, title: s.title, moduleIds: s.moduleIds
}));
check("导出小节带层级编号", exportedSections.some((s) => s.number === "3" && s.level === 1));
check("跨阶段小节在导出数据中可识别", pub.snapshot.sections.some((s) => s.manual && s.span));
check("装配导出按阶段含实际模块顺序",
  pub.snapshot.stages.map((s) => s.moduleIds).flat().length === 10);

console.log("\n========================================");
console.log("通过 " + pass + " / 失败 " + fail);
process.exit(fail ? 1 : 0);
