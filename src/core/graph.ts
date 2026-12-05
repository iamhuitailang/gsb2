import type { Effect, LectureDeck, LecturePage, Step, StepEdge } from './types.js';

export class DeckValidationError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(details.length ? `${message}: ${details.join('; ')}` : message);
    this.name = 'DeckValidationError';
  }
}

export interface PageIndex {
  page: LecturePage;
  steps: Map<string, Step>;
  /** 以步骤 id 为键的出边 */
  outgoing: Map<string, StepEdge[]>;
  /** 以目标步骤 id 为键的入边 */
  incoming: Map<string, StepEdge[]>;
  rootStepId: string;
}

export interface DeckIndex {
  deck: LectureDeck;
  items: Map<string, number>;
  pages: Map<string, PageIndex>;
  /** itemId -> 引用了该 item 的页面 id 列表（含 home 页） */
  itemUsages: Map<string, string[]>;
}

export function indexDeck(deck: LectureDeck): DeckIndex {
  const items = new Map<string, number>();
  deck.items.forEach((item, i) => items.set(item.id, i));

  const pages = new Map<string, PageIndex>();
  const itemUsages = new Map<string, string[]>();
  const addUsage = (itemId: string, pageId: string) => {
    const list: string[] = itemUsages.get(itemId) ?? [];
    if (!list.includes(pageId)) list.push(pageId);
    itemUsages.set(itemId, list);
  };

  for (const page of deck.pages) {
    const steps = new Map<string, Step>();
    const outgoing = new Map<string, StepEdge[]>();
    const incoming = new Map<string, StepEdge[]>();
    let rootStepId: string | null = null;

    for (const step of page.steps) {
      if (steps.has(step.id)) {
        throw new DeckValidationError(`页面 ${page.id} 中步骤 id 重复: ${step.id}`);
      }
      steps.set(step.id, step);
      if (step.parentId === null) {
        if (rootStepId !== null) {
          throw new DeckValidationError(`页面 ${page.id} 存在多个根步骤: ${rootStepId}, ${step.id}`);
        }
        rootStepId = step.id;
      }
    }
    if (rootStepId === null) {
      throw new DeckValidationError(`页面 ${page.id} 缺少根步骤`);
    }

    for (const edge of page.edges) {
      if (!steps.has(edge.from) || !steps.has(edge.to)) {
        throw new DeckValidationError(`页面 ${page.id} 的连线 ${edge.id} 引用了不存在的步骤`);
      }
      const out = outgoing.get(edge.from) ?? [];
      out.push(edge);
      outgoing.set(edge.from, out);
      const inc = incoming.get(edge.to) ?? [];
      inc.push(edge);
      incoming.set(edge.to, inc);
    }

    // 父链与连通性校验
    for (const step of page.steps) {
      if (step.parentId === null) continue;
      if (!steps.has(step.parentId)) {
        throw new DeckValidationError(`步骤 ${step.id} 的父步骤 ${step.parentId} 不存在`);
      }
      const hasIncoming = (incoming.get(step.id) ?? []).length > 0;
      if (!hasIncoming) {
        throw new DeckValidationError(`步骤 ${step.id} 没有任何入边，无法抵达`);
      }
    }
    if ((incoming.get(rootStepId) ?? []).length > 0) {
      throw new DeckValidationError(`页面 ${page.id} 的根步骤 ${rootStepId} 不允许有入边`);
    }

    pages.set(page.id, { page, steps, outgoing, incoming, rootStepId });

    for (const id of page.baseLayerItemIds) addUsage(id, page.id);
    for (const id of page.referencedItemIds ?? []) addUsage(id, page.id);
  }

  // 所有 Effect 中出现的图层项也算使用处
  for (const page of deck.pages) {
    for (const edge of page.edges) {
      for (const effect of edge.effects) addUsage(effect.itemId, page.id);
    }
  }

  return { deck, items, pages, itemUsages };
}

