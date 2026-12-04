/**
 * 核心数据模型：一棵可编辑的文档树。
 *
 * 可见性（visibility）模拟 ARIA / CSS 的四种典型处理：
 * - normal  普通：视觉与读屏都能拿到
 * - decorative 装饰：aria-hidden 一类，读屏跳过本块，但不连带子树
 * - srOnly  只供辅助阅读：视觉上藏起来（clip 方案），读屏照常朗读
 * - hidden  完全隐藏：display:none 一类，整块连同子树都从读屏与视觉里消失
 */
export type Visibility = 'normal' | 'decorative' | 'srOnly' | 'hidden';

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  normal: '普通',
  decorative: '装饰（读屏跳过本块）',
  srOnly: '只供辅助阅读（视觉隐藏）',
  hidden: '完全隐藏（连子树一起消失）',
};

export const VISIBILITY_SHORT: Record<Visibility, string> = {
  normal: '普通',
  decorative: '装饰',
  srOnly: '辅助阅读',
  hidden: '完全隐藏',
};

export interface DocNode {
  id: string;
  /** 结构性名称，例如「配图」「文档目录」，也作为没有引用时的朗读名 */
  title: string;
  /** 承载的文字；引用关系可以指向任意节点，取的就是这段文字 */
  text: string;
  visibility: Visibility;
  /** 朗读名称引用的来源节点 id，按顺序拼接 */
  nameRefs: string[];
  children: DocNode[];
}

export type DocTree = DocNode[];
