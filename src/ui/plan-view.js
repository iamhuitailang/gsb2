// 二维平面视图：把轮廓投影到切面内的正交基，用 SVG 绘制，支持点击联动
import { convertLength, formatLength, areaUnitText } from '../core/units.js';

const COLORS = { outer: '#3fb96b', hole: '#4f8cff', open: '#e05656' };

export class PlanView {
  constructor(svgEl, onSelect) {
    this.svg = svgEl;
    this.onSelect = onSelect;
    this.selectedId = null;
  }

  // result: buildContours 输出；unit: 当前单位
  render(result, unit) {
    this.result = result;
    this.unit = unit;
    const contours = result.contours;
    if (!contours.length) {
      this.svg.innerHTML = '';
      return;
    }

    // 收集所有二维点求包围盒（显示坐标已换算单位）
    const f = convertLength(1, unit);
    const allPts = contours.flatMap((c) => c.points2D);
    const xs = allPts.map((p) => p[0] * f);
    const ys = allPts.map((p) => p[1] * f);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);
    const pad = Math.max(spanX, spanY) * 0.18;

    const W = this.svg.clientWidth || 600;
    const H = this.svg.clientHeight || 400;
    const scale = Math.min(
      (W - pad * 2.4) / spanX,
      (H - pad * 2.4) / spanY
    );
    // SVG y 向下，几何 y 向上，做翻转
    const toX = (x) => pad + (x * f - minX) * scale;
    const toY = (y) => H - pad - (y * f - minY) * scale;

    const parts = [];
    parts.push(`<rect width="${W}" height="${H}" fill="#17181d"/>`);

    // 坐标轴（切面 u/v 方向）
    parts.push(
      `<line class="plan-dim" x1="${pad}" y1="${toY(0)}" x2="${W - pad}" y2="${toY(0)}"/>`,
      `<line class="plan-dim" x1="${toX(0)}" y1="${pad}" x2="${toX(0)}" y2="${H - pad}"/>`
    );

    contours.forEach((c) => {
      const d = c.points2D
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p[0]).toFixed(2)},${toY(p[1]).toFixed(2)}`)
        .join(' ') + (c.closed ? ' Z' : '');
      const cls = c.closed ? c.role : 'open';
      const sel = c.id === this.selectedId ? ' selected' : '';
      parts.push(
        `<path class="${cls}${sel}" data-id="${c.id}" d="${d}"/>`
      );
      // 轮廓编号标签（取首点位置）
      const lp = c.points2D[0];
      parts.push(
        `<text class="plan-label" x="${toX(lp[0]) + 4}" y="${toY(lp[1]) - 4}">#${c.id}</text>`
      );
    });

    // 尺寸标注：整体宽高
    parts.push(
      `<text class="plan-label" x="${pad}" y="${H - 6}">宽 ${formatLength((maxX - minX) / f, unit)} ${unit} · 高 ${formatLength((maxY - minY) / f, unit)} ${unit} · 面积单位 ${areaUnitText(unit)}</text>`
    );

    this.svg.innerHTML = parts.join('');
    this.svg.querySelectorAll('path[data-id]').forEach((path) => {
      path.addEventListener('click', () => {
        const id = Number(path.dataset.id);
        this.setSelected(id);
        this.onSelect?.(id);
      });
    });
  }

  setSelected(id) {
    this.selectedId = id;
    this.svg.querySelectorAll('path[data-id]').forEach((p) => {
      p.classList.toggle('selected', Number(p.dataset.id) === id);
    });
  }

  clearSelection() {
    this.setSelected(null);
  }
}

export { COLORS };
