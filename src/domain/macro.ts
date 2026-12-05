import { KnotEngine, type CostTable, type PoleSpec, type RopeSpec } from './engine.js';
import { RuleError, type Action, type ErrorCode, type StepRecord } from './types.js';

/**
 * 打包：把若干准备动作录成一个可复用的 bundle，
 * 在另一根杆上试用时通过 ringMap 把原环号翻译成目标杆环号。
 * 绳是全局共享的（同一根绳可以在不同杆上使用），所以 ropeId 不翻译。
 */
export interface MacroBundle {
  name: string;
  /** 录制时所在的源杆 */
  sourcePoleId: string;
  actions: Action[];
}

export interface RingMapping {
  sourcePoleId: string;
  targetPoleId: string;
  /** 源环号 -> 目标环号 */
  ringNo: Record<number, number>;
}

export interface MacroReplayOptions {
  bundle: MacroBundle;
  targetPoles: PoleSpec[];
  ropes: RopeSpec[];
  mapping: RingMapping;
  costs?: CostTable;
  /** 在已有引擎上接着试用（共享绳长与绳段记账）；不给则开一台新引擎 */
  existingEngine?: KnotEngine;
}

export interface MacroFailure {
  code: ErrorCode;
  message: string;
  /** 第几个 bundle 动作出错（1 起） */
  bundleStep: number;
  action: Action;
}

export interface MacroReplayResult {
  ok: boolean;
  /** 实际执行（含失败步）的重放记录 */
  steps: StepRecord[];
  appliedCount: number;
  failure: MacroFailure | null;
  engine: KnotEngine;
  /** 翻译后的完整动作串，便于面板展示要在目标杆上做什么 */
  plannedActions: Action[];
}

export function recordBundle(name: string, sourcePoleId: string, actions: Action[]): MacroBundle {
  return { name, sourcePoleId, actions: actions.map((a) => ({ ...a })) };
}

/** 只做翻译，不执行：面板上可以先预览目标杆上的动作串 */
export function translateBundle(bundle: MacroBundle, mapping: RingMapping): Action[] {
  if (bundle.sourcePoleId !== mapping.sourcePoleId) {
    throw new RuleError(
      'POLE_NOT_FOUND',
      `bundle 录制于 ${bundle.sourcePoleId}，与映射源杆 ${mapping.sourcePoleId} 不一致`,
    );
  }
  return bundle.actions.map((action) => {
    if (action.poleId === undefined || action.ringNo === undefined) return { ...action };
    if (action.poleId !== mapping.sourcePoleId) return { ...action };
    const targetNo = mapping.ringNo[action.ringNo];
    if (targetNo === undefined) {
      throw new RuleError(
        'RING_NOT_FOUND',
        `系点编号不匹配：源杆第 ${action.ringNo} 环在映射表中没有对应目标环`,
      );
    }
    return { ...action, poleId: mapping.targetPoleId, ringNo: targetNo };
  });
}

export function replayBundle(options: MacroReplayOptions): MacroReplayResult {
  const { bundle, targetPoles, ropes, mapping, costs } = options;

  // 预检查 1：编号映射是否齐全、目标杆是否有这些环（第一次出错即停，先于任何动作）
  const planned = translateBundle(bundle, mapping);
  const targetPole = targetPoles.find((p) => p.id === mapping.targetPoleId);
  if (!targetPole) {
    throw new RuleError('POLE_NOT_FOUND', `目标杆 ${mapping.targetPoleId} 不存在`);
  }
  for (const action of planned) {
    if (action.poleId === targetPole.id && action.ringNo !== undefined) {
      if (action.ringNo < 1 || action.ringNo > targetPole.ringCount) {
        throw new RuleError(
          'RING_NOT_FOUND',
          `系点编号不匹配：目标杆 ${targetPole.id} 只有 ${targetPole.ringCount} 个环，bundle 要求第 ${action.ringNo} 环`,
        );
      }
    }
  }

  // 预检查 2：绳长账面是否够（按动作成本静态估算，先于执行暴露 ROPE_TOO_SHORT）
  const costTable = costs;
  if (costTable) {
    const demand = new Map<string, number>();
    for (const a of planned) {
      demand.set(a.ropeId, (demand.get(a.ropeId) ?? 0) + costTable[a.type]);
    }
    for (const [ropeId, need] of demand) {
      const spec = ropes.find((r) => r.id === ropeId);
      if (!spec) throw new RuleError('ROPE_NOT_FOUND', `bundle 需要绳 ${ropeId}，但目标环境没有`);
      if (need > spec.length) {
        throw new RuleError(
          'ROPE_TOO_SHORT',
          `绳 ${ropeId} 总长 ${spec.length}，bundle 共需 ${need}，绳不够长，试用中止`,
        );
      }
    }
  }

  // 正式重放：规则引擎逐动作执行，第一次运行时错误立即停下
  const engine = options.existingEngine ?? new KnotEngine(targetPoles, ropes, costs);
  // bundle 自带 pickup 前置，复用时先保证手是空的，避免把手持状态串台
  engine.freeHands();
  for (let i = 0; i < planned.length; i += 1) {
    const rec = engine.apply(planned[i]!);
    if (!rec.ok) {
      const steps = engine.getSteps();
      return {
        ok: false,
        steps,
        appliedCount: i,
        failure: {
          code: rec.errorCode!,
          message: rec.message,
          bundleStep: i + 1,
          action: planned[i]!,
        },
        engine,
        plannedActions: planned,
      };
    }
  }
  return {
    ok: true,
    steps: engine.getSteps(),
    appliedCount: planned.length,
    failure: null,
    engine,
    plannedActions: planned,
  };
}
