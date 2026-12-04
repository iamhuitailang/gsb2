/**
 * 核心数据模型：三行打击乐拍格。
 *
 * 时间轴约定
 * ----------
 * 每拍固定 30 个 tick（2、3、5 的最小公倍数），因此：
 *   二等分每格 15 tick，三等分每格 10 tick，五等分每格 6 tick，
 *   跨两拍的三等分（2 拍 60 tick / 3 格）每格 20 tick。
 * 所有记号只存绝对 tick（整数），不同分法之间靠 tick 相等判断"同一时刻"，
 * 不使用浮点，不存在 0.1 + 0.2 之类的误差。
 *
 * 跨拍连音（span=2）由该组第一拍持有，第二拍是"续拍"，不另生格子。
 * 拍尾位置（如 0 号拍的 30 tick）按惯例归到下一拍起点，不重复。
 */

export const TICKS_PER_BEAT = 30;
export const ROW_COUNT = 3;
export const PART_LABELS = ['A', 'B', 'C'] as const;

export type Division = 2 | 3 | 5;
export type Div = Division | 1;
export type RowId = 0 | 1 | 2;

/** 一拍的定义；span=2 表示跨两拍的连音组，只在组首拍出现，续拍被吞掉不渲染。 */
export interface BeatDef {
  /** 该拍（或该连音组）内部分几格。span=1 时为 1/2/3/5，span=2 时固定 3。 */
  div: Div;
  /** 1 = 普通单拍；2 = 跨两拍连音组。 */
  span: 1 | 2;
}

export interface MeasureDef {
  /** 拍号分子，拍号分母固定为 4（每拍即四分音符）。 */
  numerator: number;
}

export interface ScoreState {
  measures: MeasureDef[];
  /** beats[row][beatIndex]；三行各自维护分法，但拍数恒等。 */
  beats: BeatDef[][];
  /** 每行的记号集合，元素为绝对 tick。 */
  marks: Set<number>[];
}

export interface GroupInfo {
  row: RowId;
  beatIndex: number;
  div: Div;
  span: 1 | 2;
  startTick: number;
  endTick: number;
}

export const isDivision = (n: number): n is Division => n === 2 || n === 3 || n === 5;

export function makeBeat(div: Div = 2, span: 1 | 2 = 1): BeatDef {
  return { div, span };
}

export function beatsPerMeasure(measures: MeasureDef[]): number[] {
  return measures.map((m) => m.numerator);
}

/** 每行总拍数（含被跨拍组吞掉的续拍位）。 */
export function totalBeats(state: Pick<ScoreState, 'measures'>): number {
  return state.measures.reduce((sum, m) => sum + m.numerator, 0);
}

export function totalTicks(state: Pick<ScoreState, 'measures'>): number {
  return totalBeats(state) * TICKS_PER_BEAT;
}

/** 每个 beatIndex 的起点 tick 恒为 index * 30（续拍也占一拍时长）。 */
export function beatStartTick(beatIndex: number): number {
  return beatIndex * TICKS_PER_BEAT;
}

/** 找出某行某拍实际所属的组（span=2 的续拍返回其组首）。 */
export function groupAt(state: ScoreState, row: RowId, beatIndex: number): GroupInfo {
  const beats = state.beats[row];
  const current = beats[beatIndex];
  if (current && current.span === 2) {
    const startTick = beatStartTick(beatIndex);
    return {
      row,
      beatIndex,
      div: current.div,
      span: 2,
      startTick,
      endTick: startTick + 2 * TICKS_PER_BEAT,
    };
  }
  if (beatIndex > 0) {
    const prev = beats[beatIndex - 1];
    if (prev && prev.span === 2) {
      const startTick = beatStartTick(beatIndex - 1);
      return {
        row,
        beatIndex: beatIndex - 1,
        div: prev.div,
        span: 2,
        startTick,
        endTick: startTick + 2 * TICKS_PER_BEAT,
      };
    }
  }
  const startTick = beatStartTick(beatIndex);
  return {
    row,
    beatIndex,
    div: current ? current.div : 2,
    span: 1,
    startTick,
    endTick: startTick + TICKS_PER_BEAT,
  };
}

/** 某行所有渲染组（跳过续拍）。 */
export function groupsOf(state: ScoreState, row: RowId): GroupInfo[] {
  const out: GroupInfo[] = [];
  for (let i = 0; i < totalBeats(state); i++) {
    const g = groupAt(state, row, i);
    if (g.beatIndex === i) out.push(g);
  }
  return out;
}

