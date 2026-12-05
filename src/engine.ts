import type { Block, LessonDoc, PageSetup, SpaceBlock, Units } from './model.js';
import { charsPerLine, lineHeightUnits, measureBlock } from './measure.js';

/** 排好的一块：落在哪一栏、距栏顶几格、实际占几格 */
export interface PlacedBlock {
  block: Block;
  column: number;
  y: Units;
  height: Units;
}

export type ConflictCode =
  | 'locked-overflow' // 固定版心超出栏容量
  | 'locked-overlap' // 两个固定位置互相重叠
  | 'column-overflow' // 单块比一栏还高，或固定内容+最小留白仍装不下
  | 'space-below-min' // 留白被压到最小值以下（不会静默删光，明确报冲突）
  | 'caption-far'; // 题注与图的实际距离超限

export interface Conflict {
  code: ConflictCode;
  message: string;
  blockIds: string[];
  column?: number;
}

/** 一栏里某段留白的实际分配 */
export interface SpaceAllocation {
  id: string;
  label: string;
  origin: 'manual' | 'auto';
  group?: string;
  min: Units;
  ideal: Units;
  max: Units;
  allocated: Units;
  /** 省掉的格数 = 理想 − 实际（负数表示被撑高） */
  saved: Units;
  note?: string;
}

export interface ColumnReport {
  index: number;
  capacity: Units;
  fixedTotal: Units;
  spaces: SpaceAllocation[];
  used: Units;
  remainder: Units;
}

/** 跨栏的连续阅读关系：from 留在旧栏，to 在新栏可点回 */
export interface Continuation {
  fromId: string;
  toId: string;
  fromColumn: number;
  toColumn: number;
}

export interface LayoutResult {
  placed: PlacedBlock[];
  columns: ColumnReport[];
  conflicts: Conflict[];
  continuations: Continuation[];
  heights: Map<string, Units>;
}

const EPS = 1e-6;
const r1 = (x: number): number => Math.round(x * 10) / 10;

interface LockedBit {
  block: Block;
  y: Units;
  h: Units;
}

interface Segment {
  start: Units;
  len: Units;
}

/** 一栏被锁定块切成若干可流动段 */
function segmentsOf(capacity: Units, locks: LockedBit[]): Segment[] {
  const segs: Segment[] = [];
  let cursor = 0;
  for (const l of locks) {
    if (l.y > cursor + EPS) segs.push({ start: cursor, len: l.y - cursor });
    cursor = Math.max(cursor, l.y + l.h);
  }
  if (capacity > cursor + EPS) segs.push({ start: cursor, len: capacity - cursor });
  return segs;
}

interface Bin {
  col: number;
  seg: Segment;
  items: Block[];
}

/**
 * 组内同步伸缩：同组留白等分调整量，触及 min/max 的成员被钳制，
 * 余量在不饱和成员间继续均分（水填法），保证「几个一起伸缩」且同步。
 */
function waterfillEqual(
  members: SpaceBlock[],
  amount: number,
  flexOf: (s: SpaceBlock) => Units,
  into: Map<string, Units>,
): Units {
  let remaining = amount;
  let active = members.filter((s) => flexOf(s) - (into.get(s.id) ?? 0) > EPS);
  while (remaining > EPS && active.length > 0) {
    const share = remaining / active.length;
    const next: SpaceBlock[] = [];
    let absorbed = 0;
    for (const s of active) {
      const room = flexOf(s) - (into.get(s.id) ?? 0);
      const give = Math.min(share, room);
      into.set(s.id, r1((into.get(s.id) ?? 0) + give));
      absorbed += give;
      if (room - give > EPS) next.push(s);
    }
    remaining = r1(remaining - absorbed);
    active = next;
  }
  return amount - remaining;
}

/**
 * 把 amount 格调整量分配到若干留白上。
 * 组间按组总弹性比例分担，组内同步等分（waterfillEqual）。
 */
