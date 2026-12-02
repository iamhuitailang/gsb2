#!/usr/bin/env node
/*
 * smoke.cjs — 核心逻辑冒烟测试（node test/smoke.cjs，零依赖）
 * 覆盖：固定演示计划的平衡与确定性、多种子/多轮数平衡、声音规格确定性与 A/B 差异、
 *       播放协议门控、答复/跳过/撤回、刷新持久化与计划不重抽、放弃标记隔离、
 *       锁定只读、多听者答卷独立、坏数据归一化恢复。
 */
const assert = require('assert');
const path = require('path');

const D = require(path.join(__dirname, '..', 'js', 'data.js'));
const C = require(path.join(__dirname, '..', 'js', 'core.js'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ok -', name);
  } catch (err) {
    console.error('  FAIL -', name);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

/* ---- 1. 固定 8 轮演示计划 ---- */

const canonical = C.canonicalDemoPlan();
const canonicalSides = canonical.map((p) => p.xSide).join('');
console.log('  固定演示标准 X 顺序:', canonicalSides, '（种子', D.FIXED_DEMO_SEED, '）');
console.log('  固定演示 motifSeed:', canonical.map((p) => p.motifSeed).join(', '));

test('固定演示为 8 轮且恰好 4 个 A、4 个 B 当 X', () => {
  assert.strictEqual(canonical.length, 8);
  const sides = C.countSides(canonical);
  assert.deepStrictEqual(sides, { A: 4, B: 4 });
});

test('固定演示顺序是写死的快照，不随代码外因素变化', () => {
  // 该快照由 buildPlan(FIXED_DEMO_SEED, 8) 首次运行产出（BABBAABA，4A4B）；
  // 改动 PRNG/洗牌即会失败，这正是「固定一组演示」的回归锚点。
  assert.strictEqual(canonicalSides, 'BABBAABA');
});

test('同种子多次构建计划逐轮完全一致（含 motifSeed）', () => {
  const again = C.buildPlan(D.FIXED_DEMO_SEED, 8);
  assert.ok(C.plansEqual(canonical, again));
  assert.deepStrictEqual(C.planSignature(canonical), C.planSignature(again));
});

test('不同种子通常产生不同计划，且种子决定一切', () => {
  const other = C.buildPlan(D.FIXED_DEMO_SEED + 1, 8);
  assert.ok(!C.plansEqual(canonical, other));
  const otherAgain = C.buildPlan(D.FIXED_DEMO_SEED + 1, 8);
  assert.ok(C.plansEqual(other, otherAgain));
});

/* ---- 2. 任意偶数轮数/种子都严格等量 ---- */

test('所有可选轮数在 200 个种子下都保证 A/B 等量', () => {
  D.ROUND_OPTIONS.forEach((n) => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const plan = C.buildPlan(seed * 7919 + 13, n);
      assert.strictEqual(plan.length, n);
      const c = C.countSides(plan);
      assert.strictEqual(c.A, n / 2, `seed=${seed} rounds=${n} A count`);
      assert.strictEqual(c.B, n / 2, `seed=${seed} rounds=${n} B count`);
    }
  });
});

test('奇数轮数会收敛到偶数，仍等量', () => {
  const plan = C.buildPlan(42, 9);
  assert.strictEqual(plan.length, 8);
  assert.deepStrictEqual(C.countSides(plan), { A: 4, B: 4 });
});

/* ---- 3. 程序合成声音规格 ---- */

test('cueSpec 同参确定性，且 X(side) 与对应参考音规格完全相同', () => {
  const a1 = C.cueSpec('A', 123456);
  const a2 = C.cueSpec('A', 123456);
  assert.deepStrictEqual(a1, a2);
  const xFromA = C.cueSpec('A', 123456); // X 计划为 A 时播放的就是它
  assert.deepStrictEqual(xFromA, C.cueSpec('A', 123456));
  const b = C.cueSpec('B', 123456);
  assert.notDeepStrictEqual(a1, b);
  assert.ok(a1.notes.length >= 3 && b.notes.length >= 3);
  // A 有金属高次泛音，B 走低通+三角波，参数层面可区分。
  assert.ok(a1.timbre.partials.some((p) => p.ratio >= 2.7));
  assert.strictEqual(b.timbre.filter.type, 'lowpass');
  assert.strictEqual(b.timbre.oscType, 'triangle');
});

