import { foldPath, shortestPath } from './navigation.js';
import type { DeckIndex } from './graph.js';
import type { Effect, LayerItem, SourceRef, StepEdge } from './types.js';

/** 图层项的完整溯源信息（需求 1） */
export interface ItemTrace {
  item: LayerItem;
  source: SourceRef;
  homePageId: string;
  /** 实际出现/可参考该图层项的所有页面 */
  usedOnPages: string[];
  /** 在哪些连线上被显示或隐藏 */
  effectsOnEdges: { pageId: string; edgeId: string; op: Effect['op']; scope: Effect['scope'] }[];
}

/** 逐项溯源：每项都能查到来源与所在页 */
export function traceItem(index: DeckIndex, itemId: string): ItemTrace {
  const pos = index.items.get(itemId);
  if (pos === undefined) throw new Error(`未知图层项: ${itemId}`);
  const item = index.deck.items[pos]!;
  const effectsOnEdges: ItemTrace['effectsOnEdges'] = [];
  for (const { page } of index.deck.pages.map((p) => ({ page: p }))) {
    for (const edge of page.edges) {
      for (const effect of edge.effects) {
        if (effect.itemId === itemId) {
          effectsOnEdges.push({ pageId: page.id, edgeId: edge.id, op: effect.op, scope: effect.scope });
        }
      }
    }
  }
  return {
    item,
    source: item.source,
    homePageId: item.homePageId,
    usedOnPages: index.itemUsages.get(itemId) ?? [],
    effectsOnEdges,
  };
}

/** 抽取片段：只带目标步骤实际需要的项及其前置图层（需求 3） */
export interface ReusableFragment {
  id: string;
  sourcePageId: string;
  targetStepId: string;
  /** 目标画面真正可见的项（不含任何多余图层） */
  requiredItemIds: string[];
  /** 基础图层项（别的页复用时必须先铺底） */
  prerequisiteItemIds: string[];
  /** 从根到目标步骤的最短操作过程（导出包带路径，重开可复现） */
  edgePath: StepEdge[];
  /** 每个所需项在抽取时刻的出处快照；来源改动时据此做差异比对 */
  sourceSnapshots: Record<string, SourceRef>;
  /** 来源项被改动后，未逐项确认前不自动跟随更新 */
  pinned: Record<string, boolean>;
}

export function extractFragment(
  index: DeckIndex,
  sourcePageId: string,
  targetStepId: string,
  fragmentId: string,
): ReusableFragment {
  const pidx = index.pages.get(sourcePageId);
  if (!pidx) throw new Error(`未知页面: ${sourcePageId}`);
  if (!pidx.steps.has(targetStepId)) throw new Error(`页面 ${sourcePageId} 上没有步骤 ${targetStepId}`);

  const edgePath = shortestPath(index, sourcePageId, pidx.rootStepId, targetStepId);
  const view = foldPath(index, sourcePageId, edgePath);
  const requiredItemIds = [...view.visibleItemIds].sort();

  const prerequisiteItemIds = pidx.page.baseLayerItemIds
    .filter((id) => requiredItemIds.includes(id))
    .sort();

  const sourceSnapshots: Record<string, SourceRef> = {};
  const pinned: Record<string, boolean> = {};
  for (const id of requiredItemIds) {
    const item = index.deck.items[index.items.get(id)!]!;
    sourceSnapshots[id] = structuredClone(item.source);
    pinned[id] = false;
  }

  return {
    id: fragmentId,
    sourcePageId,
    targetStepId,
    requiredItemIds,
    prerequisiteItemIds,
    edgePath,
    sourceSnapshots,
    pinned,
  };
}

/** 来源标记变更产生的影响项 */
export interface ImpactEntry {
  fragmentId: string;
  itemId: string;
  pageId: string;
  oldSource: SourceRef;
  newSource: SourceRef;
}

/**
 * 来源标记改了：列出所有受影响、且尚未逐项确认的片段/复用处（需求 3）。
 * 已显式 keep 而钉住（pinned=true）的复用处保留旧出处，不再列为待处理项。
 */
export function listSourceChangeImpact(
  index: DeckIndex,
  fragments: ReusableFragment[],
  changedItemIds: string[],
): ImpactEntry[] {
  const changed = new Set(changedItemIds);
  const impacts: ImpactEntry[] = [];
  for (const fragment of fragments) {
    for (const itemId of fragment.requiredItemIds) {
      if (!changed.has(itemId)) continue;
      if (fragment.pinned[itemId]) continue;
      const item = index.deck.items[index.items.get(itemId)!]!;
      const oldSource = fragment.sourceSnapshots[itemId];
      if (!oldSource || sameSource(oldSource, item.source)) continue;
      impacts.push({
        fragmentId: fragment.id,
        itemId,
        pageId: fragment.sourcePageId,
        oldSource: structuredClone(oldSource),
        newSource: structuredClone(item.source),
      });
    }
  }
  return impacts;
}

/** 逐项选择：'update' 跟随新出处；'keep' 钉住旧出处 */
export type UpdateChoice = 'update' | 'keep';

export function applySourceUpdateDecisions(
  index: DeckIndex,
  fragments: ReusableFragment[],
  decisions: Record<string, UpdateChoice>,
): ReusableFragment[] {
  return fragments.map((fragment) => {
    const next = structuredClone(fragment);
    for (const [itemId, choice] of Object.entries(decisions)) {
      if (!(itemId in next.sourceSnapshots)) continue;
      if (choice === 'keep') {
        next.pinned[itemId] = true;
        continue;
      }
      const item = index.deck.items[index.items.get(itemId)!]!;
      next.sourceSnapshots[itemId] = structuredClone(item.source);
      next.pinned[itemId] = false;
    }
    return next;
  });
}

function sameSource(a: SourceRef, b: SourceRef): boolean {
  return a.book === b.book && a.page === b.page && a.figure === b.figure && a.note === b.note;
}
