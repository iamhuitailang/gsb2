import type { Vec2 } from './types';

/** 自带的简化多边形片形，顶点以 (0,0) 为中心，单位约等于厘米。 */

/** 人形剪影（头 + 躯干 + 双臂双腿的简化轮廓）。 */
export function humanShape(): Vec2[] {
  return [
    { x: -12, y: 58 },
    { x: 12, y: 58 },
    { x: 12, y: 42 },
    { x: 8, y: 42 },
    { x: 10, y: 14 },
    { x: 26, y: 22 },
    { x: 30, y: 8 },
    { x: 18, y: 0 },
    { x: 14, y: -22 },
    { x: 20, y: -58 },
    { x: 8, y: -58 },
    { x: 4, y: -24 },
    { x: -4, y: -24 },
    { x: -8, y: -58 },
    { x: -20, y: -58 },
    { x: -14, y: -22 },
    { x: -18, y: 0 },
    { x: -30, y: 8 },
    { x: -26, y: 22 },
    { x: -10, y: 14 },
    { x: -8, y: 42 },
    { x: -12, y: 42 },
  ];
}

/** 矩形（便于精确做重合/半身小样）。 */
export function rectShape(w = 60, h = 110): Vec2[] {
  return [
    { x: -w / 2, y: -h / 2 },
    { x: w / 2, y: -h / 2 },
    { x: w / 2, y: h / 2 },
    { x: -w / 2, y: h / 2 },
  ];
}

/** 菱形。 */
export function diamondShape(w = 50, h = 100): Vec2[] {
  return [
    { x: 0, y: h / 2 },
    { x: w / 2, y: 0 },
    { x: 0, y: -h / 2 },
    { x: -w / 2, y: 0 },
  ];
}

/** 圆的多边形近似。 */
export function circleShape(r = 36, segments = 24): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  }
  return pts;
}

/** 树/景片形状。 */
export function treeShape(): Vec2[] {
  return [
    { x: 0, y: 70 },
    { x: 34, y: 30 },
    { x: 20, y: 30 },
    { x: 30, y: -10 },
    { x: 14, y: -10 },
    { x: 20, y: -40 },
    { x: 8, y: -40 },
    { x: 8, y: -64 },
    { x: -8, y: -64 },
    { x: -8, y: -40 },
    { x: -20, y: -40 },
    { x: -14, y: -10 },
    { x: -30, y: -10 },
    { x: -20, y: 30 },
    { x: -34, y: 30 },
  ];
}

export const SHAPES = {
  human: humanShape,
  rect: rectShape,
  diamond: diamondShape,
  circle: circleShape,
  tree: treeShape,
} as const;

export type ShapeName = keyof typeof SHAPES;
