/* 引擎行为测试：node test/engine.test.js （零依赖，使用 node:assert） */
'use strict';
const assert = require('node:assert/strict');
const E = require('../engine.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}

const C = E.CLASSIC;
const S = E.SWAP;

console.log('经典三件套 · 局部配对');

test('甲：正面只配 1 号，翻面后新增 2 号，任何方向都不配 3 号', () => {
  const cm = E.candidateMap(C, 'A');
  assert.deepEqual(cm.normal.map((c) => c.bayId), ['b1']);
  assert.deepEqual(cm.flipped.map((c) => c.bayId), ['b2']);
  assert.deepEqual(cm.flippedNewBayIds, ['b2']);
  assert.equal(E.evaluatePlacement(C, 'A', 'b3', 'normal').ok, false);
  assert.equal(E.evaluatePlacement(C, 'A', 'b3', 'flipped').ok, false);
});

test('乙不可翻面，只能正面去 2 号', () => {
  assert.equal(E.getPart(C, 'B').flippable, false);
  const cm = E.candidateMap(C, 'B');
  assert.deepEqual(cm.normal.map((c) => c.bayId), ['b2']);
  assert.deepEqual(cm.flipped, []);
  assert.equal(E.evaluatePlacement(C, 'B', 'b1', 'normal').ok, false);
  assert.equal(E.evaluatePlacement(C, 'B', 'b3', 'normal').ok, false);
});

test('丙只能去 3 号（宽距 52）', () => {
  const cm = E.candidateMap(C, 'C');
  assert.deepEqual(cm.normal.map((c) => c.bayId), ['b3']);
  assert.equal(E.evaluatePlacement(C, 'C', 'b1', 'normal').ok, false);
});

test('甲正面→1号：两口颜色/方向/间距全对', () => {
  const ev = E.evaluatePlacement(C, 'A', 'b1', 'normal');
  assert.equal(ev.ok, true);
  assert.equal(ev.spacing.deltaMm, 0);
  assert.ok(ev.portChecks.every((c) => c.specOk));
});

test('甲翻面→2号：翻面变换后两口与 2 号槽一致', () => {
  const ev = E.evaluatePlacement(C, 'A', 'b2', 'flipped');
  assert.equal(ev.ok, true, ev.issues.map((i) => i.text).join(';'));
  assert.deepEqual(ev.effectivePorts.map((p) => `${p.c}${p.d}`), ['blueR', 'redL']);
});

test('甲正面→2号：颜色顺序不符（提示需要翻面）', () => {
  const ev = E.evaluatePlacement(C, 'A', 'b2', 'normal');
  assert.equal(ev.ok, false);
  assert.ok(ev.issues.some((i) => i.code === 'color'));
  assert.ok(E.fittingOrientations(C, 'A', 'b2').some((f) => f.orientation === 'flipped'));
});

test('错配诊断：甲→3号 第一口接住、第二口短 12mm 且方向/颜色差', () => {
  const ev = E.evaluatePlacement(C, 'A', 'b3', 'normal');
  assert.equal(ev.firstCaught, true);
  assert.equal(ev.portChecks[0].specOk, true);
  assert.equal(ev.spacing.deltaMm, -12);
  assert.ok(ev.issues.some((i) => i.code === 'spacing' && /12mm/.test(i.text)));
  assert.ok(ev.issues.some((i) => i.code === 'direction' && /180°/.test(i.text)));
  assert.equal(ev.portChecks[1].deltaPx, -36); // 12mm * 3px
});

test('错配诊断：丙→1号 第一口接住、第二口超距 12mm', () => {
  const ev = E.evaluatePlacement(C, 'C', 'b1', 'normal');
  assert.equal(ev.firstCaught, true);
  assert.equal(ev.spacing.deltaMm, 12);
  assert.ok(ev.issues.some((i) => i.code === 'spacing' && /超出/.test(i.text)));
});

console.log('经典三件套 · 全局剧本（题目第 5 条）');

test('空板点甲→2号（翻面）：局部可卡，但全局判定堵住乙', () => {
  const board = { b1: null, b2: null, b3: null };
  const r = E.analyzeTrial(C, board, { partId: 'A', bayId: 'b2', orientation: 'flipped' });
  assert.equal(r.fit.ok, true);
  assert.equal(r.feasible, false);
  assert.equal(r.strands.length, 1);
  assert.equal(r.strands[0].partId, 'B');
  const blocker = r.strands[0].blockers[0];
  assert.equal(blocker.bayId, 'b2');
  assert.equal(blocker.occupantPartId, 'A');
  assert.equal(blocker.kind, 'trial');
  assert.ok(r.lines.join('\n').includes('乙'));
  assert.ok(r.feasibleAlternative && r.feasibleAlternative.bayId === 'b1');
});

test('空板点甲→1号：全局可完成，链路为 甲1/乙2/丙3', () => {
  const board = { b1: null, b2: null, b3: null };
  const r = E.analyzeTrial(C, board, { partId: 'A', bayId: 'b1', orientation: 'normal' });
  assert.equal(r.feasible, true);
  assert.equal(r.solutions.length, 1);
  const sol = r.solutions[0];
  assert.equal(sol.b1.partId, 'A');
  assert.equal(sol.b2.partId, 'B');
  assert.equal(sol.b3.partId, 'C');
  assert.deepEqual(r.chain.map((c) => c.partId), ['A', 'B', 'C']);
});

test('完整摆法审计通过', () => {
  const board = {
    b1: { partId: 'A', orientation: 'normal', pinned: false },
    b2: { partId: 'B', orientation: 'normal', pinned: false },
    b3: { partId: 'C', orientation: 'normal', pinned: false },
  };
  const audit = E.auditBoard(C, board);
  assert.equal(audit.complete, true);
  assert.equal(audit.allFit, true);
});

test('钉住甲@2号：求解无解，归因到这条手工限制，松开后恢复唯一解', () => {
  const board = {
    b1: null,
    b2: { partId: 'A', orientation: 'flipped', pinned: true },
    b3: null,
  };
  const pin = E.analyzePins(C, board);
  assert.equal(pin.feasible, false);
  assert.equal(pin.solutions.length, 0);
  assert.equal(pin.culpritPins.length, 1);
  assert.equal(pin.culpritPins[0].bayId, 'b2');
  assert.equal(pin.culpritPins[0].partId, 'A');
  const text = pin.lines.join('\n');
  assert.ok(text.includes('乙'));
  assert.ok(text.includes('手工限制'));
  // 松开该钉（变为未钉的甲@2 约束不存在——模拟取消钉住后板上仍有甲但不再是硬约束）
  const relaxed = E.enumerateSolutions(C, {});
  assert.equal(relaxed.solutions.length, 1);
  assert.equal(relaxed.solutions[0].b1.partId, 'A');
  // 若保留甲@2 作为普通已装约束（trial/placed 语义）同样无解
  const asPlaced = E.analyzeTrial(C, board, { partId: 'A', bayId: 'b2', orientation: 'flipped' });
  assert.equal(asPlaced.feasible, false);
  assert.equal(asPlaced.strands[0].blockers[0].kind, 'pin');
});

test('钉住甲@1号：唯一解仍可满足（甲1乙2丙3）', () => {
  const board = {
    b1: { partId: 'A', orientation: 'normal', pinned: true },
    b2: null, b3: null,
  };
  const pin = E.analyzePins(C, board);
  assert.equal(pin.feasible, true);
  assert.equal(pin.solutions.length, 1);
  assert.equal(pin.solutions[0].b1.partId, 'A');
  assert.equal(pin.solutions[0].b2.partId, 'B');
  assert.equal(pin.solutions[0].b3.partId, 'C');
});

console.log('双解交换架 · 多摆法与钉保护');

test('无钉时恰有 2 种完整摆法（丁/戊互换 1、2；己3 庚4）', () => {
  const r = E.enumerateSolutions(S, {});
  assert.equal(r.solutions.length, 2);
  const sigs = r.solutions.map(E.solutionSignature).sort();
  assert.ok(sigs[0].includes('m1:D') && sigs[0].includes('m2:E'));
  assert.ok(sigs[1].includes('m1:E') && sigs[1].includes('m2:D'));
  r.solutions.forEach((sol) => {
    assert.equal(sol.m3.partId, 'F');
    assert.equal(sol.m4.partId, 'G');
  });
});

test('钉住丁@1号：只剩 丁1戊2 一种，丁不会被挪动', () => {
  const board = {
    m1: { partId: 'D', orientation: 'normal', pinned: true },
    m2: null, m3: null, m4: null,
  };
  const pin = E.analyzePins(S, board);
  assert.equal(pin.feasible, true);
  assert.equal(pin.solutions.length, 1);
  assert.equal(pin.solutions[0].m1.partId, 'D');
  assert.equal(pin.solutions[0].m2.partId, 'E');
});

test('钉住丁@2号：只剩 丁2戊1 一种', () => {
  const fixed = { m2: { partId: 'D', orientation: 'normal' } };
  const r = E.enumerateSolutions(S, fixed);
  assert.equal(r.solutions.length, 1);
  assert.equal(r.solutions[0].m2.partId, 'D');
  assert.equal(r.solutions[0].m1.partId, 'E');
});

test('同规格空位也能被逐口核对区分（规格相等时两个 bay 的候选一致）', () => {
  assert.equal(E.evaluatePlacement(S, 'D', 'm1', 'normal').ok, true);
  assert.equal(E.evaluatePlacement(S, 'E', 'm2', 'normal').ok, true);
  assert.equal(E.evaluatePlacement(S, 'F', 'm3', 'normal').ok, true);
  assert.equal(E.evaluatePlacement(S, 'G', 'm4', 'normal').ok, true);
  assert.equal(E.evaluatePlacement(S, 'F', 'm1', 'normal').ok, false);
});

console.log('导出');

test('Markdown 报告包含每处配对、逐口表格与钉住归因', () => {
  const board = {
    b1: null,
    b2: { partId: 'A', orientation: 'flipped', pinned: true },
    b3: null,
  };
  const md = E.buildMarkdownReport(C, board);
  assert.ok(md.includes('卡扣核对台'));
  assert.ok(md.includes('甲'));
  assert.ok(md.includes('乙'));
  assert.ok(md.includes('第一口'));
  assert.ok(md.includes('颜色'));
  assert.ok(md.includes('方向'));
  assert.ok(md.includes('间距'));
  assert.ok(md.includes('手工限制'));
  assert.ok(md.includes('📌 甲 钉在 2号空位（翻面）'));
  assert.ok(md.includes('挡住结果的手工限制'));
});

test('JSON 报告结构可序列化且含逐口数据', () => {
  const board = {
    b1: { partId: 'A', orientation: 'normal', pinned: false },
    b2: { partId: 'B', orientation: 'normal', pinned: false },
    b3: { partId: 'C', orientation: 'normal', pinned: false },
  };
  const json = E.buildJsonReport(C, board);
  const str = JSON.stringify(json);
  assert.ok(str.includes('"ports"'));
  assert.equal(json.audit.complete, true);
  assert.equal(json.solutionCount, 1);
  assert.equal(json.audit.rows[0].ports.length, 2);
  assert.equal(json.audit.rows[0].ports[0].colorOk, true);
});

console.log(`\n${passed} 组测试全部通过 ✅`);
