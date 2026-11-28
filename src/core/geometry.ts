import type { Card, DirtyRectStat, DirtyStats, Rect } from "./types.js";

export function cardRect(card: Card): Rect {
  return { x: card.x, y: card.y, w: card.w, h: card.h };
}

/** 判断点 (px, py) 是否在圆角矩形内(含边界), radius 按最近圆角做圆测。 */
export function insideRoundedRect(
  r: Rect,
  radius: number,
  px: number,
  py: number,
): boolean {
  if (px < r.x || px >= r.x + r.w || py < r.y || py >= r.y + r.h) {
    return false;
  }
  const rr = Math.max(0, Math.min(radius, Math.floor(Math.min(r.w, r.h) / 2)));
  if (rr === 0) return true;
  // 只可能在四个角附近被圆角裁掉, 先排除两条直边覆盖的区域。
  const innerX0 = r.x + rr;
  const innerX1 = r.x + r.w - rr;
  const innerY0 = r.y + rr;
  const innerY1 = r.y + r.h - rr;
  if (px >= innerX0 && px < innerX1) return true;
  if (py >= innerY0 && py < innerY1) return true;
  const cx = px < innerX0 ? innerX0 : innerX1 - 1;
  const cy = py < innerY0 ? innerY0 : innerY1 - 1;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= rr * rr;
}

/** 把矩形裁剪到 [0, width) x [0, height) 画布范围内; 完全在外返回 null。 */
export function clipRect(rect: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.w);
  const y1 = Math.min(height, rect.y + rect.h);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function rectsEqual(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

function rectArea(r: Rect): number {
  return r.w * r.h;
}

/**
 * 计算并集面积: 在画布像素网格上逐格统计覆盖次数,
 * union 为被覆盖至少一次的像素数, overlap 为被覆盖两次及以上的像素数。
 */
function unionAndOverlap(
  rects: Rect[],
  width: number,
  height: number,
): { union: number; overlap: number } {
  if (rects.length === 0) return { union: 0, overlap: 0 };
  // 单帧事件数量远小于 255, Uint8Array 足够记录每个像素的覆盖次数。
  const cover = new Uint8Array(width * height);
  for (const r of rects) {
    for (let y = r.y; y < r.y + r.h; y++) {
      const row = y * width;
      for (let x = r.x; x < r.x + r.w; x++) {
        cover[row + x]++;
      }
    }
  }
  let union = 0;
  let overlap = 0;
  for (let i = 0; i < cover.length; i++) {
    if (cover[i] > 0) union++;
    if (cover[i] > 1) overlap++;
  }
  return { union, overlap };
}

/** 由一组(可能越界、可能重复)脏矩形生成完整统计。 */
export function buildDirtyStats(
  rawRects: Rect[],
  width: number,
  height: number,
): DirtyStats {
  const rects: DirtyRectStat[] = [];
  const clippedRects: Rect[] = [];
  let sumRectArea = 0;
  let totalOffscreenArea = 0;

  for (const rect of rawRects) {
    const rawArea = rectArea(rect);
    const clipped = clipRect(rect, width, height);
    const clippedArea = clipped ? rectArea(clipped) : 0;
    const offscreenArea = rawArea - clippedArea;
    totalOffscreenArea += offscreenArea;
    sumRectArea += clippedArea;
    if (clipped) clippedRects.push(clipped);
    rects.push({ rect, clipped, rawArea, clippedArea, offscreenArea });
  }

  const { union, overlap } = unionAndOverlap(clippedRects, width, height);
  return {
    rects,
    sumRectArea,
    unionArea: union,
    overlapArea: overlap,
    totalOffscreenArea,
    repaintPixels: union,
  };
}

/** 空统计, 用于没有任何变化的帧。 */
export function emptyDirtyStats(): DirtyStats {
  return {
    rects: [],
    sumRectArea: 0,
    unionArea: 0,
    overlapArea: 0,
    totalOffscreenArea: 0,
    repaintPixels: 0,
  };
}
