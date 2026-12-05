import { validateDeck, type DeckIndex } from './graph.js';
import { foldPath } from './navigation.js';
import { findShortestDivergentRoutes } from './divergence.js';
import type { LectureDeck, StepEdge } from './types.js';

/** 导出的本地演示包：带着路径与前置图层，重开仍能复现 */
export interface DemoPackage {
  packageFormat: 'lecture-steps-demo';
  formatVersion: 1;
  exportedAt: string;
  deck: LectureDeck;
  /** 每个页面预录的路径与对应画面签名，导入时逐条重算比对 */
  replays: PageReplay[];
  checksum: string;
}

export interface PageReplay {
  pageId: string;
  paths: {
    name: string;
    /** 边 id 序列 */
    edgeIds: string[];
    /** 前置（基础）图层 */
    prerequisiteItemIds: string[];
    /** 预期可见项签名 */
    expectedVisibleItemIds: string[];
  }[];
}

/** 32 位 FNV-1a，纯字符串哈希，浏览器与 Node 结果一致 */
export function fnv1a32(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    // 无符号 32 位乘法
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 稳定的规范化 JSON 字符串（键排序），供校验与测试复用 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(',')}}`;
}

export function exportDemoPackage(deck: LectureDeck, index?: DeckIndex): DemoPackage {
  const idx = index ?? validateDeck(deck);
  const replays: PageReplay[] = [];

  for (const page of deck.pages) {
    const pidx = idx.pages.get(page.id)!;
    const paths: PageReplay['paths'] = [];

    // 录下每条“根 -> 叶子”路径，保证所有分支样貌都进包
    const dfs = (stepId: string, acc: StepEdge[]) => {
      const outgoing = pidx.outgoing.get(stepId) ?? [];
      if (outgoing.length === 0) {
        const view = foldPath(idx, page.id, acc);
        paths.push({
          name: acc.length ? acc.map((e) => e.label).join(' → ') : '根画面',
          edgeIds: acc.map((e) => e.id),
          prerequisiteItemIds: [...page.baseLayerItemIds].sort(),
          expectedVisibleItemIds: view.visibleItemIds,
        });
        return;
      }
      for (const edge of outgoing) dfs(edge.to, [...acc, edge]);
    };
    dfs(pidx.rootStepId, []);

    // 若页面存在“同步骤不同样貌”，把两段最短对照路径也录进去
    const divergence = findShortestDivergentRoutes(idx, page.id);
    if (divergence) {
      for (const [name, route] of [
        ['最短对照路线A', divergence.routeA],
        ['最短对照路线B', divergence.routeB],
      ] as const) {
        paths.push({
          name,
          edgeIds: route.edgePath.map((e) => e.id),
          prerequisiteItemIds: [...page.baseLayerItemIds].sort(),
          expectedVisibleItemIds: route.view.visibleItemIds,
        });
      }
    }
    replays.push({ pageId: page.id, paths });
  }

  const pkg: DemoPackage = {
    packageFormat: 'lecture-steps-demo',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    deck,
    replays,
    checksum: '',
  };
  pkg.checksum = fnv1a32(canonicalize({ deck, replays }));
  return pkg;
}

export interface ReproduceResult {
  ok: boolean;
  failures: string[];
  index: DeckIndex;
}

/** 重开演示包：校验结构与校验和，再逐条重放路径比对画面 */
export function importAndVerifyDemoPackage(pkg: DemoPackage): ReproduceResult {
  const failures: string[] = [];
  if (pkg.packageFormat !== 'lecture-steps-demo') failures.push('包格式标识不匹配');
  if (pkg.formatVersion !== 1) failures.push(`不支持的包版本: ${String(pkg.formatVersion)}`);

  const expectedChecksum = pkg.checksum;
  const rehashed = fnv1a32(canonicalize({ deck: pkg.deck, replays: pkg.replays }));
  if (expectedChecksum !== rehashed) {
    failures.push(`校验和不一致：包内 ${expectedChecksum}，重算 ${rehashed}（数据可能被改动）`);
  }

  let index: DeckIndex;
  try {
    index = validateDeck(pkg.deck);
  } catch (err) {
    failures.push((err as Error).message);
    return { ok: false, failures, index: undefined as never };
  }

  for (const replay of pkg.replays) {
    const pidx = index.pages.get(replay.pageId);
    if (!pidx) {
      failures.push(`回放引用了不存在的页面: ${replay.pageId}`);
      continue;
    }
    for (const recorded of replay.paths) {
      const edgePath: StepEdge[] = [];
      let cursor = pidx.rootStepId;
      let broken = false;
      for (const edgeId of recorded.edgeIds) {
        const edge = (pidx.outgoing.get(cursor) ?? []).find((e) => e.id === edgeId);
        if (!edge) {
          failures.push(`[${replay.pageId}/${recorded.name}] 路径在步骤 ${cursor} 处断线：${edgeId}`);
          broken = true;
          break;
        }
        edgePath.push(edge);
        cursor = edge.to;
      }
      if (broken) continue;
      const view = foldPath(index, replay.pageId, edgePath);
      const actual = view.visibleItemIds.join('|');
      const expected = [...recorded.expectedVisibleItemIds].sort().join('|');
      if (actual !== expected) {
        failures.push(
          `[${replay.pageId}/${recorded.name}] 画面复现不一致：应为 [${expected}]，实得 [${actual}]`,
        );
      }
      const prereq = [...recorded.prerequisiteItemIds].sort().join('|');
      const base = [...pidx.page.baseLayerItemIds].sort().join('|');
      if (prereq !== base) {
        failures.push(`[${replay.pageId}/${recorded.name}] 前置图层与页面基础图层不一致`);
      }
    }
  }

  return { ok: failures.length === 0, failures, index };
}
