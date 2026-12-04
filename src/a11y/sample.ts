import type { DocTree } from './types';

/**
 * 内置示例：介绍区 / 配图 / 文档目录三大块。
 * 每次调用返回深拷贝，方便「重置示例」。
 *
 * 特意埋好的教学点：
 * - intro-hidden-wrap 完全隐藏，子项 old-note 自身是普通节点，演示被祖先遮住、单独打开不漏出
 * - figure-caption 是只供辅助阅读的配图说明（视觉隐藏、读屏可读）
 * - figure-button 的朗读名引用 srOnly 短说明 figure-btn-desc
 * - share-icon 借用了文档目录里远处一行字 toc-note 当名字
 * - toc-multi 同时引用两处文字，演示拼接顺序
 * - caption-dup 与 figure-caption 文字完全相同，引用任一个都会报同名来源
 * - cyclic-a / cyclic-b 故意引用成环
 */
export function createSampleTree(): DocTree {
  return [
    {
      id: 'intro',
      title: '介绍区',
      text: '产品介绍页',
      visibility: 'normal',
      nameRefs: [],
      children: [
        {
          id: 'intro-heading',
          title: '介绍标题',
          text: '产品介绍',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'intro-deco',
          title: '分隔花纹',
          text: '花纹图案',
          visibility: 'decorative',
          nameRefs: [],
          children: [],
        },
        {
          id: 'intro-sronly',
          title: '校对说明',
          text: '以下内容由志愿者校对',
          visibility: 'srOnly',
          nameRefs: [],
          children: [],
        },
        {
          id: 'intro-hidden-wrap',
          title: '旧版说明（完全隐藏）',
          text: '已下线的 2019 版介绍',
          visibility: 'hidden',
          nameRefs: [],
          children: [
            {
              id: 'old-note',
              title: '旧文案子项',
              text: '2019 版旧文案',
              visibility: 'normal',
              nameRefs: [],
              children: [],
            },
          ],
        },
      ],
    },
    {
      id: 'figure',
      title: '配图',
      text: '秋日公园配图',
      visibility: 'normal',
      nameRefs: [],
      children: [
        {
          id: 'figure-image',
          title: '插画图片',
          text: '一张插画',
          visibility: 'decorative',
          nameRefs: [],
          children: [],
        },
        {
          id: 'figure-caption',
          title: '配图说明',
          text: '秋日公园里的长椅与落叶',
          visibility: 'srOnly',
          nameRefs: [],
          children: [],
        },
        {
          id: 'caption-dup',
          title: '摘要里的同名文字',
          text: '秋日公园里的长椅与落叶',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'figure-button',
          title: '查看按钮',
          text: '按钮',
          visibility: 'normal',
          nameRefs: ['figure-btn-desc'],
          children: [],
        },
        {
          id: 'figure-btn-desc',
          title: '按钮短说明（辅助阅读）',
          text: '查看大图',
          visibility: 'srOnly',
          nameRefs: [],
          children: [],
        },
        {
          id: 'share-icon',
          title: '分享图标',
          text: '图标',
          visibility: 'normal',
          nameRefs: ['toc-note'],
          children: [],
        },
        {
          id: 'cyclic-a',
          title: '成环节点甲',
          text: '甲的自带文字',
          visibility: 'normal',
          nameRefs: ['cyclic-b'],
          children: [],
        },
        {
          id: 'cyclic-b',
          title: '成环节点乙',
          text: '乙的自带文字',
          visibility: 'normal',
          nameRefs: ['cyclic-a'],
          children: [],
        },
      ],
    },
    {
      id: 'toc',
      title: '文档目录',
      text: '文档目录区',
      visibility: 'normal',
      nameRefs: [],
      children: [
        {
          id: 'toc-heading',
          title: '目录标题',
          text: '文档目录',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'toc-item-1',
          title: '目录项一',
          text: '第一章 起步',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'toc-item-2',
          title: '目录项二',
          text: '第二章 进阶',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'toc-note',
          title: '远处一行字',
          text: '更新于本周二',
          visibility: 'normal',
          nameRefs: [],
          children: [],
        },
        {
          id: 'toc-multi',
          title: '多来源命名块',
          text: '自带文字不应被朗读',
          visibility: 'normal',
          nameRefs: ['toc-heading', 'toc-note'],
          children: [],
        },
      ],
    },
  ];
}