function distribute(
  spaces: SpaceBlock[],
  amount: Units,
  flexOf: (s: SpaceBlock) => Units,
): Map<string, Units> {
  const into = new Map<string, Units>(spaces.map((s) => [s.id, 0]));
  const groups = new Map<string, SpaceBlock[]>();
  for (const s of spaces) {
    const key = s.group ?? `·${s.id}`;
    const arr = groups.get(key) ?? [];
    arr.push(s);
    groups.set(key, arr);
  }
  let remaining = amount;
  let activeKeys = [...groups.keys()];
  let guard = 0;
  while (remaining > EPS && activeKeys.length > 0 && guard++ < 32) {
    const flexOfGroup = (key: string): Units =>
      (groups.get(key) ?? []).reduce(
        (sum, s) => sum + Math.max(0, flexOf(s) - (into.get(s.id) ?? 0)),
        0,
      );
    const totalFlex = activeKeys.reduce((sum, k) => sum + flexOfGroup(k), 0);
    if (totalFlex <= EPS) break;
    const next: string[] = [];
    let absorbedAll = 0;
    for (const key of activeKeys) {
      const share = (remaining * flexOfGroup(key)) / totalFlex;
      const absorbed = waterfillEqual(groups.get(key) ?? [], share, flexOf, into);
      absorbedAll += absorbed;
      if (flexOfGroup(key) > EPS) next.push(key);
    }
    remaining = r1(remaining - absorbedAll);
    activeKeys = next;
  }
  return into;
}

