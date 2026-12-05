/* Node 纯逻辑测试：node tests/core.test.js（依赖 require 同目录上层 core.js） */
'use strict';
const path = require('path');
require(path.join(__dirname, '..', 'core.js'));
const C = globalThis.Core;

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('  ✗ ' + msg);
  }
}
function eq(a, b, msg) {
  assert(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}

const proc = C.initialProcedure();

/* 1. 标准面板：初始全断、逐步累积 */
const p0 = C.canonicalPanel(proc, 0);
assert(Object.values(p0).every((v) => v === false), '初始面板全部断开');
const p3 = C.canonicalPanel(proc, 3);
eq([p3.main, p3.ups, p3.pdu_a], [true, true, true], '第3步前总电源/UPS/PDU-A 已合上');
assert(p3.fan === false, '第3步前风扇仍断开');

/* 2. 任意位置状态唯一、重复推导结果一致 */
for (let i = 0; i <= proc.steps.length; i++) {
  eq(C.canonicalPanel(proc, i), C.canonicalPanel(proc, i), `第 ${i} 步标准状态重复计算一致`);
}

/* 3. 依赖校验：风扇没开时服务器一步被拦下 */
const beforeServer = C.canonicalPanel(proc, 6);
let c = C.checkStep(proc, 6, beforeServer);
assert(c.ok, '风扇正常合上时第7步可执行');
const bad = C.clone(beforeServer);
bad.fan = false;
c = C.checkStep(proc, 6, bad);
assert(!c.ok && c.diffs.length === 1 && c.diffs[0].switch === 'fan', '风扇断开时第7步报出 fan 差异');
eq(c.diffs[0].expected, true, '差异指出期望合上');
eq(c.diffs[0].actual, false, '差异指出实际断开');

/* 4. 试跑预览：从错误状态起跑，停在第一个不满足的步骤，后续标记跳过 */
const sim = C.simulate(proc, 6, bad);
assert(sim[0].ok === false && sim[0].index === 6, '试跑第7步失败并停住');
assert(sim.slice(1).every((r) => r.skipped), '失败之后的步骤全部标记跳过');
assert(sim[0].panelAfter.fan === false, '试跑不改写输入状态');
const simOk = C.simulate(proc, 0, C.initialPanel(proc));
assert(simOk.every((r) => r.ok === true), '初始状态试跑全程通过');

/* 5. 单步执行产生停止帧，修正后可继续 */
const d = C.newDrill(proc, 't');
for (let i = 0; i < 6; i++) C.stepOnce(d);
C.toggle(d, 'fan');
const stopFrame = C.stepOnce(d);
eq(stopFrame.kind, 'mismatch', '条件不满足产生 mismatch 帧');
assert(stopFrame.stop === true, '停止帧带 stop 标记（回放停在正确位置）');
eq(C.currentStepIndex(d), 6, '停止后步骤指针不前进');
assert(d.status === 'in_progress', '被拦下时演练未结束');
C.fixToExpected(d);
eq(C.currentPanel(d).fan, true, '一键修正把风扇恢复为合上');
C.stepOnce(d);
eq(C.currentStepIndex(d), 7, '修正后第7步执行成功，指针前进');
C.stepOnce(d);
eq(d.status, 'completed', '最后一步执行后演练完成');

/* 6. 跳到中间步骤恢复唯一状态，重复跳转结果一致 */
const d2 = C.newDrill(proc, 't2');
C.stepOnce(d2);
C.stepOnce(d2);
C.jumpTo(d2, 5);
eq(C.currentPanel(d2), C.canonicalPanel(proc, 5), '跳到第5步恢复标准状态');
const snap1 = C.currentPanel(d2);
C.jumpTo(d2, 2);
C.jumpTo(d2, 5);
eq(C.currentPanel(d2), snap1, '反复跳转后第5步状态完全一致');
C.jumpTo(d2, 0);
eq(C.currentPanel(d2), C.initialPanel(proc), '跳回起点等于初始面板');

/* 7. 手动修改与标准状态的偏离检测 */
const d3 = C.newDrill(proc, 't3');
for (let i = 0; i < 4; i++) C.stepOnce(d3);
C.toggle(d3, 'ups');
const dev = C.deviation(d3.proc, C.currentStepIndex(d3), C.currentPanel(d3));
eq(dev.length, 1, '检测到一项偏离');
eq(dev[0].switch, 'ups', '偏离项是 ups');

/* 8. 版本快照：演练保存旧清单，修改清单另存新版本，互不影响 */
const list = [C.initialProcedure()];
const draft = C.draftFrom(list[0]);
draft.steps[0].name = '合总电源（修订）';
const v2 = C.saveVersion(list, draft);
eq(v2.version, 2, '保存产生 v2');
assert(list[0].steps[0].name === '合总电源', 'v1 不可变');
const dOld = C.newDrill(list[0], 'old');
assert(dOld.proc.version === 1 && dOld.proc.steps[0].name === '合总电源', '旧演练保留 v1 快照');
const dNew = C.newDrill(list[1], 'new');
assert(dNew.proc.version === 2 && dNew.proc.steps[0].name.includes('修订'), '新演练使用 v2');
const v3 = C.saveVersion(list, C.draftFrom(v2));
eq(v3.version, 3, '再次保存为 v3');
assert(list.length === 3, '三个版本并存，历史可分别重看');

/* 9. 固定示例可完整构建且包含完整故事线 */
const fanDemo = C.buildFanExample(C.initialProcedure());
const kinds = fanDemo.timeline.map((f) => f.kind);
assert(kinds.includes('manual'), '示例包含手动拨错');
const mm = fanDemo.timeline.find((f) => f.kind === 'mismatch');
assert(mm && mm.stop && mm.diffs[0].switch === 'fan', '示例在服务器一步因风扇停止');
assert(fanDemo.status === 'completed', '修正后示例演练走到完成');
const fix = fanDemo.timeline.find((f) => f.kind === 'fix');
assert(fix && fix.panel.fan === true, '示例包含手动修正恢复');

/* 10. 每个时间线帧都自带面板快照，回放无需重新推导 */
assert(fanDemo.timeline.every((f) => f.panel && typeof f.panel === 'object'), '所有帧自带快照');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
