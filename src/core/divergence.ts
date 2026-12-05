import { foldPath, type StepView } from './navigation.js';
import type { DeckIndex } from './graph.js';
import type { StepEdge } from './types.js';

/** 一段最短操作过程 */
export interface OperationRoute {
  edgePath: StepEdge[];
  /** 操作标签序列，可直接展示给学生 */
  operationLabels: string[];
  view: StepView;
}

export interface DivergenceReport {
  pageId: string;
  stepId: string;
  routeA: OperationRoute;
  routeB: OperationRoute;
  /** 两条路线最终画面中有差异的图层项 */
  differingItemIds: string[];
}

interface BfsNode {
  stepId: string;
  edgePath: StepEdge[];
  /** 可见项的稳定签名，用于识别“同一步骤但样貌不同” */
  viewKey: string;
}

/**
 * 需求 4：经不同路径抵达同一步骤、看见的样子不一样时，
 * 自动给出两段最短操作过程。BFS 按路径长度分层，首次出现的
 * “步骤 × 画面签名”组合即该组合的最短抵达过程；同一步骤出现
 * 两个不同签名即构成分歧，取最先发现的一对。
 */
export function findShortestDivergentRoutes(
  index: DeckIndex,
  pageId: string,
  targetStepId?: string,
): DivergenceReport | null {
  const pidx = index.pages.get(pageId);
  if (!pidx) throw new Error(`未知页面: ${pageId}`);

  const rootView = foldPath(index, pageId, []);
  const rootKey = viewKey(rootView);
  // stepId -> 该步骤已见过的画面（每种画面保留一条最短路径）
  const seen = new Map<string, Map<string, BfsNode>>();
  seen.set(
    pidx.rootStepId,
    new Map([[rootKey, { stepId: pidx.rootStepId, edgePath: [], viewKey: rootKey }]]),
  );

  const queue: BfsNode[] = [{ stepId: pidx.rootStepId, edgePath: [], viewKey: rootKey }];
  let report: DivergenceReport | null = null;

  while (queue.length) {
    const node = queue.shift()!;
    for (const edge of pidx.outgoing.get(node.stepId) ?? []) {
      const edgePath = [...node.edgePath, edge];
      const view = foldPath(index, pageId, edgePath);
      const key = viewKey(view);
      const viewsAtStep = seen.get(edge.to) ?? new Map<string, BfsNode>();

      if (!viewsAtStep.has(key)) {
        const newNode: BfsNode = { stepId: edge.to, edgePath, viewKey: key };
        viewsAtStep.set(key, newNode);
        seen.set(edge.to, viewsAtStep);
        queue.push(newNode);

        if (viewsAtStep.size >= 2 && (targetStepId === undefined || edge.to === targetStepId)) {
          const candidates = [...viewsAtStep.values()].sort(compareBfsNodes);
          const reportHere = buildReport(index, pageId, edge.to, candidates[0]!, candidates[1]!);
          if (!report || routeCount(reportHere) < routeCount(report)) report = reportHere;
          if (targetStepId === edge.to) return reportHere;
        }
      }
    }
  }
  return report;
}

function buildReport(
  index: DeckIndex,
  pageId: string,
  stepId: string,
  a: BfsNode,
  b: BfsNode,
): DivergenceReport {
  const viewA = foldPath(index, pageId, a.edgePath);
  const viewB = foldPath(index, pageId, b.edgePath);
  const setA = new Set(viewA.visibleItemIds);
  const setB = new Set(viewB.visibleItemIds);
  const differingItemIds = [...new Set([...viewA.visibleItemIds, ...viewB.visibleItemIds])]
    .filter((id) => setA.has(id) !== setB.has(id))
    .sort();
  return {
    pageId,
    stepId,
    differingItemIds,
    routeA: toRoute(a, viewA),
    routeB: toRoute(b, viewB),
  };
}

function toRoute(node: BfsNode, view: StepView): OperationRoute {
  return {
    edgePath: node.edgePath,
    operationLabels: node.edgePath.map((e) => e.label),
    view,
  };
}

function viewKey(view: StepView): string {
  return view.visibleItemIds.join('|');
}

function compareBfsNodes(a: BfsNode, b: BfsNode): number {
  if (a.edgePath.length !== b.edgePath.length) return a.edgePath.length - b.edgePath.length;
  const la = a.edgePath.map((e) => e.id).join('>');
  const lb = b.edgePath.map((e) => e.id).join('>');
  return la < lb ? -1 : la > lb ? 1 : 0;
}

function routeCount(report: DivergenceReport): number {
  return report.routeA.edgePath.length + report.routeB.edgePath.length;
}
