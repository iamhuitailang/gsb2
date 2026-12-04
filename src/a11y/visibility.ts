import type { DocNode, DocTree, Visibility } from './types';
import { flatten, indexNodes } from './tree';

export interface VisibilityInfo {
  id: string;
  own: Visibility;
  /** 视觉上是否看得见 */
  visuallyVisible: boolean;
  /** 读屏线性清单里是否出现（只看本块自身，不含父级遮挡） */
  selfInReadingOrder: boolean;
  /** 读屏清单里是否最终出现；被祖先完全隐藏时为 false */
  inReadingOrder: boolean;
  /** 被哪一层祖先遮住：完全隐藏的最近祖先；装饰祖先不算（装饰只跳过自身） */
  hiddenBy: { id: string; title: string; depth: number } | null;
}

/**
 * 各可见性语义：
 * - normal：视觉可见、读屏收录
 * - decorative：视觉可见、读屏只跳过本块（子项不受牵连，单独打开仍可被读到）
 * - srOnly：视觉不可见、读屏收录（配图说明文字的典型做法）
 * - hidden：视觉与读屏都不可见，且整棵子树被连带遮住
 */
export function evaluateVisibility(tree: DocTree): Map<string, VisibilityInfo> {
  const index = indexNodes(tree);
  const flat = flatten(tree);
  const parentOf = new Map(flat.map((f) => [f.node.id, f.parentId]));
  const result = new Map<string, VisibilityInfo>();

  for (const { node } of flat) {
    const own = node.visibility;
    const selfInReadingOrder = own !== 'decorative' && own !== 'hidden';

    let hiddenBy: VisibilityInfo['hiddenBy'] = null;
    // 从最近祖先向外找，第一个完全隐藏的祖先就是遮住它的那一层；
    // display:none 语义下它同时切断视觉与读屏两个通道
    let cursor = parentOf.get(node.id) ?? null;
    while (cursor) {
      const ancestor = index.get(cursor);
      if (ancestor?.visibility === 'hidden') {
        hiddenBy = { id: ancestor.id, title: ancestor.title, depth: flat.find((f) => f.node.id === cursor)!.depth };
        break;
      }
      cursor = parentOf.get(cursor) ?? null;
    }

    // srOnly 只让本块视觉消失；hidden 自身或被 hidden 祖先遮住也算不可见
    const visuallyVisible = own !== 'srOnly' && own !== 'hidden' && hiddenBy === null;

    result.set(node.id, {
      id: node.id,
      own,
      visuallyVisible,
      selfInReadingOrder,
      inReadingOrder: selfInReadingOrder && hiddenBy === null,
      hiddenBy,
    });
  }
  return result;
}

/** 视觉清单：看得见的块，按文档顺序 */
export function visibleList(tree: DocTree): DocNode[] {
  const info = evaluateVisibility(tree);
  return flatten(tree)
    .filter((f) => info.get(f.node.id)?.visuallyVisible)
    .map((f) => f.node);
}

/** 读屏线性阅读清单：收录的块按文档顺序排列 */
export function readingList(tree: DocTree): DocNode[] {
  const info = evaluateVisibility(tree);
  return flatten(tree)
    .filter((f) => info.get(f.node.id)?.inReadingOrder)
    .map((f) => f.node);
}
