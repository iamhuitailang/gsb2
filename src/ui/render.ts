import { cellCenterScreen, groundGlyphCompensation, orientedBox } from '../domain/geometry';
import type { AppState, Marker, Tile } from '../domain/types';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * 格图局部坐标系的 SVG transform。
 * 统一在屏幕包围盒中心做翻面/旋转，再按 cellSize 缩放并把局部中心移回原点。
 * 这只是渲染表达；拾取与回溯一律走 domain/geometry 的矩阵，不依赖本字符串。
 */
export function tileTransformString(tile: Tile): string {
  const t = tile.transform;
  const box = orientedBox(t, tile.cols, tile.rows);
  const cx = t.position.x + box.width / 2;
  const cy = t.position.y + box.height / 2;
  const parts = [`translate(${cx} ${cy})`];
  if (t.flip) parts.push('scale(-1 1)');
  if (t.rotation !== 0) parts.push(`rotate(${t.rotation})`);
  parts.push(`scale(${t.cellSize})`);
  parts.push(`translate(${-tile.cols / 2} ${-tile.rows / 2})`);
  return parts.join(' ');
}

const SURFACE_COLOR: Record<string, string> = {
  A: '#fdf2ef',
  B: '#eef5fb',
  C: '#f4f1fa',
};

export function renderTile(tile: Tile): SVGGElement {
  const g = svgEl('g', {
    'data-tile': tile.id,
    transform: tileTransformString(tile),
    class: `tile tile-${tile.id}`,
  });

  g.appendChild(
    svgEl('rect', {
      x: 0,
      y: 0,
      width: tile.cols,
      height: tile.rows,
      fill: SURFACE_COLOR[tile.id] ?? '#f8f8f8',
      stroke: '#34495e',
      'stroke-width': 0.06,
    }),
  );

  for (let c = 0; c <= tile.cols; c++) {
    g.appendChild(svgEl('line', { x1: c, y1: 0, x2: c, y2: tile.rows, stroke: '#aab7c4', 'stroke-width': 0.03 }));
  }
  for (let r = 0; r <= tile.rows; r++) {
    g.appendChild(svgEl('line', { x1: 0, y1: r, x2: tile.cols, y2: r, stroke: '#aab7c4', 'stroke-width': 0.03 }));
  }
  for (let r = 0; r < tile.rows; r++) {
    for (let c = 0; c < tile.cols; c++) {
      const text = svgEl('text', {
        x: c + 0.5,
        y: r + 0.5,
        class: 'cell-code',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-size': 0.26,
        fill: '#566573',
      });
      text.textContent = tile.cells[r][c].code;
      g.appendChild(text);
    }
  }

  const origin = svgEl('text', { x: 0.12, y: 0.32, class: 'origin-tag', 'font-size': 0.3, fill: '#c0392b' });
  origin.textContent = `${tile.id}(0,0)`;
  g.appendChild(origin);

  return g;
}

/**
 * 标记渲染。定位锚点统一由几何矩阵 cellCenterScreen（源格 → 屏幕）给出，
 * 与格图 SVG 变换相互独立：切换显示样式只改外观，锚点不变，坐标可回溯源格。
 */
export function renderMarker(state: AppState, marker: Marker): SVGGElement {
  const frag = marker.fragments[0];
  const tile = state.tiles.find((t) => t.id === frag.tileId)!;
  const center = cellCenterScreen(tile.transform, tile.cols, tile.rows, frag.col, frag.row);
  const r = tile.transform.cellSize * 0.32;
  const half = frag.coverage < 1;
  const style = state.styleOverride === 'native' ? marker.style : state.styleOverride;

  const g = svgEl('g', {
    'data-marker': marker.id,
    transform: `translate(${center.x} ${center.y})`,
    class: `marker marker-${marker.surface}`,
  });

  const dash = half ? '4 3' : '';

  if (style === 'badge') {
    g.appendChild(
      svgEl('rect', {
        x: -r,
        y: -r,
        width: r * 2,
        height: r * 2,
        rx: 6,
        fill: '#ffffff',
        'fill-opacity': 0.85,
        stroke: marker.ink,
        'stroke-width': 1.5,
        'stroke-dasharray': dash,
      }),
    );
  }

  if (marker.surface === 'paper') {
    // 纸张印刷型：内部刻度随图旋转/翻面，体现「印在纸上跟着图走」
    const inner = svgEl('g', {
      transform: `${tile.transform.flip ? 'scale(-1 1) ' : ''}rotate(${tile.transform.rotation})`,
    });
    inner.appendChild(
      svgEl('line', { x1: 0, y1: -r, x2: 0, y2: r, stroke: marker.ink, 'stroke-width': 2, 'stroke-dasharray': dash }),
    );
    inner.appendChild(svgEl('circle', { r: r * 0.35, fill: marker.ink }));
    g.appendChild(inner);
  } else {
    // 地面读取型：逆旋转抵消图的旋转，箭头在屏幕上始终指向同一阅读方向
    const comp = groundGlyphCompensation(tile.transform.rotation);
    g.setAttribute('data-ground-comp', String(comp));
    g.appendChild(
      svgEl('circle', { r, fill: 'none', stroke: marker.ink, 'stroke-width': 2, 'stroke-dasharray': dash }),
    );
    g.appendChild(svgEl('polygon', { points: '0,-11 5,6 0,2 -5,6', fill: marker.ink, transform: `rotate(${comp})` }));
  }

  // 文字标签始终屏幕正向可读，不随图转
  const label = svgEl('text', {
    y: r + 12,
    class: 'marker-label',
    'text-anchor': 'middle',
    'font-size': 11,
    fill: marker.ink,
  });
  label.textContent = half ? `${marker.code} ▱半枚` : marker.code;
  g.appendChild(label);

  return g;
}
