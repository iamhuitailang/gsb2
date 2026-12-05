import type { DeckIndex } from './graph.js';
import type { Effect, LayerItem, StepEdge } from './types.js';

/** 某个步骤视角下的完整画面 */
export interface StepView {
  pageId: string;
  stepId: string;
  /** 当前可见的全部图层项 id（含基础图层、继承项、分支项） */
  visibleItemIds: string[];
  /** 其中属于某条分支、离开分支必须回收的项 */
  branchScopedItemIds: string[];
  /** 其中从更早步骤继承而来、且没有被显式隐藏的项 */
  inheritedVisibleItemIds: string[];
}

export interface NavTransition {
  edge: StepEdge;
  applied: Effect[];
  /** 引擎自动回收的分支图层项（会合或切分支时） */
  reclaimedItemIds: string[];
}

/**
 * 纯函数：把一条“根 -> 当前步骤”的路径折叠成画面状态。
 * 同一条路径永远得到同一个画面，这是整套回放与复现机制的基础。
 *
 * 作用域语义（需求 2）：
 * - inherited 作用域：沿路径累积，show/hide 像普通开关一样一直生效，
 *   因此符号能“继承之前的状态”进入后续共同步骤。
 * - branch 作用域：只在仍处于该分支时有效。沿路径记录每个 branch 项
 *   最后一次所属分支；路径当前步骤不在该分支中时，该项不进入画面，
 *   即“只属于分开的那一步”，会合后自动消失、绝不残留。
 */
export function foldPath(index: DeckIndex, pageId: string, edgePath: StepEdge[]): StepView {
  const pidx = index.pages.get(pageId);
  if (!pidx) throw new Error(`未知页面: ${pageId}`);

  const visible = new Set<string>(pidx.page.baseLayerItemIds);
  const inheritedVisible = new Set<string>();
  // itemId -> 该 branch 项最后出现时所在的 branchId
  const branchOwner = new Map<string, string>();

  let currentBranchId: string | null = null;

  for (const edge of edgePath) {
    const toStep = pidx.steps.get(edge.to)!;
    currentBranchId = toStep.branchId;

    for (const effect of edge.effects) {
      if (effect.scope === 'branch') {
        if (effect.op === 'show') {
          branchOwner.set(effect.itemId, toStep.branchId ?? '__COMMON__');
        } else {
          branchOwner.delete(effect.itemId);
        }
        continue;
      }
      // inherited：普通累积开关
      if (effect.op === 'show') {
        visible.add(effect.itemId);
        inheritedVisible.add(effect.itemId);
      } else {
        visible.delete(effect.itemId);
        inheritedVisible.delete(effect.itemId);
      }
    }
  }

  const branchScoped: string[] = [];
  for (const [itemId, ownerBranch] of branchOwner) {
    if (ownerBranch !== '__COMMON__' && ownerBranch === currentBranchId) {
      visible.add(itemId);
      branchScoped.push(itemId);
    } else {
      // 已离开所属分支：保证不残留在画面里
      visible.delete(itemId);
    }
  }

  const visibleItemIds = [...visible].sort();
  return {
    pageId,
    stepId: edgePath.length ? edgePath[edgePath.length - 1]!.to : pidx.rootStepId,
    visibleItemIds,
    branchScopedItemIds: branchScoped.sort(),
    inheritedVisibleItemIds: [...inheritedVisible].filter((id) => visible.has(id)).sort(),
  };
}

/** 逐项溯源（需求 1）：查图层项的出处与所在页 */
export function describeItem(index: DeckIndex, itemId: string): { item: LayerItem; usedOnPages: string[] } {
  const pos = index.items.get(itemId);
  if (pos === undefined) throw new Error(`未知图层项: ${itemId}`);
  return {
    item: index.deck.items[pos]!,
    usedOnPages: index.itemUsages.get(itemId) ?? [],
  };
}

/** 有状态导航器：学生点选时维护当前路径，支持前进、回退、跳到共同步骤 */
export class Navigator {
  private path: StepEdge[] = [];
  private lastTransition: NavTransition | null = null;

  constructor(
    private readonly index: DeckIndex,
    readonly pageId: string,
  ) {
    if (!index.pages.has(pageId)) throw new Error(`未知页面: ${pageId}`);
  }

  get rootStepId(): string {
    return this.index.pages.get(this.pageId)!.rootStepId;
  }

  get currentStepId(): string {
    return this.path.length ? this.path[this.path.length - 1]!.to : this.rootStepId;
  }

  get currentEdgePath(): readonly StepEdge[] {
    return this.path;
  }