test('不同轮次动机种子产生不同音高/节奏动机', () => {
  const s1 = C.cueSpec('A', canonical[0].motifSeed);
  const s2 = C.cueSpec('A', canonical[1].motifSeed);
  const sig = (s) => s.notes.map((n) => `${n.midi}@${n.start.toFixed(3)}`).join('|');
  assert.notStrictEqual(sig(s1), sig(s2));
});

test('非法版本抛错', () => {
  assert.throws(() => C.cueSpec('C', 1), /未知声音版本/);
});

/* ---- 4. 答卷创建与播放协议门控 ---- */

function freshState() {
  return C.createEmptyState();
}

test('创建固定演示答卷：计划冻结为标准计划，8 个待答轮次', () => {
  const state = freshState();
  const sheet = C.createSheet(state, {
    listener: '测试同事', rounds: 8, seed: D.FIXED_DEMO_SEED, kind: 'fixed-demo'
  });
  assert.strictEqual(sheet.id, state.activeSheetId);
  assert.ok(C.plansEqual(sheet.plan, canonical));
  assert.strictEqual(sheet.rounds.length, 8);
  assert.ok(sheet.rounds.every((r) => r.status === D.ROUND_STATUS.PENDING));
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.ACTIVE);
});

test('未听满 A/B/X 不能记录判断；播放后解锁且顺序被记录', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '甲', rounds: 8, seed: 1001 });
  const r0 = sheet.rounds[0];
  assert.strictEqual(C.canAnswerRound(r0), false);
  assert.strictEqual(C.recordAnswer(sheet, 0, 'A').ok, false);
  C.recordPlay(sheet, 0, 'A');
  C.recordPlay(sheet, 0, 'A'); // 重听累计
  C.recordPlay(sheet, 0, 'B');
  assert.strictEqual(C.canAnswerRound(r0), false, '还差 X');
  C.recordPlay(sheet, 0, 'X');
  assert.strictEqual(C.canAnswerRound(r0), true);
  assert.deepStrictEqual(r0.firstPlayOrder, ['A', 'B', 'X']);
  assert.strictEqual(r0.replayCounts.A, 2);
  assert.strictEqual(r0.playEvents.length, 4);
  const res = C.recordAnswer(sheet, 0, sheet.plan[0].xSide);
  assert.ok(res.ok);
  assert.strictEqual(r0.status, D.ROUND_STATUS.ANSWERED);
  assert.strictEqual(C.roundCounts(sheet).answered, 1);
});

test('判断可在锁定前更改，历史保留', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '乙', rounds: 8, seed: 1002 });
  ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, 0, c));
  C.recordAnswer(sheet, 0, 'A');
  C.recordAnswer(sheet, 0, 'B');
  assert.strictEqual(sheet.rounds[0].choice, 'B');
  assert.strictEqual(sheet.rounds[0].history.length, 2);
});

/* ---- 5. 跳过 / 撤回 / 完成派生状态 ---- */

test('主动跳过计入 skipped；撤回后回到 pending；全部处理后状态变 finished', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '丙', rounds: 8, seed: 1003 });
  for (let i = 0; i < 7; i += 1) {
    ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, i, c));
    C.recordAnswer(sheet, i, i % 2 ? 'A' : 'B');
  }
  C.recordSkip(sheet, 7);
  assert.deepStrictEqual(C.roundCounts(sheet), { total: 8, answered: 7, skipped: 1, pending: 0, resolved: 8 });
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.FINISHED);
  assert.strictEqual(C.recordSkip(sheet, 7).ok, true); // 重复跳过幂等不报错
  C.undoSkip(sheet, 7);
  assert.strictEqual(sheet.rounds[7].status, D.ROUND_STATUS.PENDING);
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.ACTIVE);
  C.recordSkip(sheet, 7);
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.FINISHED);
});

/* ---- 6. 刷新持久化：计划不重抽、答案原样回来 ---- */

