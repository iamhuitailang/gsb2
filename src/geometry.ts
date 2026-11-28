// 基础几何：点、变换、形状（圆 / 多边形）及其包含判断。
// 所有形状都定义在所属图层的局部坐标系里。

export interface Vec2 {
  x: number;
  y: number;
}

/** 局部 -> 父坐标：先旋转 rot（弧度）再平移 (tx, ty) */
export interface Transform {
  tx: number;
  ty: number;
  rot: number;
}

/** 世界点 -> 应用一层变换的逆，得到该层局部坐标 */
export function applyInverse(t: Transform, p: Vec2): Vec2 {
  const dx = p.x - t.tx;
  const dy = p.y - t.ty;
  const c = Math.cos(t.rot);
  const s = Math.sin(t.rot);
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

export type Shape =
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'polygon'; points: Vec2[] };

export function circle(cx: number, cy: number, r: number): Shape {
  return { kind: 'circle', cx, cy, r };
}

/** 点是否在形状内（局部坐标），边界算在内 */
export function contains(shape: Shape, p: Vec2): boolean {
  if (shape.kind === 'circle') {
    const dx = p.x - shape.cx;
    const dy = p.y - shape.cy;
    return dx * dx + dy * dy <= shape.r * shape.r;
  }
  // 射线法
  const pts = shape.points;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** 带倒角的矩形（八边形），中心 (cx, cy)，宽 w 高 h，倒角边长 chamfer */
export function chamferedRect(
  cx: number,
  cy: number,
  w: number,
  h: number,
  chamfer: number
): Shape {
  const hw = w / 2;
  const hh = h / 2;
  const c = chamfer;
  const pts: Vec2[] = [
    { x: cx - hw + c, y: cy - hh },
    { x: cx + hw - c, y: cy - hh },
    { x: cx + hw, y: cy - hh + c },
    { x: cx + hw, y: cy + hh - c },
    { x: cx + hw - c, y: cy + hh },
    { x: cx - hw + c, y: cy + hh },
    { x: cx - hw, y: cy + hh - c },
    { x: cx - hw, y: cy - hh + c },
  ];
  return { kind: 'polygon', points: pts };
}

/** 菱形（正方形旋转 45°），中心 (cx, cy)，"半径" r */
export function diamond(cx: number, cy: number, r: number): Shape {
  return {
    kind: 'polygon',
    points: [
      { x: cx, y: cy - r },
      { x: cx + r, y: cy },
      { x: cx, y: cy + r },
      { x: cx - r, y: cy },
    ],
  };
}
