import { DEFAULT_COSTS, KnotEngine, type PoleSpec, type RopeSpec } from './engine.js';
import { recordBundle, replayBundle, translateBundle } from './macro.js';
import type { Action } from './types.js';

/** 课上标准配置：3 根带编号的杆（各 4 环）+ 长绳 R1、短绳 R2 */
export function standardPoles(): PoleSpec[] {
  return [
    { id: 'P1', label: '一号杆', ringCount: 4 },
    { id: 'P2', label: '二号杆', ringCount: 4 },
    { id: 'P3', label: '三号杆', ringCount: 4 },
  ];
}

export function standardRopes(): RopeSpec[] {
  return [
    { id: 'R1', kind: 'long', length: 12 },
    { id: 'R2', kind: 'short', length: 5 },
  ];
}

/**
 * 样例一：借道 vs 真占位。
 * R2 先穿过 P1 第 2 环（只过孔，不占锁位）；
 * R1 随后在同一环系紧（环只有一个锁紧位，R1 占锁，R2 的路径仍可查）。
 */
export function samplePassThroughVsLock(): { engine: KnotEngine; actions: Action[] } {
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R2', end: 'A' },
    { type: 'pass', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 2 },
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 2 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 2 },
  ];
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  engine.run(actions);
  return { engine, actions };
}

/**
 * 样例二：锁紧位冲突——同一环的唯一锁位已被占用。
 * R1 在 P2 第 1 环系紧后，R2 又试图在同一环系紧 -> LOCK_SLOT_TAKEN，
 * 从第一次出错的第 6 步停下（R2 的过孔路径已经留下，仍可查）。
 */
export function sampleLockSlotConflict(): { engine: KnotEngine; actions: Action[]; failureSeq: number } {
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P2', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P2', ringNo: 1 },
    { type: 'pickup', ropeId: 'R2', end: 'A' },
    { type: 'pass', ropeId: 'R2', end: 'A', poleId: 'P2', ringNo: 1 },
    { type: 'tie', ropeId: 'R2', end: 'A', poleId: 'P2', ringNo: 1 },
  ];
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  const summary = engine.run(actions);
  return { engine, actions, failureSeq: summary.failure?.seq ?? -1 };
}

/**
 * 样例三：同一段绳被两个后续动作同时使用（SEGMENT_BUSY）。
 * R1.A 在 P1 第 1 环穿系后不放松，又过孔到 P3 第 1 环再系：
 * 目标环锁位是空的，但该绳端已在 P1 系着 -> SEGMENT_BUSY。
 * 这与“另一根绳占着环锁位”的 LOCK_SLOT_TAKEN 是两类不同冲突。
 * （打包形态见 sampleSegmentConflictViaMacro：同一 bundle 在两根杆上连着试用。）
 */
export function sampleSegmentConflict(): { engine: KnotEngine; actions: Action[]; failureSeq: number } {
  const actions = sampleSegmentConflictActions();
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  const summary = engine.run(actions);
  return { engine, actions, failureSeq: summary.failure?.seq ?? -1 };
}

/** 打包形态：同一“单环穿系”bundle 在 P1、P3 连着试用，第二次在第 3 步触发 SEGMENT_BUSY */
export function sampleSegmentConflictViaMacro(): {
  first: ReturnType<typeof replayBundle>;
  second: ReturnType<typeof replayBundle>;
  failureSeq: number;
} {
  const bundle = recordBundle('单环穿系', 'P1', [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
  ]);
  const first = replayBundle({
    bundle,
    targetPoles: standardPoles(),
    ropes: standardRopes(),
    mapping: { sourcePoleId: 'P1', targetPoleId: 'P1', ringNo: { 1: 1 } },
    costs: DEFAULT_COSTS,
  });
  const second = replayBundle({
    bundle,
    targetPoles: standardPoles(),
    ropes: standardRopes(),
    mapping: { sourcePoleId: 'P1', targetPoleId: 'P3', ringNo: { 1: 1 } },
    costs: DEFAULT_COSTS,
    // 在第一次试用的引擎上接着试：同一根绳、同一段记账被带过来
    existingEngine: first.engine,
  });
  return { first, second, failureSeq: second.failure?.bundleStep ?? -1 };
}

/**
 * 样例三的线性动作版：R1.A 在 P1 穿系后不放松，继续到 P3 再系。
 * 第 5 步过孔本身允许（借道），第 6 步系紧时该端已在 P1 系着 -> SEGMENT_BUSY。
 */
export function sampleSegmentConflictActions(): Action[] {
  return [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P3', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P3', ringNo: 1 },
  ];
}

/** 样例三的正确解法：先在 P1 放松让出绳段，再到 P3 穿系，全程通过 */
export function sampleSegmentConflictResolved(): { engine: KnotEngine; actions: Action[] } {
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'loosen', ropeId: 'R1', poleId: 'P1', ringNo: 1 },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P3', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P3', ringNo: 1 },
  ];
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  engine.run(actions);
  return { engine, actions };
}

/**
 * 样例四：把准备动作打包，拿到另一根杆上试用（正常复用路径）。
 * 编号不匹配 / 绳不够长两种误用见 macroPrecheckFailures()。
 */
export function sampleMacroReuse() {
  const bundle = recordBundle('旗杆头三结', 'P1', [
    { type: 'pickup', ropeId: 'R2', end: 'A' },
    { type: 'pass', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 1 },
  ]);

  const ok = replayBundle({
    bundle,
    targetPoles: standardPoles(),
    ropes: standardRopes(),
    mapping: { sourcePoleId: 'P1', targetPoleId: 'P3', ringNo: { 1: 2 } },
    costs: DEFAULT_COSTS,
  });

  return {
    bundle,
    previewOnP3: translateBundle(bundle, { sourcePoleId: 'P1', targetPoleId: 'P3', ringNo: { 1: 2 } }),
    ok,
  };
}

/** 预检查阶段就会被拦下的两种打包误用，调用方可直接 catch 第一次出错信息 */
export function macroPrecheckFailures(): Array<{ name: string; run: () => unknown }> {
  const bundle = recordBundle('旗杆头三结', 'P1', [
    { type: 'pickup', ropeId: 'R2', end: 'A' },
    { type: 'pass', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 1 },
  ]);
  return [
    {
      name: '系点编号不匹配',
      run: () =>
        replayBundle({
          bundle,
          targetPoles: standardPoles(),
          ropes: standardRopes(),
          mapping: { sourcePoleId: 'P1', targetPoleId: 'P3', ringNo: { 1: 9 } },
          costs: DEFAULT_COSTS,
        }),
    },
    {
      name: '短绳不够长',
      run: () =>
        replayBundle({
          bundle,
          targetPoles: standardPoles(),
          ropes: [
            { id: 'R1', kind: 'long', length: 12 },
            { id: 'R2', kind: 'short', length: 2 },
          ],
          mapping: { sourcePoleId: 'P1', targetPoleId: 'P3', ringNo: { 1: 2 } },
          costs: DEFAULT_COSTS,
        }),
    },
  ];
}