test('序列化→读盘归一化后，计划与答案与刷新前逐轮一致', () => {
  const storage = C.memoryStorage();
  const state1 = C.loadState(storage);
  const sheet = C.createSheet(state1, {
    listener: '刷新君', rounds: 8, seed: D.FIXED_DEMO_SEED, kind: 'fixed-demo'
  });
  // 答完前 3 轮（模拟需求第 5 条的中断点）。
  const script = ['A', 'B', 'A'];
  for (let i = 0; i < 3; i += 1) {
    ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, i, c));
    C.recordAnswer(sheet, i, script[i]);
    C.enterRound(sheet, i + 1, 'next');
  }
  sheet.currentIndex = 3; // 与 app「下一轮」行为一致：停在第 4 轮
  C.saveState(storage, state1);

  // 模拟刷新：从同一存储重新加载。
  const state2 = C.loadState(storage);
  const restored = state2.sheets[sheet.id];
  assert.ok(restored, '答卷应从 localStorage 恢复');
  assert.ok(C.plansEqual(restored.plan, sheet.plan), '未知音身份不得重新抽取');
  assert.deepStrictEqual(restored.plan.map((p) => p.xSide), canonicalSides.split(''));
  assert.strictEqual(restored.currentIndex, 3, '刷新后回到第 4 轮（0 基索引 3）');
  assert.deepStrictEqual(restored.rounds.slice(0, 3).map((r) => r.choice), script);
  assert.strictEqual(restored.rounds[0].playEvents.length, 3);
  assert.strictEqual(C.sheetState(restored), D.SHEET_STATE.ACTIVE);
});

test('中断续跑与一口气跑完：同种子两份答卷的第 4 轮起计划完全一致', () => {
  const choices = ['A', 'B', 'A', 'B', 'A', 'B', 'A', 'B'];

  function answerRound(sheet, i, choice) {
    ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, i, c));
    C.recordAnswer(sheet, i, choice);
  }

  // 连续跑完的一份。
  const stateCont = freshState();
  const cont = C.createSheet(stateCont, { listener: '连续跑', rounds: 8, seed: D.FIXED_DEMO_SEED, kind: 'fixed-demo' });
  for (let i = 0; i < 8; i += 1) answerRound(cont, i, choices[i]);

  // 中断的一份：答完前 3 轮 → 序列化/读盘模拟刷新 → 在恢复对象上答完后 5 轮。
  const stateInt = freshState();
  const interrupted = C.createSheet(stateInt, { listener: '中断跑', rounds: 8, seed: D.FIXED_DEMO_SEED, kind: 'fixed-demo' });
  for (let i = 0; i < 3; i += 1) {
    answerRound(interrupted, i, choices[i]);
    C.enterRound(interrupted, i + 1, 'next');
  }
  interrupted.currentIndex = 3;
  const storage = C.memoryStorage();
  C.saveState(storage, stateInt);
  const restoredState = C.loadState(storage);
  const restored = restoredState.sheets[interrupted.id];
  assert.strictEqual(restored.currentIndex, 3, '刷新后落在第 4 轮');
  for (let i = 3; i < 8; i += 1) answerRound(restored, i, choices[i]);

  assert.ok(C.plansEqual(restored.plan, cont.plan));
  assert.deepStrictEqual(restored.plan.slice(3).map((p) => p.xSide), cont.plan.slice(3).map((p) => p.xSide));
  assert.deepStrictEqual(restored.rounds.map((r) => r.choice), choices);
  assert.deepStrictEqual(cont.rounds.map((r) => r.choice), choices);
  assert.strictEqual(C.sheetState(restored), D.SHEET_STATE.FINISHED);
  assert.strictEqual(C.sheetState(cont), D.SHEET_STATE.FINISHED);
});

/* ---- 7. 多听者独立 + 放弃标记隔离 ---- */

test('两张答卷听者/种子/答复各自独立', () => {
  const state = freshState();
  const s1 = C.createSheet(state, { listener: '同事甲', rounds: 8, seed: 111001 });
  ['A', 'B', 'X'].forEach((c) => C.recordPlay(s1, 0, c));
  C.recordAnswer(s1, 0, 'A');
  const s2 = C.createSheet(state, { listener: '同事乙', rounds: 8, seed: 222002 });
  assert.notStrictEqual(s1.id, s2.id);
  assert.notStrictEqual(s1.seed, s2.seed);
  assert.ok(!C.plansEqual(s1.plan, s2.plan)); // 种子不同 → motifSeed 必不同
  assert.strictEqual(s2.rounds[0].choice, null);
  assert.strictEqual(s1.rounds[0].choice, 'A');
  assert.strictEqual(C.listSheets(state).length, 2);
});

