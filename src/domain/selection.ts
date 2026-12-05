import { pickCell } from './geometry';
import type { AppState, CellHit, Marker, Tile } from './types';

/**
 * 屏幕点拾取：返回所有覆盖该点的格图来源，按图层从上到下排序。
 * 重合区域一次点击即得到多条来源；pickLocked 的图不会拦截下层——
 * 锁住的上层仍在结果里（可查看其格码），下层同时返回供核对。
 */
export function hitTest(state: AppState, point: { x: number; y: number }): CellHit[] {
  const hits: CellHit[] = [];
  for (const tile of state.tiles) {
    const picked = pickCell(tile.transform, tile.cols, tile.rows, point);
    if (!picked) continue;
    hits.push({
      tileId: tile.id,
      col: picked.col,
      row: picked.row,
      local: picked.local,
      transformSnapshot: {
        rotation: tile.transform.rotation,
        flip: tile.transform.flip,
        position: { ...tile.transform.position },
        cellSize: tile.transform.cellSize,
      },
      cellCode: tile.cells[picked.row][picked.col].code,
      zOrder: tile.zOrder,
    });
  }
  return hits.sort((a, b) => b.zOrder - a.zOrder);
}

export function tileById(state: AppState, id: string): Tile | undefined {
  return state.tiles.find((t) => t.id === id);
}

/** 落在某张图某个源格上的全部标记片段（坐标始终是局部源格坐标） */
export function markersAtCell(state: AppState, tileId: string, col: number, row: number): Marker[] {
  return state.markers.filter((m) =>
    m.fragments.some((f) => f.tileId === tileId && f.col === col && f.row === row),
  );
}

/** 标记在屏幕上的全部落点（局部源格 → 当前屏幕坐标，随图变换实时计算） */
export function markerAnchorTiles(marker: Marker): string[] {
  return [...new Set(marker.fragments.map((f) => f.tileId))];
}

/** 取标记首个片段所在图，用于样式切换后回溯源格的演示 */
export function primaryFragment(marker: Marker): Marker['fragments'][number] {
  if (marker.fragments.length === 0) throw new Error('标记缺少片段');
  return marker.fragments[0];
}