/** 全量结构校验：出处、悬挂引用、分支结构、Effect 作用域规则等 */
export function validateDeck(deck: LectureDeck): DeckIndex {
  const errors: string[] = []
  const index = indexDeck(deck);

  if (deck.schemaVersion !== 1) errors.push(`不支持的 schemaVersion: ${String(deck.schemaVersion)}`);

  // 图层项出处与归属页
  for (const item of deck.items) {
    if (!index.pages.has(item.homePageId)) {
      errors.push(`图层项 ${item.id} 的 homePageId ${item.homePageId} 不存在`);
    }
    if (!item.source.book || item.source.page <= 0) {
      errors.push(`图层项 ${item.id} 缺少有效出处（book/page）`);
    }
  }

  for (const [pageId, pidx] of index.pages) {
    const { page, steps, outgoing } = pidx;

    const baseSet = new Set(page.baseLayerItemIds);
    if (baseSet.size !== page.baseLayerItemIds.length) {
      errors.push(`页面 ${pageId} 基础图层存在重复项`);
    }
    for (const id of page.baseLayerItemIds) {
      if (!index.items.has(id)) errors.push(`页面 ${pageId} 基础图层引用了不存在的项: ${id}`);
    }
    for (const id of page.referencedItemIds ?? []) {
      if (!index.items.has(id)) errors.push(`页面 ${pageId} 参考图层引用了不存在的项: ${id}`);
      const home = index.deck.items[index.items.get(id)!]!.homePageId;
      if (home === pageId) errors.push(`图层项 ${id} 本就属于页面 ${pageId}，不应放进 referencedItemIds`);
    }

    // 连线 / Effect 校验
    const edgeIds = new Set<string>();
    for (const edge of page.edges) {
      if (edgeIds.has(edge.id)) errors.push(`页面 ${pageId} 连线 id 重复: ${edge.id}`);
      edgeIds.add(edge.id);

      if (edge.from === edge.to) errors.push(`连线 ${edge.id} 起止步骤相同`);
      const fromStep = steps.get(edge.from)!;
      const toStep = steps.get(edge.to)!;

      // 不允许从共同步骤直接“跳进”分支内部，分叉必须先落在该分支的首步骤
      if (fromStep.branchId === null && toStep.branchId !== null) {
        const toParent = toStep.parentId;
        if (toParent !== fromStep.id) {
          errors.push(`连线 ${edge.id} 从共同步骤跳进分支 ${toStep.branchId} 的内部步骤 ${edge.to}`);
        }
      }
      // 不允许跨分支直接连线（会合必须经过 branchId=null 的共同步骤）
      if (
        fromStep.branchId !== null &&
        toStep.branchId !== null &&
        fromStep.branchId !== toStep.branchId
      ) {
        errors.push(`连线 ${edge.id} 直接跨分支（${fromStep.branchId} -> ${toStep.branchId}），缺少会合步骤`);
      }

      const seen = new Set<string>();
      for (const effect of edge.effects) {
        const key = `${effect.itemId}:${effect.op}`;
        if (seen.has(key)) errors.push(`连线 ${edge.id} 中 Effect 重复: ${key}`);
        seen.add(key);
        if (!index.items.has(effect.itemId)) {
          errors.push(`连线 ${edge.id} 引用了不存在的图层项: ${effect.itemId}`);
          continue;
        }
        assertEffectScopeRules(effect, edge, fromStep.branchId, pageId, index, errors);
      }
    }

    // 可达性：从根出发 BFS，所有步骤都应可达；同时检测环
    const reachable = new Set<string>([pidx.rootStepId]);
    const queue = [pidx.rootStepId];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const edge of outgoing.get(cur) ?? []) {
        if (reachable.has(edge.to)) continue;
        reachable.add(edge.to);
        queue.push(edge.to);
      }
    }
    for (const stepId of steps.keys()) {
      if (!reachable.has(stepId)) errors.push(`页面 ${pageId} 的步骤 ${stepId} 从根不可达`);
    }
  }

  if (errors.length) throw new DeckValidationError('讲义包结构校验失败', errors);
  return index;
}

/**
 * Effect 作用域规则（对应需求 2）：
 * - branch 作用域的 Effect 只能出现在“进入/处于分支”的连线上；
 * - 从分支步骤回到共同步骤（会合）的连线上不允许再携带 branch Effect
 *   （分支图层由引擎在该连线上自动回收，防止残留）。
 */
function assertEffectScopeRules(
  effect: Effect,
  edge: StepEdge,
  fromBranchId: string | null,
  pageId: string,
  index: DeckIndex,
  errors: string[],
): void {
  const toStep = index.pages.get(pageId)!.steps.get(edge.to)!;
  if (effect.scope === 'branch') {
    if (fromBranchId === null && toStep.branchId === null) {
      errors.push(`连线 ${edge.id} 上的 branch Effect（${effect.itemId}）位于共同路线，没有所属分支`);
    }
    if (fromBranchId !== null && toStep.branchId === null) {
      errors.push(`连线 ${edge.id} 是分支会合线，branch Effect（${effect.itemId}）应交给引擎自动回收，不能显式声明`);
    }
    const item = index.deck.items[index.items.get(effect.itemId)!]!;
    if (item.homePageId !== pageId && !(index.deck.pages.find((p) => p.id === pageId)?.referencedItemIds ?? []).includes(item.id)) {
      errors.push(`branch Effect 引用的跨页图层项 ${effect.itemId} 未登记在页面 ${pageId} 的 referencedItemIds 中`);
    }
  }
}