/** 主排版：把文档流进栏里，返回每块位置、每栏留白分配与冲突清单 */
export function layout(doc: LessonDoc, setup: PageSetup): LayoutResult {
  const cpl = charsPerLine(setup);
  const lh = lineHeightUnits(setup);
  const heights = new Map<string, Units>(doc.blocks.map((b) => [b.id, measureBlock(b, cpl, lh)]));
  const h = (id: string): Units => heights.get(id) ?? 0;
  const cap = setup.columnHeightUnits;
  const conflicts: Conflict[] = [];

  // ---- 固定版心：先从流里摘出来，按栏分组 ----
  const locksByCol = new Map<number, LockedBit[]>();
  for (const b of doc.blocks) {
    if (!b.locked) continue;
    const bit: LockedBit = { block: b, y: b.locked.y, h: h(b.id) };
    if (bit.y + bit.h > cap + EPS) {
      conflicts.push({
        code: 'locked-overflow',
        message: `「${b.label}」固定在 第${b.locked.column + 1}栏 ${r1(bit.y)} 格处，但块高 ${r1(bit.h)} 格，超出栏容量 ${cap} 格`,
        blockIds: [b.id],
        column: b.locked.column,
      });
    }
    const arr = locksByCol.get(b.locked.column) ?? [];
    arr.push(bit);
    locksByCol.set(b.locked.column, arr);
  }
  for (const [col, bits] of locksByCol) {
    bits.sort((a, b) => a.y - b.y);
    for (let i = 1; i < bits.length; i++) {
      const prev = bits[i - 1]!;
      const cur = bits[i]!;
      if (cur.y < prev.y + prev.h - EPS) {
        conflicts.push({
          code: 'locked-overlap',
          message: `第${col + 1}栏：「${prev.block.label}」与「${cur.block.label}」的固定位置重叠`,
          blockIds: [prev.block.id, cur.block.id],
          column: col,
        });
      }
    }
  }

  // ---- 流动：把未锁定的块依次装入「段」（栏被锁定块切出的区间） ----
  const flow = doc.blocks.filter((b) => !b.locked);
  const bins: Bin[] = [];
  let colIdx = 0;
  let segIdx = 0;
  let segs = segmentsOf(cap, locksByCol.get(0) ?? []);
  let bin: Bin | null = null;

  const openBin = (): Bin => {
    while (segIdx >= segs.length) {
      colIdx += 1;
      segIdx = 0;
      segs = segmentsOf(cap, locksByCol.get(colIdx) ?? []);
    }
    const seg = segs[segIdx]!;
    segIdx += 1;
    return { col: colIdx, seg, items: [] };
  };
  const ensureBin = (): Bin => {
    if (!bin) bin = openBin();
    return bin;
  };
  const closeBin = (): void => {
    if (bin && bin.items.length > 0) bins.push(bin);
    bin = null;
  };

  const fixedSum = (b: Bin): Units =>
    b.items.reduce((s, x) => s + (x.kind === 'space' ? 0 : h(x.id)), 0);
  const minSum = (b: Bin): Units =>
    b.items.reduce((s, x) => s + (x.kind === 'space' ? x.min : 0), 0);

  for (const blk of flow) {
    if (blk.kind === 'space') {
      const cur = ensureBin();
      if (cur.items.length > 0 && fixedSum(cur) + minSum(cur) + blk.min > cur.seg.len + EPS) {
        closeBin();
      }
      ensureBin().items.push(blk);
      continue;
    }
    const bh = h(blk.id);
    let cur = ensureBin();
    if (cur.items.length > 0 && fixedSum(cur) + minSum(cur) + bh > cur.seg.len + EPS) {
      // 题注装不下时，若图就在本段末尾且中间无留白，把图一起带到下一段
      if (blk.kind === 'caption') {
        const last = cur.items[cur.items.length - 1];
        if (last && last.kind === 'figure' && blk.figureId === last.id) {
          cur.items.pop();
          closeBin();
          cur = ensureBin();
          cur.items.push(last, blk);
          continue;
        }
      }
      closeBin();
      cur = ensureBin();
    }
    if (bh > cur.seg.len + EPS) {
      conflicts.push({
        code: 'column-overflow',
        message: `「${blk.label}」高 ${r1(bh)} 格，超过 第${cur.col + 1}栏 可用段长 ${r1(cur.seg.len)} 格，发生溢出`,
        blockIds: [blk.id],
        column: cur.col,
      });
    }
    cur.items.push(blk);
  }
  closeBin();

  // ---- 每段结算：留白分配 + 落位 + 栏尾自动补齐 ----
  const placed: PlacedBlock[] = [];
  const reportByCol = new Map<number, ColumnReport>();
  const colReport = (idx: number): ColumnReport => {
    let r = reportByCol.get(idx);
    if (!r) {
      r = { index: idx, capacity: cap, fixedTotal: 0, spaces: [], used: 0, remainder: 0 };
      reportByCol.set(idx, r);
    }
    return r;
  };

  let autoSeq = 0;
  for (let bi = 0; bi < bins.length; bi++) {
    const b = bins[bi]!;
    const isLastBin = bi === bins.length - 1;
    const fixed = fixedSum(b);
    const spaces = b.items.filter((x): x is SpaceBlock => x.kind === 'space');
    const avail = r1(b.seg.len - fixed);
    const idealSum = spaces.reduce((s, x) => s + x.ideal, 0);
    const minTotal = spaces.reduce((s, x) => s + x.min, 0);

    const alloc = new Map<string, Units>();
    // 需要精确排满才做舍入校正；末栏保持理想值时，栏尾余量留给自动补齐
    let exactFill = false;
    if (spaces.length > 0) {
      if (avail >= idealSum && !isLastBin) {
        // 有余量：向 max 撑高（组内同步）；最后一栏保持理想值，栏尾余量留给自动补齐
        exactFill = true;
        const extra = distribute(spaces, r1(avail - idealSum), (s) => s.max - s.ideal);
        for (const s of spaces) alloc.set(s.id, r1(s.ideal + (extra.get(s.id) ?? 0)));
      } else if (avail >= idealSum) {
        for (const s of spaces) alloc.set(s.id, s.ideal);
      } else if (avail >= minTotal) {
        // 不够理想：向 min 压缩（组内同步），省下的格数在这里产生
        exactFill = true;
        const cut = distribute(spaces, r1(idealSum - avail), (s) => s.ideal - s.min);
        for (const s of spaces) alloc.set(s.id, r1(s.ideal - (cut.get(s.id) ?? 0)));
      } else {
        // 连最小值都装不下：钳在 min 并报冲突，绝不静默删光
        for (const s of spaces) alloc.set(s.id, s.min);
        conflicts.push({
          code: 'space-below-min',
          message: `第${b.col + 1}栏：固定内容 ${r1(fixed)} 格 + 留白最小值 ${r1(minTotal)} 格 = ${r1(fixed + minTotal)} 格，超出可用 ${r1(b.seg.len)} 格（缺口 ${r1(fixed + minTotal - b.seg.len)} 格）`,
          blockIds: spaces.map((s) => s.id),
          column: b.col,
        });
      }
      // 0.1 格舍入漂移校正：应精确排满时，把零头调到弹性最大的留白上
      if (exactFill && avail >= minTotal) {
        let drift = r1(fixed + [...alloc.values()].reduce((s, x) => s + x, 0) - b.seg.len);
        let guard = 0;
        while (Math.abs(drift) >= 0.05 && guard++ < spaces.length) {
          const target = spaces
            .filter((s) => {
              const a = alloc.get(s.id) ?? s.ideal;
              return drift > 0 ? a - 0.1 >= s.min - EPS : a + 0.1 <= s.max + EPS;
            })
            .sort((x, y) => (alloc.get(y.id) ?? 0) - (alloc.get(x.id) ?? 0))[0];
          if (!target) break;
          alloc.set(target.id, r1((alloc.get(target.id) ?? 0) - drift));
          drift = r1(fixed + [...alloc.values()].reduce((s, x) => s + x, 0) - b.seg.len);
        }
      }
    }

    let y = b.seg.start;
    const rep = colReport(b.col);
    for (const item of b.items) {
      const height = item.kind === 'space' ? (alloc.get(item.id) ?? item.ideal) : h(item.id);
      placed.push({ block: item, column: b.col, y: r1(y), height });
      if (item.kind === 'space') {
        rep.spaces.push({
          id: item.id,
          label: item.label,
          origin: item.origin,
          group: item.group,
          min: item.min,
          ideal: item.ideal,
          max: item.max,
          allocated: height,
          saved: r1(item.ideal - height),
          note: item.note,
        });
      } else {
        rep.fixedTotal = r1(rep.fixedTotal + height);
      }
      y += height;
    }

    // 段内余量 → 自动补齐留白（与用户手工留的可分辨）
    const leftover = r1(b.seg.start + b.seg.len - y);
    if (leftover >= 0.5) {
      const filler: SpaceBlock = {
        kind: 'space',
        id: `auto-${autoSeq++}`,
        label: '自动补齐留白',
        min: leftover,
        ideal: leftover,
        max: leftover,
        origin: 'auto',
        note: '栏尾/固定块前补齐',
      };
      placed.push({ block: filler, column: b.col, y: r1(y), height: leftover });
      rep.spaces.push({
        id: filler.id,
        label: filler.label,
        origin: 'auto',
        min: leftover,
        ideal: leftover,
        max: leftover,
        allocated: leftover,
        saved: 0,
        note: filler.note,
      });
    }
  }

  // 固定块落位
  for (const [col, bits] of locksByCol) {
    const rep = colReport(col);
    for (const bit of bits) {
      placed.push({ block: bit.block, column: col, y: bit.y, height: bit.h });
      rep.fixedTotal = r1(rep.fixedTotal + bit.h);
    }
  }

  // 栏汇总
  const nCols = Math.max(0, ...placed.map((p) => p.column)) + 1;
  const columns: ColumnReport[] = [];
  for (let i = 0; i < nCols; i++) {
    const rep = colReport(i);
    const used = placed
      .filter((p) => p.column === i)
      .reduce((s, p) => s + p.height, 0);
    rep.used = r1(used);
    rep.remainder = r1(cap - used);
    rep.spaces.sort((a, b) => a.allocated - b.allocated || a.id.localeCompare(b.id));
    columns.push(rep);
  }

  // ---- 题注与图的实际距离 ----
  const byId = new Map(placed.map((p) => [p.block.id, p]));
  for (const b of doc.blocks) {
    if (b.kind !== 'caption') continue;
    const capP = byId.get(b.id);
    const figP = byId.get(b.figureId);
    if (!capP || !figP) continue;
    const fig = doc.blocks.find((x) => x.id === b.figureId);
    if (capP.column !== figP.column) {
      conflicts.push({
        code: 'caption-far',
        message: `题注「${b.label}」在 第${capP.column + 1}栏，图「${fig?.label ?? b.figureId}」在 第${figP.column + 1}栏，已分栏（限 ${b.maxDistance} 格内）`,
        blockIds: [b.id, b.figureId],
        column: capP.column,
      });
    } else {
      const dist = r1(capP.y - (figP.y + figP.height));
      if (dist > b.maxDistance + EPS) {
        conflicts.push({
          code: 'caption-far',
          message: `题注「${b.label}」与图实际相距 ${dist} 格，超过限制 ${b.maxDistance} 格（第${capP.column + 1}栏）`,
          blockIds: [b.id, b.figureId],
          column: capP.column,
        });
      }
    }
  }

  // ---- 跨栏续接关系 ----
  const continuations: Continuation[] = [];
  for (const b of doc.blocks) {
    if (!b.continuesFrom) continue;
    const from = byId.get(b.continuesFrom);
    const to = byId.get(b.id);
    if (from && to && from.column !== to.column) {
      continuations.push({
        fromId: b.continuesFrom,
        toId: b.id,
        fromColumn: from.column,
        toColumn: to.column,
      });
    }
  }

  placed.sort((a, b) => a.column - b.column || a.y - b.y);
  return { placed, columns, conflicts, continuations, heights };
}
