import type { MarkKind } from '../types.ts';

/** 每格边长(格单位制下的基准) */
export const CELL = 10;
/** 凸点/沟槽相对格子的内缩比例:相邻凸点之间保留一圈平面缝隙 */
export const INSET_RATIO = 0.12;
/** 凸点高度与沟槽深度(格单位) */
export const BUMP_H = 2;
export const GROOVE_D = 2;

export const DEFAULT_PROBE_WIDTH_THIN = 2;
/**
 * 宽触针默认宽度 = 4 格板整排宽度。
 * 标定见 scripts/calibrate.ts:角落差一格在正交方向被摊薄到 0.375
 * (容差 0.4 以下),细触针在同一方向差为 2.0。
 */
export const DEFAULT_PROBE_WIDTH_WIDE = 40;
export const DEFAULT_COLLISION_TOL = 0.4;

export const STORAGE_KEY = 'tactile-marks-lab/v1';

/**
 * 高度模型(格单位,基准平面 h=0):
 *  - 凸点格:内缩方块内为 +BUMP_H,其余为平面
 *  - 沟槽格:内缩方块内为 -GROOVE_D,其余为平面
 *  - 空格:整格平面
 * 内缩让两个相邻凸点之间有可被细触针读到的平面缝隙,
 * 宽触针同时盖住凸点与缝隙时,平均高度差被摊薄。
 */
export function surfaceHeight(kind: MarkKind): number {
  switch (kind) {
    case 'bump':
      return BUMP_H;
    case 'groove':
      return -GROOVE_D;
    case 'blank':
      return 0;
    default:
      throw new Error(`未知记号种类: ${String(kind)}`);
  }
}

/** 点 (x,y) 是否落在格 (row,col) 的特征区(内缩方块)内 */
export function inFeature(x: number, y: number, row: number, col: number): boolean {
  const m = CELL * INSET_RATIO;
  const x0 = col * CELL + m;
  const x1 = (col + 1) * CELL - m;
  const y0 = row * CELL + m;
  const y1 = (row + 1) * CELL - m;
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/** 查询任意点的表面高度;越界(画板外)按平面处理 */
export function heightAt(cells: readonly MarkKind[], size: number, x: number, y: number): number {
  const col = Math.floor(x / CELL);
  const row = Math.floor(y / CELL);
  if (row < 0 || row >= size || col < 0 || col >= size) return 0;
  const kind = cells[row * size + col];
  if (kind === 'blank' || inFeature(x, y, row, col)) return surfaceHeight(kind);
  return 0;
}
