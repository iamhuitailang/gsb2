import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RowId } from '../src/model.ts';
import {
  createState,
  emptyState,
  gridTicksOf,
  groupAt,
  makeBeat,
  mergedStrikes,
  nearestTick,
  redivide,
  repeatMeasure,
  revertStack,
  rowPositionText,
  setMeter,
  slotTicksOf,
  snapOffGrid,
  TICKS_PER_BEAT,
  tickToBeatText,
  toggleMark,
  totalTicks,
  validateRedivision,
} from '../src/model.ts';
import { PRESETS } from '../src/presets.ts';

const t = (beat: number, offset = 0): number => beat * TICKS_PER_BEAT + offset;

test('tick 常量：二/三/五等分与跨拍三等分都落在整数 tick 上', () => {
  assert.equal(TICKS_PER_BEAT, 30);
  assert.deepEqual(
    slotTicksOf({ row: 0, beatIndex: 0, div: 5, span: 1, startTick: 0, endTick: 30 }),
    [0, 6, 12, 18, 24],
  );
  assert.deepEqual(
    slotTicksOf({ row: 0, beatIndex: 1, div: 3, span: 2, startTick: 30, endTick: 90 }),
    [30, 50, 70],
  );
});

test('跨拍三等分：续拍被组首吞掉，不重复生成格子', () => {
  const state = createState(
    [{ numerator: 4 }],
    [
      [makeBeat(2), makeBeat(3, 2), makeBeat(3, 1), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
    ],
  );
  const g1 = groupAt(state, 0, 1);
  const g2 = groupAt(state, 0, 2);
  assert.equal(g1.beatIndex, 1);
  assert.equal(g2.beatIndex, 1); // 续拍解析回组首
  assert.deepEqual(gridTicksOf(state, 0), [0, 15, 30, 50, 70, 90, 105]);
});

test('不同分法事件只有 tick 相同才对齐：10 与 12 靠近但不同刻', () => {
  let state = emptyState([1]);
  state = toggleMark(state, 0, 10);
  state = toggleMark(state, 1, 12);
  const strikes = mergedStrikes(state);
  assert.equal(strikes.length, 2);
  assert.deepEqual(strikes.map((s) => s.tick), [10, 12]);
  assert.ok(strikes.every((s) => s.rows.length === 1));
});

test('同一 tick 的多行记号合并为一次合拍', () => {
  let state = emptyState([1]);
  state = toggleMark(state, 0, 15);
  state = toggleMark(state, 1, 15);
  state = toggleMark(state, 2, 15);
  const strikes = mergedStrikes(state);
  assert.equal(strikes.length, 1);
  assert.deepEqual(strikes[0].rows, [0, 1, 2]);
});

test('拍尾落在下一段起点：重复小节后同 tick 只保留一个记号', () => {
  // tick=60 是小节线，按约定属于第 2 小节起点；tick=30 是第 1 小节内部拍尾
  let state = createState(
    [{ numerator: 2 }],
    [
      [makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2)],
    ],
    [[t(1), t(2)], [t(2)], []],
  );
  state = repeatMeasure(state, 0);
  assert.equal(totalTicks(state), 4 * TICKS_PER_BEAT);
  // 段内拍尾 30 被复制为 90，原 30 保留；小节线 60 随后段平移到 120，不产生重复
  assert.deepEqual([...state.marks[0]].sort((a, b) => a - b), [30, 90, 120]);
  assert.deepEqual([...state.marks[1]].sort((a, b) => a - b), [120]);
  // 平移后 tick 120 上 A、B 两行合并成一次，合拍只报一回
  const at120 = mergedStrikes(state).find((s) => s.tick === 120);
  assert.deepEqual(at120?.rows, [0, 1]);
});

test('重分格 keep 模式：记号保留原时刻，变成离格', () => {
  let state = createState(
    [{ numerator: 1 }],
    [[makeBeat(3)], [makeBeat(3)], [makeBeat(3)]],
    [[10, 20], [], []],
  );
  const result = redivide(state, { row: 0, beatIndex: 0, newDiv: 2, newSpan: 1 }, 'keep');
  assert.deepEqual([...result.state.marks[0]].sort(), [10, 20]);
  assert.equal(result.stacks.length, 0);
  assert.equal(gridTicksOf(result.state, 0).includes(10), false);
});

test('重分格 snap 模式：记号贴到新格，多个挤一处形成可退回的堆叠', () => {
  let state = createState(
    [{ numerator: 1 }],
    [[makeBeat(3)], [makeBeat(3)], [makeBeat(3)]],
    [[10, 20], [], []],
  );
  const result = redivide(state, { row: 0, beatIndex: 0, newDiv: 2, newSpan: 1 }, 'snap');
  // 10 -> 15，20 -> 15，全挤到同一格
  assert.deepEqual([...result.state.marks[0]], [15]);
  assert.equal(result.stacks.length, 1);
  assert.deepEqual(result.stacks[0].originals, [10, 20]);

  const reverted = revertStack(result.state, result.stacks[0], 10);
  assert.deepEqual([...reverted.marks[0]].sort(), [10, 15]);
});

