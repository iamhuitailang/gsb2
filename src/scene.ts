// 图层树与可见性求值。
//
// 规则：
// - 每层有外轮廓 + 若干洞；子层某点可见 当且仅当 它在子层自己的可见范围内，
//   并且递归地在父层的可见范围内（父层的洞同样裁剪子层）。
// - 兄弟层按绘制次序（先画的被后画的盖住）。每层的可见范围独立求值，
//   因此一层的洞不会"穿进"兄弟层——交叠区谁在上面谁说了算。
// - 隐藏（visible=false）的层连同其子层整体不可见。

import {
  Shape,
  Transform,
  Vec2,
  applyInverse,
  chamferedRect,
  circle,
  contains,
  diamond,
} from './geometry.js';

export interface Layer {
  id: number;
  name: string;
  contour: Shape;
  holes: Shape[];
  transform: Transform;
  /** 画面颜色 */
  color: [number, number, number];
  /** 编号图颜色（与画面颜色区分，便于机器读数） */
  idColor: [number, number, number];
  visible: boolean;
  movable: boolean;
  children: Layer[];
  parent: Layer | null;
}

export interface Check {
  label: string;
  pass: boolean;
}

let nextId = 1;

function makeLayer(
  name: string,
  contour: Shape,
  holes: Shape[],
  transform: Transform,
  color: [number, number, number],
  idColor: [number, number, number],
  movable = false
): Layer {
  return {
    id: nextId++,
    name,
    contour,
    holes,
    transform,
    color,
    idColor,
    visible: true,
    movable,
    children: [],
    parent: null,
  };
}

function attach(parent: Layer, child: Layer): Layer {
  child.parent = parent;
  parent.children.push(child);
  return child;
}

/** 从根到该层的链 */
export function chainOf(layer: Layer): Layer[] {
  const chain: Layer[] = [];
  for (let l: Layer | null = layer; l; l = l.parent) chain.unshift(l);
  return chain;
}

/** 按绘制次序（深度优先，先父后子、先兄后弟）展开 */
export function flatten(root: Layer): Layer[] {
  const out: Layer[] = [];
  const walk = (l: Layer): void => {
    out.push(l);
    l.children.forEach(walk);
  };
  walk(root);
  return out;
}

/**
 * 判断世界点 p 是否落在 layer 的（含祖先约束的）可见范围内。
 * 传入 collect 时，沿途每一项范围判断都会记录进去（用于命中报告）。
 * 某一项失败即短路返回 false。
 */
export function evalChain(layer: Layer, world: Vec2, collect?: Check[]): boolean {
  let p = { x: world.x, y: world.y };
  for (const anc of chainOf(layer)) {
    p = applyInverse(anc.transform, p);
    if (!anc.visible) {
      collect?.push({ label: `${anc.name}[已隐藏]`, pass: false });
      return false;
    }
    const inContour = contains(anc.contour, p);
    collect?.push({ label: `${anc.name}.轮廓`, pass: inContour });
    if (!inContour) return false;
    for (let i = 0; i < anc.holes.length; i++) {
      const inHole = contains(anc.holes[i], p);
      collect?.push({ label: `${anc.name}.洞${i + 1}`, pass: !inHole });
      if (inHole) return false;
    }
  }
  return true;
}

/** 该像素最终归属：绘制次序里最后一个覆盖它的可见层；都没有则为 0（背景） */
export function ownerAt(root: Layer, p: Vec2): number {
  let owner = 0;
  for (const l of flatten(root)) {
    if (evalChain(l, p)) owner = l.id;
  }
  return owner;
}

export interface PresetPoint {
  label: string;
  x: number;
  y: number;
  /** 旋转前的预期归属（自测用） */
  expect: number;
}

export interface Scene {
  root: Layer;
  layers: Layer[];
  /** 可拖动 / 旋转的中间层 */
  layerB: Layer;
  presets: PresetPoint[];
  size: number;
}

/**
 * 演示画面（画布 480x480，世界原点即画布左上角）：
 *   #1 外圆窗（根层，圆形外轮廓）
 *   ├─ #2 子窗A（带倒角，两个相交的圆洞）
 *   │   └─ #3 A内菱形（底尖伸出 A 之外，用来验证父层裁剪）
 *   └─ #4 子窗B（带倒角，可拖动/旋转，与 A 交叠，盖住 A）
 *       └─ #5 B内圆（右侧伸出 B 之外）
 */
export function buildScene(): Scene {
  nextId = 1;
  const size = 480;

  const root = makeLayer(
    '外圆窗',
    circle(0, 0, 200),
    [],
    { tx: 240, ty: 240, rot: 0 },
    [74, 111, 165],
    [255, 0, 0]
  );

  const layerA = attach(
    root,
    makeLayer(
      '子窗A',
      chamferedRect(0, 0, 230, 170, 26),
      // 两个相交的洞（相交区不被 B 覆盖，能直接看到根层）
      [circle(0, -8, 34), circle(44, 12, 34)],
      { tx: -62, ty: -6, rot: 0 },
      [209, 73, 91],
      [0, 200, 0]
    )
  );

  attach(
    layerA,
    makeLayer(
      'A内菱形',
      diamond(-40, 60, 50),
      [],
      { tx: 0, ty: 0, rot: 0 },
      [242, 209, 107],
      [255, 200, 0]
    )
  );

  const layerB = attach(
    root,
    makeLayer(
      '子窗B',
      chamferedRect(0, 0, 210, 150, 22),
      [circle(60, -35, 26)],
      { tx: 78, ty: 18, rot: 0 },
      [46, 134, 171],
      [0, 80, 255],
      true
    )
  );

  attach(
    layerB,
    makeLayer(
      'B内圆',
      circle(88, 20, 30),
      [],
      { tx: 0, ty: 0, rot: 0 },
      [241, 143, 1],
      [200, 0, 255]
    )
  );

  const presets: PresetPoint[] = [
    { label: 'P1 圆窗右缘内侧', x: 438, y: 240, expect: 1 },
    { label: 'P2 圆窗右缘外侧', x: 443, y: 240, expect: 0 },
    { label: 'P3 A洞1中心(洞穿到根层)', x: 178, y: 226, expect: 1 },
    { label: 'P4 A两洞相交处', x: 200, y: 236, expect: 1 },
    { label: 'P5 A洞内但被B盖住(洞不穿兄弟层)', x: 240, y: 250, expect: 4 },
    { label: 'P6 A与B交叠区', x: 240, y: 200, expect: 4 },
    { label: 'P7 A内菱形内部', x: 138, y: 300, expect: 3 },
    { label: 'P8 菱形底尖(被父层A裁掉)', x: 138, y: 330, expect: 1 },
    { label: 'P9 B内圆内部', x: 400, y: 270, expect: 5 },
    { label: 'P10 B内圆右尖(被父层B裁掉)', x: 430, y: 278, expect: 1 },
    { label: 'P11 B倒角外(切掉的角)', x: 415, y: 191, expect: 1 },
    { label: 'P12 B倒角内(保留的角)', x: 411, y: 195, expect: 4 },
  ];

  return { root, layers: flatten(root), layerB, presets, size };
}