  get view(): StepView {
    return foldPath(this.index, this.pageId, this.path);
  }

  get transition(): NavTransition | null {
    return this.lastTransition;
  }

  /** 沿一条出边前进一步（一次点选） */
  advance(edgeId: string): StepView {
    const pidx = this.index.pages.get(this.pageId)!;
    const candidates = (pidx.outgoing.get(this.currentStepId) ?? []).filter((e) => e.id === edgeId);
    if (candidates.length === 0) {
      throw new Error(`步骤 ${this.currentStepId} 上没有可点选的连线 ${edgeId}`);
    }
    const edge = candidates[0]!;

    const beforeBranch = new Set(this.view.branchScopedItemIds);
    this.path = [...this.path, edge];
    const after = this.view;

    const reclaimedItemIds = [...beforeBranch]
      .filter((id) => !after.branchScopedItemIds.includes(id))
      .sort();
    this.lastTransition = { edge, applied: edge.effects, reclaimedItemIds };
    return after;
  }

  /** 回退一步；回退后画面按路径重新折叠，分支图层天然回收 */
  back(): StepView {
    if (!this.path.length) throw new Error('已在根步骤，无法回退');
    this.path = this.path.slice(0, -1);
    this.lastTransition = null;
    return this.view;
  }

  /**
   * 直接跳到指定步骤（用于“返回共同步骤”）。
   * 内部用 BFS 求一条最短可达路径，再整体折叠，
   * 保证前一条分支的 branch 图层不会留下。
   */
  goTo(stepId: string): { view: StepView; edgePath: StepEdge[] } {
    const pidx = this.index.pages.get(this.pageId)!;
    const edgePath = shortestPath(this.index, this.pageId, this.rootStepId, stepId);
    this.path = edgePath;
    this.lastTransition = null;
    return { view: this.view, edgePath };
  }

  /** 按给定路径整体跳转（回放用），逐边校验可达性 */
  replay(edgeIds: string[]): StepView {
    const pidx = this.index.pages.get(this.pageId)!;
    const path: StepEdge[] = [];
    let cursor = this.rootStepId;
    for (const edgeId of edgeIds) {
      const edge = (pidx.outgoing.get(cursor) ?? []).find((e) => e.id === edgeId);
      if (!edge) throw new Error(`回放失败：步骤 ${cursor} 上不存在连线 ${edgeId}`);
      path.push(edge);
      cursor = edge.to;
    }
    this.path = path;
    this.lastTransition = null;
    return this.view;
  }
}

/** BFS 求两步骤间最短连线路径 */
export function shortestPath(
  index: DeckIndex,
  pageId: string,
  fromStepId: string,
  toStepId: string,
): StepEdge[] {
  const pidx = index.pages.get(pageId)!;
  if (fromStepId === toStepId) return [];
  const prev = new Map<string, StepEdge>([[fromStepId, undefined as never]]);
  const queue = [fromStepId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const edge of pidx.outgoing.get(cur) ?? []) {
      if (prev.has(edge.to)) continue;
      prev.set(edge.to, edge);
      if (edge.to === toStepId) {
        const path: StepEdge[] = [];
        let cursor = toStepId;
        while (cursor !== fromStepId) {
          const e = prev.get(cursor)!;
          path.unshift(e);
          cursor = e.from;
        }
        return path;
      }
      queue.push(edge.to);
    }
  }
  throw new Error(`步骤 ${toStepId} 从 ${fromStepId} 不可达`);
}

/**
 * 分支残留巡检（需求 2 的验收手段）：
 * 枚举页面内所有可达路径上的画面，凡在共同步骤（branchId=null）
 * 仍能看到 branch 作用域图层项的，一律视为残留缺陷。
 */
export function findBranchLeaks(
  index: DeckIndex,
  pageId: string,
): { stepId: string; leakedItemIds: string[] }[] {
  const pidx = index.pages.get(pageId)!;
  const leaks: { stepId: string; leakedItemIds: string[] }[] = [];

  const visit = (stepId: string, path: StepEdge[]) => {
    const step = pidx.steps.get(stepId)!;
    if (step.branchId === null) {
      const view = foldPath(index, pageId, path);
      if (view.branchScopedItemIds.length) {
        leaks.push({ stepId, leakedItemIds: [...view.branchScopedItemIds] });
      }
    }
    for (const edge of pidx.outgoing.get(stepId) ?? []) {
      visit(edge.to, [...path, edge]);
    }
  };
  visit(pidx.rootStepId, []);
  return leaks;
}