test('snap 后单个记号也可退回原始 tick（原始位置与目标不同）', () => {
  const state = createState(
    [{ numerator: 1 }],
    [[makeBeat(3)], [makeBeat(2)], [makeBeat(2)]],
    [[20], [], []],
  );
  const result = redivide(state, { row: 0, beatIndex: 0, newDiv: 2, newSpan: 1 }, 'snap');
  assert.deepEqual([...result.state.marks[0]], [15]);
  assert.equal(result.stacks[0].originals[0], 20);
  const back = revertStack(result.state, result.stacks[0], 20);
  assert.deepEqual([...back.marks[0]], [20]);
});

test('离格记号可贴回最近格位', () => {
  let state = createState(
    [{ numerator: 1 }],
    [[makeBeat(2)], [makeBeat(2)], [makeBeat(2)]],
    [[11], [], []],
  );
  state = snapOffGrid(state, 0, 11);
  assert.ok(state.marks[0].has(15));
  assert.ok(!state.marks[0].has(11));
});

test('nearestTick 平局时取靠前的格（与渲染从左到右一致）', () => {
  assert.equal(nearestTick(7, [0, 15]), 0);
  assert.equal(nearestTick(8, [0, 15]), 15);
});

test('跨拍改回单拍时会释放续拍，且校验挡住非法重叠', () => {
  const state = createState(
    [{ numerator: 4 }],
    [
      [makeBeat(2), makeBeat(3, 2), makeBeat(3, 1), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
    ],
  );
  const result = redivide(state, { row: 0, beatIndex: 1, newDiv: 2, newSpan: 1 }, 'keep');
  assert.deepEqual(result.state.beats[0].slice(1, 3), [makeBeat(2), makeBeat(2)]);
  // 最后一拍不能起跨拍组
  assert.ok(
    validateRedivision(state, { row: 0, beatIndex: 3, newDiv: 3, newSpan: 2 }) !== null,
  );
});

test('改拍号：扩拍插入空白拍，缩拍删除区间内记号，后段平移保持时刻', () => {
  let state = createState(
    [{ numerator: 2 }, { numerator: 2 }],
    [
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
    ],
    [[t(2), t(3)], [], []],
  );
  const grown = setMeter(state, 0, 3);
  assert.equal(grown.measures[0].numerator, 3);
  // 小节线 tick=60 属于后段起点，随后段整体平移到 90；原 tick=90 -> 120
  assert.deepEqual([...grown.marks[0]].sort((a, b) => a - b), [90, 120]);

  const shrunk = setMeter(state, 0, 1);
  // 第 2 拍被删（其内部无记号）；后段两个记号随后段各前移 30：60->30、90->60
  assert.deepEqual([...shrunk.marks[0]].sort((a, b) => a - b), [30, 60]);

  // 落在被删拍内部的记号必须一并移除
  const withInner = createState(
    [{ numerator: 2 }, { numerator: 2 }],
    [
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
      [makeBeat(2), makeBeat(2), makeBeat(2), makeBeat(2)],
    ],
    [[t(1, 15)], [], []], // tick=45 位于将被删除的第 2 拍内部
  );
  const cut = setMeter(withInner, 0, 1);
  assert.equal(cut.marks[0].size, 0);
});

test('tickToBeatText 精确拍位文本', () => {
  assert.equal(tickToBeatText(0), '第1拍起点');
  assert.equal(tickToBeatText(15), '第1拍 1/2');
  assert.equal(tickToBeatText(10), '第1拍 1/3');
  assert.equal(tickToBeatText(12), '第1拍 2/5');
  assert.equal(tickToBeatText(20), '第1拍 2/3'); // 拍内 2/3 位置（跨拍三等分的第二格也落在此刻）
});

test('每行拍位可复制为核对文本', () => {
  const state = createState(
    [{ numerator: 1 }],
    [[makeBeat(2)], [makeBeat(2)], [makeBeat(2)]],
    [[0, 15], [], []],
  );
  const text = rowPositionText(state, 0 as RowId);
  assert.match(text, /声部 A，共 2 个记号/);
  assert.match(text, /第1拍起点（tick=0）/);
  assert.match(text, /第1拍 1\/2（tick=15）/);
});

test('三个内置谱例结构自洽：拍数一致、记号不越界、跨拍组合法', () => {
  for (const preset of PRESETS) {
    const s = preset.build();
    const n = totalTicks(s);
    assert.equal(s.beats.length, 3);
    for (const row of s.beats) {
      assert.equal(row.length, totalTicks({ measures: s.measures }) / TICKS_PER_BEAT);
    }
    s.marks.forEach((set, row) => {
      for (const tick of set) {
        assert.ok(tick >= 0 && tick < n, `${preset.id} row${row} tick ${tick} 越界`);
      }
    });
    // 跨拍组不能在最后一拍起
    s.beats.forEach((row) => {
      row.forEach((b, i) => {
        if (b.span === 2) assert.ok(i < row.length - 1, `${preset.id} 跨拍组越界`);
      });
    });
  }
});

test('谱例 2：小节线 tick=120 三行同刻，合拍只报一回', () => {
  const cross = PRESETS.find((p) => p.id === 'cross')!.build();
  const strikes = mergedStrikes(cross);
  const at120 = strikes.filter((s) => s.tick === 120);
  assert.equal(at120.length, 1);
  assert.deepEqual(at120[0].rows, [0, 1, 2]);
});
