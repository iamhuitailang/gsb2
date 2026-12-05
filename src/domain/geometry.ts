/**
 * 几何核心：局部地图片的朝向、位置与正/逆映射。
 *
 * 约定：
 * - 局部坐标 (local) 以格图左上角为原点，x 向右、y 向下，单位为「格」（格中心 = (col+0.5, row+0.5)）。
 * - 屏幕坐标 (screen) 以工作区左上角为原点，单位为像素。
 * - 一张图的变换只由自身的 rotation（0/90/180/270，顺时针）、flip（翻面 = 水平镜像）、
 *   position（局部原点在屏幕上的像素位置）与 cellSize 决定，与图层顺序（zOrder）完全无关。
 *
 * 正向 localToScreen 与逆向 screenToLocal 互逆，保证任何显示样式下标记都能回溯到源格。
 */

export type Rotation = 0 | 90 | 180 | 270;

export interface TileTransform {
  /** 局部图在工作区中的原点（左上角基点）像素坐标 */
  position: { x: number; y: number };
  /** 顺时针旋转角度，只取 0/90/180/270 */
  rotation: Rotation;
  /** 翻面（水平镜像）。翻面与旋转可叠加，先镜像后旋转 */
  flip: boolean;
  /** 每格边长（像素），缩放不改变朝向语义 */
  cellSize: number;
}

export interface Point {
  x: number;
  y: number;
}

/** 2D 仿射矩阵（齐次坐标，最后一行固定为 0 0 1） */
export interface Mat3 {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Mat3 = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function multiply(m1: Mat3, m2: Mat3): Mat3 {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

export function applyMatrix(m: Mat3, p: Point): Point {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

/**
 * 对格坐标的顺时针旋转（屏幕坐标 y 向下，线性部分为 [[cos,-sin],[sin,cos]]），
 * 并平移使旋转后的格图仍落在正坐标象限。宽 w、高 h 分别处理，长方形也成立。
 * 角度与平移对应：
 *   0°            (x,y)
 *   90°           (h-y, x)
 *   180°          (w-x, h-y)
 *   270°          (y, w-x)
 */
function rotationMatrix(r: Rotation, w: number, h: number): Mat3 {
  switch (r) {
    case 0:
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    case 90:
      return { a: 0, b: 1, c: -1, d: 0, e: h, f: 0 };
    case 180:
      return { a: -1, b: 0, c: 0, d: -1, e: w, f: h };
    case 270:
      return { a: 0, b: -1, c: 1, d: 0, e: 0, f: w };
  }
}

/** 水平镜像（沿局部图竖直中线翻面），width 为格宽；镜像后形状仍占 [0,w]×[0,h] */
function flipMatrix(width: number): Mat3 {
  return { a: -1, b: 0, c: 0, d: 1, e: width, f: 0 };
}

/**
 * 局部坐标（格）→ 屏幕坐标（像素）的完整矩阵。
 * 顺序：先按宽度翻面，再旋转（旋转矩阵内置对旋转后尺寸的平移修正），再缩放、平移到 position。
 */
export function localToScreenMatrix(t: TileTransform, cols: number, rows: number): Mat3 {
  const oriented = t.flip
    ? multiply(rotationMatrix(t.rotation, cols, rows), flipMatrix(cols))
    : rotationMatrix(t.rotation, cols, rows);
  const scale: Mat3 = { a: t.cellSize, b: 0, c: 0, d: t.cellSize, e: 0, f: 0 };
  const translate: Mat3 = { a: 1, b: 0, c: 0, d: 1, e: t.position.x, f: t.position.y };
  return multiply(translate, multiply(scale, oriented));
}

/** 矩阵求逆：本应用里的矩阵始终为「旋转/镜像 + 均匀缩放 + 平移」，行列式非零 */
export function invert(m: Mat3): Mat3 {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) throw new Error('矩阵不可逆');
  const invDet = 1 / det;
  return {
    a: m.d * invDet,
    b: -m.b * invDet,
    c: -m.c * invDet,
    d: m.a * invDet,
    e: (m.c * m.f - m.d * m.e) * invDet,
    f: (m.b * m.e - m.a * m.f) * invDet,
  };
}

export function localToScreen(t: TileTransform, cols: number, rows: number, p: Point): Point {
  return applyMatrix(localToScreenMatrix(t, cols, rows), p);
}

/** 屏幕像素 → 局部格坐标（可能落在格图范围之外，由调用方判定） */
export function screenToLocal(t: TileTransform, cols: number, rows: number, p: Point): Point {
  return applyMatrix(invert(localToScreenMatrix(t, cols, rows)), p);
}

/** 局部 (col,row) 格中心的屏幕坐标 */
export function cellCenterScreen(t: TileTransform, cols: number, rows: number, col: number, row: number): Point {
  return localToScreen(t, cols, rows, { x: col + 0.5, y: row + 0.5 });
}

/** 屏幕点是否落在某张格图范围内；命中时返回局部格坐标与整数格索引 */
export function pickCell(
  t: TileTransform,
  cols: number,
  rows: number,
  p: Point,
): { col: number; row: number; local: Point } | null {
  const local = screenToLocal(t, cols, rows, p);
  const col = Math.floor(local.x);
  const row = Math.floor(local.y);
  if (col < 0 || row < 0 || col >= cols || row >= rows) return null;
  return { col, row, local };
}

/** 旋转/翻面后格图在屏幕上的包围盒尺寸（像素） */
export function orientedBox(t: TileTransform, cols: number, rows: number): { width: number; height: number } {
  const swapped = t.rotation === 90 || t.rotation === 270;
  const w = swapped ? rows : cols;
  const h = swapped ? cols : rows;
  return { width: w * t.cellSize, height: h * t.cellSize };
}

/** 顺时针旋转 90 度（循环 0→90→180→270→0） */
export function rotateCW(r: Rotation): Rotation {
  return ((r + 90) % 360) as Rotation;
}

/**
 * 地面读取型标记的字形补偿旋转。
 * 纸张印刷型随图旋转（返回 0，外层直接套用图变换）；
 * 地面读取型要求字形在屏幕上始终正向，因此要抵消图自身的旋转。
 * 翻面不改变文字阅读方向的角度语义，只做镜像，由外层 scale(-1,1) 处理。
 */
export function groundGlyphCompensation(r: Rotation): Rotation {
  return ((360 - r) % 360) as Rotation;
}
