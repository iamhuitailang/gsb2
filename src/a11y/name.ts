import type { DocNode, DocTree } from './types';
import { flatten, indexNodes } from './tree';

export type NameIssueKind = 'dangling' | 'duplicate-source' | 'cycle' | 'self-cycle';

export interface NameIssue {
  kind: NameIssueKind;
  /** 持有问题引用的节点 */
  ownerId: string;
  /** 出问题的引用位置（nameRefs 下标）；环检测时给 -1 */
  refIndex: number;
  /** 涉及的引用目标 id（dangling 时可能在树上已不存在） */
  targetId?: string;
  message: string;
}

export interface ResolvedName {
  ownerId: string;
  /** 按 nameRefs 顺序拼出的片段；失效引用以占位片段保留并标注 */
  segments: { sourceId: string; text: string; ok: boolean }[];
  /** 拼接后的完整朗读名（失效片段用「⟨缺失:id⟩」占位） */
  spoken: string;
  issues: NameIssue[];
}

/** 找出 text 相同的所有来源节点（同名来源） */
export function duplicateTextSources(tree: DocTree): Map<string, DocNode[]> {
  const groups = new Map<string, DocNode[]>();
  for (const { node } of flatten(tree)) {
    const key = node.text.trim();
    if (!key) continue;
    const bucket = groups.get(key) ?? [];
    bucket.push(node);
    groups.set(key, bucket);
  }
  for (const [key, bucket] of groups) {
    if (bucket.length < 2) groups.delete(key);
  }
  return groups;
}

/**
 * 沿 nameRefs 展开引用链：owner -> ref[0] -> ref[0].ref[0] -> ...
 * 返回链上节点 id；出现环时带上环上的全部 id（含回到起点的闭合点）。
 */
export function expandRefChain(tree: DocTree, startId: string): { chain: string[]; cycle: string[] | null } {
  const index = indexNodes(tree);
  const chain: string[] = [];
  const seen = new Map<string, number>();
  let cursor: string | undefined = startId;

  while (cursor !== undefined) {
    if (seen.has(cursor)) {
      return { chain, cycle: chain.slice(seen.get(cursor)!) };
    }
    seen.set(cursor, chain.length);
    chain.push(cursor);
    cursor = index.get(cursor)?.nameRefs[0];
  }
  return { chain, cycle: null };
}

/** 全树引用诊断：失效引用、同名来源、自引与多跳环 */
export function diagnoseNames(tree: DocTree): NameIssue[] {
  const index = indexNodes(tree);
  const issues: NameIssue[] = [];
  const duplicates = duplicateTextSources(tree);

  for (const { node } of flatten(tree)) {
    node.nameRefs.forEach((refId, refIndex) => {
      const target = index.get(refId);
      if (!target) {
        issues.push({
          kind: 'dangling',
          ownerId: node.id,
          refIndex,
          targetId: refId,
          message: `「${node.title}」的第 ${refIndex + 1} 个引用已失效：来源 ${refId} 不在文档里`,
        });
        return;
      }
      if (refId === node.id) {
        issues.push({
          kind: 'self-cycle',
          ownerId: node.id,
          refIndex,
          targetId: refId,
          message: `「${node.title}」的朗读名绕回了自己`,
        });
      }
      const twins = duplicates.get(target.text.trim());
      if (twins && twins.length > 1) {
        const other = twins.filter((t) => t.id !== refId).map((t) => t.title);
        issues.push({
          kind: 'duplicate-source',
          ownerId: node.id,
          refIndex,
          targetId: refId,
          message: `引用来源「${target.title}」的文字与 ${other.join('、')} 同名，读屏听到的名字无法区分`,
        });
      }
    });

    const { cycle } = expandRefChain(tree, node.id);
    if (cycle && cycle.length > 0 && !issues.some((i) => i.kind === 'self-cycle' && i.ownerId === node.id)) {
      const titles = cycle.map((id) => index.get(id)?.title ?? id).join(' → ');
      issues.push({
        kind: 'cycle',
        ownerId: node.id,
        refIndex: -1,
        message: `引用成环：${titles} → 回到起点`,
      });
    }
  }
  return issues;
}

/** 解析单个节点的朗读名（含本节点自身的问题） */
export function resolveName(tree: DocTree, ownerId: string): ResolvedName | undefined {
  const index = indexNodes(tree);
  const owner = index.get(ownerId);
  if (!owner) return undefined;
  const allIssues = diagnoseNames(tree);
  const segments = owner.nameRefs.map((refId, i) => {
    const source = index.get(refId);
    return source
      ? { sourceId: refId, text: source.text, ok: true }
      : { sourceId: refId, text: `⟨缺失:${i + 1}⟩`, ok: false };
  });
  const spoken = segments.length
    ? segments.map((s) => s.text).join('')
    : owner.text || owner.title;
  return {
    ownerId,
    segments,
    spoken,
    issues: allIssues.filter((i) => i.ownerId === ownerId),
  };
}

/** 批量解析，供清单渲染 */
export function resolveAllNames(tree: DocTree): Map<string, ResolvedName> {
  const all = diagnoseNames(tree);
  const index = indexNodes(tree);
  const out = new Map<string, ResolvedName>();
  for (const { node } of flatten(tree)) {
    const segments = node.nameRefs.map((refId, i) => {
      const source = index.get(refId);
      return source
        ? { sourceId: refId, text: source.text, ok: true }
        : { sourceId: refId, text: `⟨缺失:${i + 1}⟩`, ok: false };
    });
    out.set(node.id, {
      ownerId: node.id,
      segments,
      spoken: segments.length ? segments.map((s) => s.text).join('') : node.text || node.title,
      issues: all.filter((i) => i.ownerId === node.id),
    });
  }
  return out;
}
