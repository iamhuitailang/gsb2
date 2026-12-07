/** 碎片桌面变换：原纸坐标 ↔ 桌面坐标，支持平移与水平/竖直翻转。 */
import { Pt } from '../geometry/primitives';
import { Fragment, Transform } from './types';

export function applyTransform(f: Fragment, p: Pt): Pt {
  const sx = f.transform.flipH ? -1 : 1;
  const sy = f.transform.flipV ? -1 : 1;
  return {
    x: sx * (p.x - f.centroid.x) + f.centroid.x + f.transform.dx,
    y: sy * (p.y - f.centroid.y) + f.centroid.y + f.transform.dy,
  };
}

export function invertTransform(f: Fragment, p: Pt): Pt {
  const sx = f.transform.flipH ? -1 : 1;
  const sy = f.transform.flipV ? -1 : 1;
  let x = sx * (p.x - f.centroid.x - f.transform.dx);
  let y = sy * (p.y - f.centroid.y - f.transform.dy);
  return { x: x + f.centroid.x, y: y + f.centroid.y };
}

export function transformedPolygon(f: Fragment): Pt[] {
  return f.polygon.map((p) => applyTransform(f, p));
}

export function moved(transform: Transform, dx: number, dy: number): Transform {
  return { ...transform, dx: transform.dx + dx, dy: transform.dy + dy };
}
