import type { Effect, LectureDeck, LecturePage, LayerItem, Step, StepEdge } from './types.js';

const BOOK = '《几何旧教材·上册》';

function item(
  id: string,
  shape: LayerItem['shape'],
  x: number,
  y: number,
  homePageId: string,
  sourceNote: string,
  figure = '图3-7',
  label?: string,
): LayerItem {
  const layer: LayerItem = {
    id,
    shape,
    x,
    y,
    homePageId,
    source: { book: BOOK, page: 42, figure, note: sourceNote },
  };
  if (label) layer.label = label;
  return layer;
}

function step(id: string, parentId: string | null, title: string, branchId: string | null): Step {
  return { id, parentId, title, branchId };
}

function edge(id: string, from: string, to: string, label: string, effects: Effect[]): StepEdge {
  return { id, from, to, label, effects };
}

/**
 * 需求 5 内置样例：
 * 1) 先显示三角（根 -> 共同步骤 s1，三角为 inherited）；
 * 2) 路线 A（圆点路）/ 路线 B（短划路）分叉，各自的符号是 branch 作用域；
 * 3) 两路在 s4 会合：A 路保留三角，B 路显式隐藏三角；
 *    分支符号在会合时由引擎自动回收，不残留。
 */
function buildMainPage(): LecturePage {
  return {
    id: 'p1-main',
    title: '第42页 图3-7：圆点 / 三角 / 短划分步图',
    baseLayerItemIds: ['i-dot-base'],
    steps: [
      step('s0-root', null, '初始画面（仅基础圆点）', null),
      step('s1-triangle', 's0-root', '共同步骤：三角出现', null),
      step('s2-a-dot', 's1-triangle', '路线A：再添一个圆点', 'branch-a'),
      step('s3-b-dash', 's1-triangle', '路线B：出现短划', 'branch-b'),
      step('s4-merge', 's2-a-dot', '会合步骤：三角保留或隐藏', null),
    ],
    edges: [
      edge('e01', 's0-root', 's1-triangle', '点选“显示三角”', [
        { itemId: 'i-triangle', op: 'show', scope: 'inherited' },
      ]),
      edge('e12', 's1-triangle', 's2-a-dot', '点选路线A：圆点', [
        { itemId: 'i-dot-a', op: 'show', scope: 'branch' },
      ]),
      edge('e13', 's1-triangle', 's3-b-dash', '点选路线B：短划', [
        { itemId: 'i-dash-b', op: 'show', scope: 'branch' },
      ]),
      edge('e24', 's2-a-dot', 's4-merge', '沿路线A会合（保留三角）', []),
      edge('e34', 's3-b-dash', 's4-merge', '沿路线B会合（隐藏三角）', [
        { itemId: 'i-triangle', op: 'hide', scope: 'inherited' },
      ]),
    ],
  };
}

/** 第二页：把第一页的三角作为参考图层引用，验证跨页溯源（需求 1） */
function buildReferencePage(): LecturePage {
  return {
    id: 'p2-reference',
    title: '第43页 图3-8：引用上一页三角的练习页',
    baseLayerItemIds: ['i-dot-p2', 'i-dash-p2'],
    referencedItemIds: ['i-triangle'],
    steps: [
      step('r0-root', null, '练习页初始画面', null),
      step('r1-show-ref', 'r0-root', '参考上一页，显示三角', null),
    ],
    edges: [
      edge('er01', 'r0-root', 'r1-show-ref', '点选“引用三角”', [
        { itemId: 'i-triangle', op: 'show', scope: 'inherited' },
      ]),
    ],
  };
}

export function buildSampleDeck(): LectureDeck {
  const page1 = buildMainPage();
  const page2 = buildReferencePage();
  const items: LayerItem[] = [
    item('i-dot-base', 'dot', 120, 200, page1.id, '基础图层圆点，页面载入即显示', undefined, '基础圆点'),
    item('i-triangle', 'triangle', 260, 140, page1.id, '第一步出现的三角，两路继承状态不同', undefined, '三角'),
    item('i-dot-a', 'dot', 380, 200, page1.id, '路线A分支圆点，仅属于路线A', undefined, 'A路圆点'),
    item('i-dash-b', 'dash', 380, 260, page1.id, '路线B分支短划，仅属于路线B', undefined, 'B路短划'),
    item('i-dot-p2', 'dot', 160, 180, page2.id, '练习页自带圆点', '图3-8'),
    item('i-dash-p2', 'dash', 300, 180, page2.id, '练习页自带短划', '图3-8'),
  ];
  return {
    schemaVersion: 1,
    id: 'deck-sample-textbook',
    title: '旧教材分步图示核对样例',
    pages: [page1, page2],
    items,
  };
}
