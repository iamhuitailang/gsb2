// 纯几何函数，全局坐标单位均为毫米(mm)，不依赖 DOM，可直接被 node:test 引用。

/**
 * @typedef {{x:number, y:number}} Point
 * @typedef {{x:number, y:number, w:number, h:number}} Rect
 * @typedef {{id:string, orient:'v'|'h', pos:number}} Guide  pos 为画板世界坐标
 */

export const V = 'v';
export const H = 'h';

/** 元素在模板中的定义：锚点 = (竖向参考线, 横向参考线) 的交点，dx/dy 为相对锚点的偏移 */
export function elementLocalRect(element, localVx, localHy) {
  return {
    x: localVx + element.dx,
    y: localHy + element.dy,
    w: element.w,
    h: element.h,
  };
}

export function translateRect(r, dx, dy) {
  return { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h };
}

export function rectContainsRect(outer, inner) {
  return (
    inner.x >= outer.x - 1e-9 &&
    inner.y >= outer.y - 1e-9 &&
    inner.x + inner.w <= outer.x + outer.w + 1e-9 &&
    inner.y + inner.h <= outer.y + outer.h + 1e-9
  );
}

/** 超出部分（mm）。返回 null 表示完全在内；否则返回各方向超出量与整体矩形。 */
export function overflowAgainst(bounds, r) {
  const left = Math.max(0, bounds.x - r.x);
  const top = Math.max(0, bounds.y - r.y);
  const right = Math.max(0, r.x + r.w - (bounds.x + bounds.w));
  const bottom = Math.max(0, r.y + r.h - (bounds.y + bounds.h));
  if (left + top + right + bottom < 1e-9) return null;
  return { left, top, right, bottom, total: left + top + right + bottom };
}

/**
 * 参考线吸附。无论画布缩放多少，吸附阈值都在世界坐标(mm)下判定，
 * 保证「同倍率下实际位置」与吸附提示一致（需求 4）。
 * @param {number} pos            拖动中的候选世界坐标
 * @param {Array<{id:string, pos:number}>} targets 可吸附的其它参考线
 * @param {number} thresholdMm    吸附阈值(mm)
 * @returns {{pos:number, snapped:boolean, targetId:string|null, delta:number}}
 */
export function snapPosition(pos, targets, thresholdMm) {
  let best = null;
  for (const t of targets) {
    const d = t.pos - pos;
    if (Math.abs(d) <= thresholdMm && (!best || Math.abs(d) < Math.abs(best.delta))) {
      best = { targetId: t.id, delta: d };
    }
  }
  if (!best) return { pos, snapped: false, targetId: null, delta: 0 };
  return { pos: pos + best.delta, snapped: true, targetId: best.targetId, delta: best.delta };
}

/** 屏幕像素增量 -> 世界坐标增量：除以缩放比，保证不同倍率下位移换算一致 */
export function screenToWorldDelta(screenPx, zoom) {
  return screenPx / zoom;
}

export function worldToScreen(world, view) {
  return {
    x: (world.x - view.x) * view.zoom,
    y: (world.y - view.y) * view.zoom,
  };
}

export function screenToWorld(screen, view) {
  return {
    x: screen.x / view.zoom + view.x,
    y: screen.y / view.zoom + view.y,
  };
}

/** 两点距离(mm) */
export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 计算一个文字元素相对展签局部坐标系的实际矩形（应用模板偏移 + 手调例外）。
 * @param {object} element 模板元素定义 {key,vGuide,hGuide,w,h,dx,dy}
 * @param {number} localVx 该展签内竖向参考线的局部 x（世界参考线 pos - 展签 x）
 * @param {number} localHy 局部 y
 * @param {{dx?:number, dy?:number}} [exception] 手调例外偏移
 */
export function effectiveLocalRect(element, localVx, localHy, exception = {}) {
  const base = elementLocalRect(element, localVx, localHy);
  return translateRect(base, exception.dx ?? 0, exception.dy ?? 0);
}
