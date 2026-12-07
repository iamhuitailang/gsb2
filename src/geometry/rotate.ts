import type { MarkKind, Symbol } from '../types.ts';

export const ROTATIONS = [0, 90, 180, 270] as const;
export type RotationDeg = (typeof ROTATIONS)[number];

/**
 * 把图样旋转 90° 的整数倍,返回新的 cells 数组。
 * 注意:只旋转格内记号的布局,记号自身的名字/种类不改变
 * (凸点转完仍是凸点,不会变成别的记号)。
 * 顺时针 90°:新格 (r,c) = 旧格 (n-1-c, r)。
 */
export function rotateCells(cells: readonly MarkKind[], size: number, deg: RotationDeg): MarkKind[] {
  const times = ((deg / 90) % 4 + 4) % 4;
  let cur = cells.slice();
  for (let k = 0; k < times; k++) {
    const next: MarkKind[] = new Array(cur.length);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        next[r * size + c] = cur[(size - 1 - c) * size + r];
      }
    }
    cur = next;
  }
  return cur;
}

/** 返回旋转后的副本 Symbol,名字保留原名并附角度说明 */
export function rotatedSymbol(sym: Symbol, deg: RotationDeg): Symbol {
  if (deg === 0) return sym;
  return {
    ...sym,
    name: `${sym.name} · 旋转${deg}°`,
    cells: rotateCells(sym.cells, sym.size, deg),
  };
}
