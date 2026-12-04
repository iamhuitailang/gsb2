import type { DocNode, DocTree } from './types';

export interface FlatNode {
  node: DocNode;
  parentId: string | null;
  depth: number;
}

/** 深度优先摊平，parentId 指向直接父节点，depth 从 0 起 */
export function flatten(tree: DocTree): FlatNode[] {
  const out: FlatNode[] = [];
  const walk = (nodes: DocNode[], parentId: string | null, depth: number): void => {
    for (const node of nodes) {
      out.push({ node, parentId, depth });
      walk(node.children, node.id, depth + 1);
    }
  };
  walk(tree, null, 0);
  return out;
}

export function indexNodes(tree: DocTree): Map<string, DocNode> {
  const map = new Map<string, DocNode>();
  for (const { node } of flatten(tree)) map.set(node.id, node);
  return map;
}

export function findNode(tree: DocTree, id: string): DocNode | undefined {
  return indexNodes(tree).get(id);
}

/** 从根到该节点的祖先 id 链（不含自身） */
export function ancestorIds(tree: DocTree, id: string): string[] {
  for (const flat of flatten(tree)) {
    if (flat.node.id !== id) continue;
    const chain: string[] = [];
    let cursor = flat.parentId;
    const parentOf = new Map(flatten(tree).map((f) => [f.node.id, f.parentId]));
    while (cursor) {
      chain.unshift(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    return chain;
  }
  return [];
}

export interface MoveResult {
  tree: DocTree;
  moved: boolean;
}

/** 不可变地从树上摘下节点（返回新树与被摘下的节点） */
function detach(tree: DocTree, id: string): { tree: DocTree; detached: DocNode | null } {
  const next = tree.map((n) => structuredClone(n));
  let detached: DocNode | null = null;
  const walk = (nodes: DocNode[]): DocNode[] =>
    nodes.flatMap((n) => {
      if (n.id === id) {
        detached = n;
        return [];
      }
      return [{ ...n, children: walk(n.children) }];
    });
  return { tree: walk(next), detached };
}

function insertAt(nodes: DocNode[], targetId: string | null, block: DocNode, position: 'before' | 'after' | 'child'): DocNode[] {
  if (targetId === null) {
    return position === 'before' ? [block, ...nodes] : [...nodes, block];
  }
  const out: DocNode[] = [];
  for (const n of nodes) {
    if (n.id === targetId) {
      if (position === 'before') out.push(block, n);
      else if (position === 'after') out.push(n, block);
      else out.push({ ...n, children: [block, ...n.children] });
    } else {
      out.push({ ...n, children: insertAt(n.children, targetId, block, position) });
    }
  }
  return out;
}

/**
 * 把 sourceId 拖到 targetId 附近。
 * 拒绝把节点拖进自己的子树（会变成自己后代的后代）。
 * 拖动只改位置，不动任何 nameRefs —— 引用按 id 继续指向同一来源。
 */
export function moveNode(
  tree: DocTree,
  sourceId: string,
  targetId: string,
  position: 'before' | 'after' | 'child',
): MoveResult {
  if (sourceId === targetId) return { tree, moved: false };
  if (ancestorIds(tree, targetId).includes(sourceId)) return { tree, moved: false };

  const { tree: withoutSource, detached } = detach(tree, sourceId);
  if (!detached) return { tree, moved: false };
  return { tree: insertAt(withoutSource, targetId, detached, position), moved: true };
}

/**
 * 真正删除一个节点（连同子树）。返回新树；引用清理由调用方在校验阶段处理，
 * 校验器会把指向已删节点的引用标成 dangling 并给出受影响标记。
 */
export function removeNode(tree: DocTree, id: string): DocTree {
  return detach(tree, id).tree;
}
