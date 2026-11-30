/*
 * Node 纯逻辑测试（零依赖，node test/engine.test.js 即可）
 * 覆盖：时间码、三种重叠规则、空白闭嘴、平滑过渡确定性、
 *       帧导出与原始时间点对回、清单解析、告警。
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ctx = { globalThis: {}, console, Math, JSON, Date, parseInt, parseFloat, isNaN, Number, String, Array, Object, Set, Map };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ["shapes.js", "engine.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", f), "utf8"), ctx, { filename: f });
}
const { shapes, engine } = ctx.LS;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ✓ " + name); }
  catch (e) { failed++; console.error("  ✗ " + name + "\n    " + e.message); }
}
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg || "") + `\n      expected ${e}\n      got      ${a}`);
}
function approx(a, b, eps = 1e-6) { if (Math.abs(a - b) > eps) throw new Error(`expected ${b}, got ${a}`); }

const C = (id, start, end, viseme = "C", transition) => ({ id, start, end, viseme, transition });

console.log("时间码");
test("formatTimecode 分:秒.毫秒 / 小时", () => {
  eq(engine.formatTimecode(0), "0:00.000");
  eq(engine.formatTimecode(83.45), "1:23.450");
  eq(engine.formatTimecode(3723.5), "1:02:03.500");
});
test("parseTimecode 支持纯秒 / 冒号 / 逗号毫秒", () => {
  approx(engine.parseTimecode("12.345"), 12.345);
  approx(engine.parseTimecode("1:23.4"), 83.4);
  approx(engine.parseTimecode("1:02:03,500"), 3723.5);
  eq(engine.parseTimecode("bad"), null);
});

console.log("重叠规则");
test("later：后者覆盖，前段在重叠点裁断", () => {
  const out = engine.normalizeCues([C("a", 0, 2, "B"), C("b", 1, 3, "D")], "later");
  eq(out.map((c) => [c.id, c.start, c.end]), [["a", 0, 1], ["b", 1, 3]]);
});
test("earlier：前者优先，后段推到前段结尾", () => {
  const out = engine.normalizeCues([C("a", 0, 2, "B"), C("b", 1, 3, "D")], "earlier");
  eq(out.map((c) => [c.id, c.start, c.end]), [["a", 0, 2], ["b", 2, 3]]);
});
test("split：重叠中点平分", () => {
  const out = engine.normalizeCues([C("a", 0, 2, "B"), C("b", 1, 3, "D")], "split");
  eq(out.map((c) => [c.id, c.start, c.end]), [["a", 0, 1.5], ["b", 1.5, 3]]);
});
test("完全包含与多段连续重叠不会产生反向或零长段", () => {
  for (const rule of ["later", "earlier", "split"]) {
    const out = engine.normalizeCues([C("a", 0, 5), C("b", 1, 2), C("c", 2, 6), C("d", 5.5, 7)], rule);
    for (let i = 1; i < out.length; i++) {
      if (out[i].start < out[i - 1].start) throw new Error(rule + " 未排序");
      if (out[i].start < out[i - 1].end - 1e-9) throw new Error(rule + " 仍有重叠");
      if (out[i].end <= out[i].start) throw new Error(rule + " 出现零长段");
    }
  }
});
test("findOverlaps 标出重叠双方", () => {
  const r = engine.findOverlaps([C("a", 0, 2), C("b", 1, 3), C("d", 4, 5)]);
  eq([...r.ids].sort(), ["a", "b"]);
  eq(r.overlaps.length, 1);
});

console.log("分段与查询");
test("空白区回到 A 闭嘴，且首尾都是 gap", () => {
  const norm = engine.normalizeCues([C("a", 1, 2, "D")], "later");
  const segs = engine.buildSegments(norm, { defaultTransition: 0.08, endTime: 3 });
  eq(segs[0].viseme, "A");
  eq(segs[0].kind, "gap");
  eq(segs[segs.length - 1].viseme, "A");
  eq(engine.shapeAt(segs, 0.5).viseme, "A");
  eq(engine.shapeAt(segs, 2.5).viseme, "A");
});
test("过渡区在起止之间做插值，进入稳态后等于目标嘴型", () => {
  const segs = engine.buildSegments([C("a", 1, 2, "D", 0.1)], { defaultTransition: 0, endTime: 3 });
  const at = (t) => engine.shapeAt(segs, t);
  eq(at(1).inTransition, true);
  approx(at(1).params.open, shapes.mouthParams("A").open);
  const mid = at(1.05);
  eq(mid.inTransition, true);
  if (!(mid.params.open > shapes.mouthParams("A").open && mid.params.open < shapes.mouthParams("D").open))
    throw new Error("过渡中间值应介于两嘴型之间");
  eq(at(1.5).viseme, "D");
  approx(at(1.5).params.open, shapes.mouthParams("D").open);
});
test("同一时间点重复查询结果完全相同（无播放历史依赖）", () => {
  const segs = engine.buildSegments(engine.normalizeCues([C("a", 0.5, 1.5, "F", 0.2)], "later"), { endTime: 2 });
  const r1 = engine.shapeAt(segs, 0.73);
  const r2 = engine.shapeAt(segs, 0.73);
  eq(r1, r2);
});
test("过渡时长不超过段长的一半", () => {
  const segs = engine.buildSegments([C("a", 1, 1.1, "D", 1)], { defaultTransition: 1, endTime: 2 });
  const cue = segs.find((s) => s.kind === "cue");
  if (cue.transitionEnd - cue.transitionStart > 0.05 + 1e-9) throw new Error("过渡被限制在段长一半内");
});

console.log("逐帧导出");
test("帧时间点严格为 i / fps，可对回原始时间", () => {
  const segs = engine.buildSegments(engine.normalizeCues([C("a", 0, 1, "D")], "later"), { endTime: 1 });
  const frames = engine.buildFrames(segs, 24, 1);
  eq(frames.length, 24);
  approx(frames[10].time, 10 / 24);
  eq(frames[10].timecode, engine.formatTimecode(10 / 24));
  eq(frames[0].viseme, "D");
  eq(frames[23].mouth.open, shapes.mouthParams("D").open);
});
test("无安排时整段导出 A 闭嘴帧", () => {
  const segs = engine.buildSegments([], { endTime: 0.5 });
  const frames = engine.buildFrames(segs, 10, 0.5);
  eq(frames.length, 5);
  eq(frames.every((f) => f.viseme === "A"), true);
});

console.log("清单解析");
test("CSV 带表头与别名", () => {
  const csv = "start,end,viseme\n0.1,0.5,wide\n0.5,0.9,smile";
  const { cues, errors } = engine.parseCueText(csv);
  eq(errors, []);
  eq(cues.map((c) => c.viseme), ["D", "E"]);
  approx(cues[0].start, 0.1);
});
test("JSON 支持 duration 字段与未知符号回退 A", () => {
  const json = JSON.stringify({ cues: [{ start: 0, duration: 0.5, shape: "oo" }, { start: 1, end: 2, shape: "z" }] });
  const { cues, errors } = engine.parseCueText(json);
  eq(cues.map((c) => [c.viseme, c.end]), [["F", 0.5], ["A", 2]]);
  if (!errors.some((e) => e.includes("无法识别"))) throw new Error("应报告未知符号");
});
test("跳过坏行并给错误", () => {
  const { cues, errors } = engine.parseCueText("0.5,0.2,A\n1,2,B");
  eq(cues.length, 1);
  if (!errors.length) throw new Error("坏行必须报错");
});

console.log("告警");
test("超时长、过短、重叠、长度差都能标出", () => {
  const cues = [C("a", 0, 0.02, "D"), C("b", 0.01, 1.2, "E")];
  const w = engine.computeWarnings(cues, 1.0, 0.9, 0.05);
  const types = w.map((x) => x.type).sort();
  ["overlap", "short", "over", "altOver", "length"].forEach((t) => {
    if (!types.includes(t)) throw new Error("缺少告警类型 " + t);
  });
});
test("等长录音给出 ok 级长度提示", () => {
  const w = engine.computeWarnings([C("a", 0, 0.5)], 1, 1, 0.05);
  eq(w.find((x) => x.type === "length").level, "ok");
});

console.log(`\n${passed} 通过, ${failed} 失败`);
process.exit(failed ? 1 : 0);