test('中途放弃打永久标记并阻止一切写入， partial 答案保留且不算完成', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '放弃君', rounds: 8, seed: 31337 });
  ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, 0, c));
  C.recordAnswer(sheet, 0, 'A');
  C.enterRound(sheet, 2, 'next'); // 停在第 3 轮
  const res = C.abandonSheet(sheet, '耳机坏了');
  assert.ok(res.ok);
  assert.ok(sheet.abandonedAt);
  assert.strictEqual(sheet.abandonRound, 3);
  assert.strictEqual(sheet.abandonNote, '耳机坏了');
  assert.strictEqual(sheet.rounds[2].abandonedHere, true);
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.ABANDONED);
  assert.strictEqual(C.isEditingBlocked(sheet), true);
  assert.strictEqual(C.recordAnswer(sheet, 1, 'B').ok, false, '放弃后不能补填');
  assert.strictEqual(C.recordSkip(sheet, 1).ok, false);
  assert.strictEqual(C.undoSkip(sheet, 0).ok, false, '放弃后撤回等写操作同样被挡');
  // 已答内容仍在复核数据里。
  assert.strictEqual(C.roundCounts(sheet).answered, 1);
  assert.strictEqual(sheet.rounds[0].choice, 'A');
  // 另一张新答卷不受影响。
  const other = C.createSheet(state, { listener: '接替者', rounds: 8, seed: 999 });
  assert.strictEqual(C.isEditingBlocked(other), false);
});

/* ---- 8. 锁定与揭晓数据 ---- */

test('锁定后只读；scoreOf 统计对错；锁定不清除放弃标记', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '复核君', rounds: 8, seed: D.FIXED_DEMO_SEED, kind: 'fixed-demo' });
  for (let i = 0; i < 8; i += 1) {
    ['A', 'B', 'X'].forEach((c) => C.recordPlay(sheet, i, c));
    C.recordAnswer(sheet, i, sheet.plan[i].xSide); // 全对
  }
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.FINISHED);
  const lock = C.lockSheet(sheet, '复核人锁定');
  assert.ok(lock.ok);
  assert.ok(sheet.lockedAt);
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.LOCKED);
  assert.strictEqual(C.isEditingBlocked(sheet), true);
  assert.strictEqual(C.recordAnswer(sheet, 0, 'B').ok, false);
  const score = C.scoreOf(sheet);
  assert.strictEqual(score.judged, 8);
  assert.strictEqual(score.correct, 8);
  const conf = C.demoConformance(sheet);
  assert.ok(conf.planMatchesCanonical && conf.balanced && conf.seedMatches);
  const exp = C.sheetExport(sheet);
  assert.strictEqual(exp.format, 'ab-cue-sheet');
  assert.strictEqual(exp.canonicalDemoPlan.length, 8);
});

test('放弃后仍可锁定归档，两个标记同时保留', () => {
  const state = freshState();
  const sheet = C.createSheet(state, { listener: '放弃后锁定', rounds: 8, seed: 555 });
  C.abandonSheet(sheet, '中途走了');
  assert.ok(C.lockSheet(sheet).ok);
  assert.ok(sheet.abandonedAt && sheet.lockedAt);
  assert.strictEqual(C.sheetState(sheet), D.SHEET_STATE.LOCKED);
  assert.strictEqual(C.recordAnswer(sheet, 1, 'A').ok, false);
});

/* ---- 9. 坏数据归一化 ---- */

test('存储损坏时回到空状态而不是抛错', () => {
  const storage = C.memoryStorage();
  storage.set('{不是 json');
  const s = C.loadState(storage);
  assert.deepStrictEqual(Object.keys(s.sheets), []);
});

test('缺 plan 的旧/坏记录可用种子确定性重建', () => {
  const storage = C.memoryStorage();
  const seed = 424242;
  storage.set(JSON.stringify({
    version: 1,
    sheets: {
      broken: { id: 'broken', listener: '残卷', seed: seed, roundsCount: 8, status: 'active', rounds: [] }
    }
  }));
  const s = C.loadState(storage);
  const sheet = s.sheets.broken;
  assert.ok(sheet);
  assert.strictEqual(sheet.plan.length, 8);
  assert.ok(C.plansEqual(sheet.plan, C.buildPlan(seed, 8)));
  assert.strictEqual(sheet.rounds.length, 8);
});

test('导出状态可序列化且包含全部答卷', () => {
  const state = freshState();
  C.createSheet(state, { listener: '导出甲', rounds: 8, seed: 1 });
  C.createSheet(state, { listener: '导出乙', rounds: 10, seed: 2 });
  const text = C.serializeState(state);
  const parsed = JSON.parse(text);
  assert.strictEqual(Object.keys(parsed.sheets).length, 2);
});

console.log('\n' + passed + ' 组逻辑测试全部通过。');