/** 一个组内每个格子的绝对 tick，拍尾（=下一拍起点）不包含。 */
export function slotTicksOf(group: GroupInfo): number[] {
  const spanTicks = group.span * TICKS_PER_BEAT;
  const step = spanTicks / group.div;
  const out: number[] = [];
  for (let i = 0; i < group.div; i++) out.push(group.startTick + i * step);
  return out;
}

/** 某行当前分法下所有可点击格位的 tick（拍尾归下一拍，天然去重）。 */
export function gridTicksOf(state: ScoreState, row: RowId): number[] {
  const out: number[] = [];
  for (const g of groupsOf(state, row)) {
    for (const t of slotTicksOf(g)) out.push(t);
  }
  return out;
}

export function isOnGrid(state: ScoreState, row: RowId, tick: number): boolean {
  return gridTicksOf(state, row).includes(tick);
}

/** tick -> "拍.格" 的精确分数表示，如 tick=20（第二拍三等分的第二格）=> "2.2/3"。 */
export function tickToBeatText(tick: number): string {
  const beat = Math.floor(tick / TICKS_PER_BEAT) + 1;
  const rem = tick % TICKS_PER_BEAT;
  if (rem === 0) return `第${beat}拍起点`;
  // 枚举常见单拍分法；离格时刻（如跨拍三等分落在拍内的位置）用约分分数如实表达
  const candidates: [number, number][] = [
    [2, 2],
    [3, 3],
    [5, 5],
  ];
  for (const [d, q] of candidates) {
    for (let k = 1; k < d; k++) {
      if (tick === beatStartTick(beat - 1) + (k * TICKS_PER_BEAT) / q) {
        return `第${beat}拍 ${k}/${d}`;
      }
    }
  }
  // 跨两拍三等分：20/60 = 1/3、40/60 = 2/3
  const g = gcd(rem, TICKS_PER_BEAT);
  return `第${beat}拍+${rem / g}/${TICKS_PER_BEAT / g}`;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

export function toggleMark(state: ScoreState, row: RowId, tick: number): ScoreState {
  const marks = state.marks.map((s) => new Set(s));
  const set = marks[row];
  if (set.has(tick)) set.delete(tick);
  else set.add(tick);
  return { ...state, marks };
}

// ---------------------------------------------------------------------------
// 重分格（改某拍分法）
// ---------------------------------------------------------------------------

export interface RedivisionChange {
  row: RowId;
  beatIndex: number;
  newDiv: Div;
  newSpan: 1 | 2;
}

/** 校验新分法能否落到该拍（跨拍组不能起在最后一拍、不能互相重叠）。 */
export function validateRedivision(state: ScoreState, change: RedivisionChange): string | null {
  const { row, beatIndex, newSpan } = change;
  const n = totalBeats(state);
  if (newSpan === 2 && beatIndex >= n - 1) return '跨两拍的连音不能从最后一拍开始';
  const beats = state.beats[row];
  // 该拍若是续拍，必须连同组首一起改——UI 只会在组首弹菜单，这里兜底
  if (beatIndex > 0 && beats[beatIndex - 1]?.span === 2) {
    return '这一拍属于上一拍的跨拍连音，请在连音组开头修改';
  }
  if (newSpan === 2 && beatIndex + 1 < n && beats[beatIndex + 1]?.span === 2) {
    return '会与后一拍开始的跨拍连音重叠';
  }
  if (newSpan === 1 && change.newDiv === 1) {
    // 允许：整拍一个记号位
  } else if (newSpan === 1 && !isDivision(change.newDiv)) {
    return '单拍只支持二、三、五等分';
  }
  return null;
}

/**
 * 重分格。
 * - mode='keep'：记号一律保留原绝对 tick（可能变成离格，界面上以空心三角显示）。
 * - mode='snap'：受影响组范围内的记号贴到新格上；多个记号挤到同一 tick 时
 *   记入 stacks，可逐条退回原 tick。
 */
export function redivide(
  state: ScoreState,
  change: RedivisionChange,
  mode: 'keep' | 'snap',
): { state: ScoreState; stacks: MarkStack[]; moved: Array<{ row: RowId; from: number; to: number }> } {
  const err = validateRedivision(state, change);
  if (err) throw new Error(err);

  const { row, beatIndex, newDiv, newSpan } = change;
  const oldGroup = groupAt(state, row, beatIndex);
  const beats = state.beats.map((r) => r.slice());
  const oldBeat = beats[row][beatIndex];

  beats[row][beatIndex] = { div: newDiv, span: newSpan };
  if (oldBeat.span === 2) {
    beats[row][beatIndex + 1] = makeBeat(2, 1);
  }
  if (newSpan === 2) {
    beats[row][beatIndex + 1] = makeBeat(3, 1); // 续拍占位，渲染时被吞掉
  }

  const newGroup: GroupInfo = {
    row,
    beatIndex,
    div: newDiv,
    span: newSpan,
    startTick: beatStartTick(beatIndex),
    endTick: beatStartTick(beatIndex) + newSpan * TICKS_PER_BEAT,
  };

  const marks = state.marks.map((s) => new Set(s));
  const stacks: MarkStack[] = [];
  const moved: Array<{ row: RowId; from: number; to: number }> = [];

  const lo = Math.min(oldGroup.startTick, newGroup.startTick);
  const hi = Math.max(oldGroup.endTick, newGroup.endTick);
  const set = marks[row];
  const affected = [...set].filter((t) => t >= lo && t < hi).sort((a, b) => a - b);

  if (mode === 'keep') {
    // 结构变了，记号不动
    return { state: { ...state, beats, marks }, stacks, moved };
  }

  const newSlots = slotTicksOf(newGroup);
  const targetOwners = new Map<number, number[]>();
  for (const t of affected) {
    const target = nearestTick(t, newSlots);
    set.delete(t);
    moved.push({ row, from: t, to: target });
    const owners = targetOwners.get(target) ?? [];
    owners.push(t);
    targetOwners.set(target, owners);
  }
  for (const [target, owners] of targetOwners) {
    set.add(target);
    if (owners.length > 1 || (owners.length === 1 && owners[0] !== target)) {
      stacks.push({
        row,
        tick: target,
        originals: owners.slice().sort((a, b) => a - b),
      });
    }
  }
  return { state: { ...state, beats, marks }, stacks, moved };
}

/** 把堆叠在某 tick 的记号退回其中一个的原始位置。 */
export function revertStack(state: ScoreState, stack: MarkStack, originalTick: number): ScoreState {
  if (!stack.originals.includes(originalTick)) return state;
  const marks = state.marks.map((s) => new Set(s));
  const set = marks[stack.row];
  const remaining = stack.originals.filter((t) => t !== originalTick);
  if (remaining.length === 0) set.delete(stack.tick);
  set.add(originalTick);
  return { ...state, marks };
}

export interface MarkStack {
  row: RowId;
  tick: number;
  /** 挤到这个 tick 之前，各记号的原始 tick。 */
  originals: number[];
}

export function nearestTick(tick: number, slots: number[]): number {
  let best = slots[0];
  let bestDist = Math.abs(tick - best);
  for (const s of slots.slice(1)) {
    const d = Math.abs(tick - s);
    if (d < bestDist) {
      best = s;
      bestDist = d;
    }
  }
  return best;
}

/** 把某 tick 上的离格记号贴到本行最近的格位。 */
export function snapOffGrid(state: ScoreState, row: RowId, tick: number): ScoreState {
  if (isOnGrid(state, row, tick)) return state;
  const target = nearestTick(tick, gridTicksOf(state, row));
  const marks = state.marks.map((s) => new Set(s));
  marks[row].delete(tick);
  marks[row].add(target);
  return { ...state, marks };
}

// ---------------------------------------------------------------------------
// 小节操作：重复 / 改拍号
// ---------------------------------------------------------------------------

/** 重复最后一个小节（分法与记号整体平移，已有记号的绝对时刻不受影响）。 */
export function repeatLastMeasure(state: ScoreState): ScoreState {
  return repeatMeasure(state, state.measures.length - 1);
}

/**
 * 重复指定小节：副本插在该小节之后。
 * 该小节之后的一切内容整体平移，记号跟着平移，所以后段仍留在正确时刻；
 * 若副本起点本来就有记号（上一段拍尾 = 下一段起点），Set 天然去重，只留一个。
 */
export function repeatMeasure(state: ScoreState, measureIndex: number): ScoreState {
  if (measureIndex < 0 || measureIndex >= state.measures.length) return state;
  const measureStartBeat = state.measures
    .slice(0, measureIndex)
    .reduce((s, m) => s + m.numerator, 0);
  const measureBeats = state.measures[measureIndex].numerator;
  const insertAtBeat = measureStartBeat + measureBeats;
  const shiftTicks = measureBeats * TICKS_PER_BEAT;

  const measures = state.measures
    .slice(0, insertAtBeat === 0 ? 0 : measureIndex + 1)
    .concat({ ...state.measures[measureIndex] }, state.measures.slice(measureIndex + 1));
  const beats = state.beats.map((rowBeats) => {
    const copy = rowBeats.slice(measureStartBeat, insertAtBeat).map((b) => ({ ...b }));
    return [...rowBeats.slice(0, insertAtBeat), ...copy, ...rowBeats.slice(insertAtBeat)];
  });
  const cutTick = insertAtBeat * TICKS_PER_BEAT;
  const marks = state.marks.map((s) => {
    const next = new Set<number>();
    for (const t of s) {
      // 小节线上的记号按模型约定属于后一小节起点，随后段一起平移
      next.add(t >= cutTick ? t + shiftTicks : t);
      // 被复制小节内部（不含小节线）再放一份副本
      if (t >= measureStartBeat * TICKS_PER_BEAT && t < cutTick) next.add(t + shiftTicks);
    }
    return next;
  });
  return { measures, beats, marks };
}

/**
 * 改某小节拍号（分母固定 4）。
 * 增大 -> 在该小节末尾插入空白拍；减小 -> 删除末尾拍，落在被删区间的记号一并移除。
 * 其余小节整体平移，记号跟着平移，所以后段仍留在正确时刻。
 */
export function setMeter(state: ScoreState, measureIndex: number, numerator: number): ScoreState {
  if (numerator < 1 || numerator > 7) return state;
  const old = state.measures[measureIndex];
  if (!old || old.numerator === numerator) return state;

  const measureStartBeat = state.measures
    .slice(0, measureIndex)
    .reduce((s, m) => s + m.numerator, 0);
  const oldEndBeat = measureStartBeat + old.numerator;
  const delta = numerator - old.numerator;
  const deltaTicks = delta * TICKS_PER_BEAT;

  const measures = state.measures.map((m, i) =>
    i === measureIndex ? { numerator } : m,
  );
  const beats = state.beats.map((rowBeats) => {
    const copy = rowBeats.slice();
    if (delta > 0) {
      const insert: BeatDef[] = Array.from({ length: delta }, () => makeBeat(2, 1));
      copy.splice(oldEndBeat, 0, ...insert);
    } else {
      copy.splice(oldEndBeat + delta, -delta);
    }
    return copy;
  });
  const cutStart = oldEndBeat * TICKS_PER_BEAT;
  const marks = state.marks.map((s) => {
    const next = new Set<number>();
    for (const t of s) {
      if (delta < 0 && t >= cutStart + deltaTicks && t < cutStart) continue; // 被删区间（不含小节线）
      // 小节线上的记号属于后一小节起点，随后段一起平移
      next.add(t >= cutStart ? t + deltaTicks : t);
    }
    return next;
  });
  return { measures, beats, marks };
}

// ---------------------------------------------------------------------------
// 合拍结果（三行按绝对 tick 合并；同一 tick 只报一回）
// ---------------------------------------------------------------------------

export interface MergedStrike {
  tick: number;
  rows: RowId[];
}

export function mergedStrikes(state: ScoreState): MergedStrike[] {
  const map = new Map<number, RowId[]>();
  state.marks.forEach((set, row) => {
    for (const t of set) {
      const rows = map.get(t) ?? [];
      rows.push(row as RowId);
      map.set(t, rows);
    }
  });
  return [...map.entries()]
    .map(([tick, rows]) => ({ tick, rows: rows.sort((a, b) => a - b) }))
    .sort((a, b) => a.tick - b.tick);
}

/** 每行可复制的核对文本：精确拍位 + tick。 */
export function rowPositionText(state: ScoreState, row: RowId): string {
  const ticks = [...state.marks[row]].sort((a, b) => a - b);
  const lines = ticks.map((t) => `${tickToBeatText(t)}（tick=${t}）`);
  const body = lines.length > 0 ? lines.join('\n') : '（空）';
  return `声部 ${PART_LABELS[row]}，共 ${ticks.length} 个记号：\n${body}`;
}

// ---------------------------------------------------------------------------
// 构造
// ---------------------------------------------------------------------------

export function createState(
  measures: MeasureDef[],
  beats: BeatDef[][],
  marks?: number[][],
): ScoreState {
  const n = measures.reduce((s, m) => s + m.numerator, 0);
  for (const row of beats) {
    if (row.length !== n) throw new Error(`每行拍数必须等于小节拍数之和（期望 ${n}，实际 ${row.length}）`);
  }
  return {
    measures: measures.map((m) => ({ ...m })),
    beats: beats.map((r) => r.map((b) => ({ ...b }))),
    marks: (marks ?? [[], [], []]).map((arr) => new Set(arr)),
  };
}

export function emptyState(measures: number[] = [4, 4]): ScoreState {
  const n = measures.reduce((s, x) => s + x, 0);
  return createState(
    measures.map((numerator) => ({ numerator })),
    Array.from({ length: ROW_COUNT }, () =>
      Array.from({ length: n }, () => makeBeat(2, 1)),
    ),
  );
}

export function cloneState(state: ScoreState): ScoreState {
  return {
    measures: state.measures.map((m) => ({ ...m })),
    beats: state.beats.map((r) => r.map((b) => ({ ...b }))),
    marks: state.marks.map((s) => new Set(s)),
  };
}
