// 网页 UI：SVG 绘制两排波形、共享水平尺区间带、控制面板与错位搜索
import {
  analyzeSegments,
  boundedOverlap,
  gapAt,
  normalizeShape,
  rowBand,
  rowCenterY,
  sampleXs,
  searchShifts,
} from './geometry';
import {
  buildBoundaryCase,
  buildDefaultCase,
  downloadText,
  segmentsToCSV,
  segmentsToJSON,
  selfCheckBoundary,
} from './presets';
import type {
  ContactConfig,
  OverlapConfig,
  ProfilePoint,
  RowConfig,
  Segment,
  ShiftCandidate,
} from './types';

interface AppState {
  rowA: RowConfig;
  rowB: RowConfig;
  overlap: OverlapConfig;
  contact: ContactConfig;
  anchorX: number;
  candidates: ShiftCandidate[];
}

const KIND_COLOR: Record<Segment['kind'], string> = {
  contact: '#2e7d32', // 绿：连续贴合
  penetrate: '#c62828', // 红：相碰穿入
  gap: '#f9a825', // 黄：留有间隙
};
const KIND_NAME: Record<Segment['kind'], string> = {
  contact: '连续贴合',
  penetrate: '相碰穿入',
  gap: '留有间隙',
};

const SVG_W = 1080;
const SVG_H = 460;
const MARGIN = { left: 56, right: 24, top: 70, bottom: 48 };

let state: AppState = initState();

function initState(): AppState {
  const demo = buildDefaultCase();
  return { ...demo, candidates: [] };
}

const $ = (id: string) => document.getElementById(id)!;

/** 数字格式化：去掉二进制浮点长尾，最多保留 4 位小数 */
function fmt(v: number): string {
  return Number.isFinite(v) ? String(parseFloat(v.toFixed(4))) : '0';
}

export function mount(): void {
  buildControls();
  bindGlobal();
  render();
  runSelfCheck();
}

function runSelfCheck(): void {
  const r = selfCheckBoundary();
  const el = $('selfcheck');
  el.textContent = r.message;
  el.className = r.ok ? 'ok' : 'fail';
}

function bindGlobal(): void {
  $('btn-boundary').addEventListener('click', () => {
    const demo = buildBoundaryCase();
    state = { ...demo, candidates: [] };
    buildControls();
    render();
    runSelfCheck();
  });
  $('btn-reset').addEventListener('click', () => {
    state = initState();
    buildControls();
    render();
  });
  $('btn-autolift').addEventListener('click', () => {
    // 在当前 shift 下把最紧点压到间隙 0：lift 增量 = 当前最小间隙
    const [lo, hi] = boundedOverlap(state.rowA, state.rowB, state.overlap);
    if (hi <= lo) return;
    let minGap = Infinity;
    const step = Math.min(state.rowA.pitch, state.rowB.pitch) / 200;
    for (let x = lo; x <= hi; x += step) {
      minGap = Math.min(minGap, gapAt(state.rowA, state.rowB, state.overlap, x));
    }
    state.overlap.lift += minGap;
    buildControls();
    render();
  });
  $('btn-search').addEventListener('click', () => runSearch());
  $('btn-csv').addEventListener('click', exportCSV);
  $('btn-json').addEventListener('click', exportJSON);
}

// ---------------- 控制面板 ----------------

function buildControls(): void {
  buildRowPanel('panel-a', state.rowA, true);
  buildRowPanel('panel-b', state.rowB, false);
  buildOverlapPanel();
}

function buildRowPanel(containerId: string, row: RowConfig, isA: boolean): void {
  const el = $(containerId);
  el.innerHTML = `
    <h3>${row.label}</h3>
    <label>波距 pitch <input type="number" step="0.5" min="0.5" data-k="pitch" value="${fmt(row.pitch)}"></label>
    <label>长尺起点 startX <input type="number" step="0.5" data-k="startX" value="${fmt(row.startX)}"></label>
    <label>裁切左 cutLeft <input type="number" step="0.5" data-k="cutLeft" value="${fmt(row.cutLeft)}"></label>
    <label>裁切右 cutRight <input type="number" step="0.5" data-k="cutRight" value="${fmt(row.cutRight)}"></label>
    <label>基准高度 baseY <input type="number" step="0.1" data-k="baseY" value="${fmt(row.baseY)}"></label>
    <label>厚度 thickness <input type="number" step="0.05" min="0" data-k="thickness" value="${fmt(row.thickness)}"></label>
    <label class="check"><input type="checkbox" data-k="flipped" ${row.flipped ? 'checked' : ''}> 翻面（水平镜像，x 仍按原长尺）</label>
    <div class="shape-table">
      <div class="shape-head">单波截面折线（x: 0..pitch）</div>
      <div id="${containerId}-rows"></div>
      <button data-act="add-point">+ 增加折点</button>
    </div>
  `;

  el.querySelectorAll<HTMLInputElement>('input[data-k]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const k = inp.dataset.k! as keyof RowConfig;
      const target = isA ? state.rowA : state.rowB;
      if (k === 'flipped') (target as unknown as Record<string, boolean>)[k] = inp.checked;
      else (target as unknown as Record<string, number>)[k] = parseFloat(inp.value) || 0;
      if (k === 'pitch') target.shape = normalizeShape(target.shape, target.pitch);
      render();
    });
  });

  el.querySelector<HTMLButtonElement>('[data-act="add-point"]')!.addEventListener('click', () => {
    const target = isA ? state.rowA : state.rowB;
    const last = target.shape[target.shape.length - 1];
    target.shape = normalizeShape(
      [...target.shape, { x: (last?.x ?? 0) + target.pitch / 4, y: 0 }],
      target.pitch,
    );
    buildControls();
    render();
  });

  renderShapeRows(containerId, row, isA);
}

function renderShapeRows(containerId: string, row: RowConfig, isA: boolean): void {
  const wrap = $(`${containerId}-rows`);
  wrap.innerHTML = '';
  row.shape.forEach((p, idx) => {
    const line = document.createElement('div');
    line.className = 'shape-row';
    line.innerHTML = `
      <input type="number" step="0.1" value="${fmt(p.x)}" data-f="x">
      <input type="number" step="0.1" value="${fmt(p.y)}" data-f="y">
      <button data-act="del">删</button>`;
    line.querySelectorAll<HTMLInputElement>('input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const target = isA ? state.rowA : state.rowB;
        const f = inp.dataset.f as keyof ProfilePoint;
        target.shape[idx][f] = parseFloat(inp.value) || 0;
        target.shape = normalizeShape(target.shape, target.pitch);
        render();
      });
    });
    line.querySelector<HTMLButtonElement>('[data-act="del"]')!.addEventListener('click', () => {
      const target = isA ? state.rowA : state.rowB;
      if (target.shape.length <= 2) return;
      target.shape = normalizeShape(
        target.shape.filter((_, i) => i !== idx),
        target.pitch,
      );
      buildControls();
      render();
    });
    wrap.appendChild(line);
  });
}

function buildOverlapPanel(): void {
  const { overlap, contact, anchorX } = state;
  const el = $('panel-overlap');
  el.innerHTML = `
    <h3>重叠段 / 错位 / 判定</h3>
    <label>重叠左端 <input type="number" step="0.5" id="ov-left" value="${fmt(overlap.left)}"></label>
    <label>重叠右端 <input type="number" step="0.5" id="ov-right" value="${fmt(overlap.right)}"></label>
    <label>B 水平错位 shift <input type="number" step="0.1" id="ov-shift" value="${fmt(overlap.shift)}"></label>
    <label>B 垂直抬升 lift <input type="number" step="0.05" id="ov-lift" value="${fmt(overlap.lift)}"></label>
    <label>贴合容差 tolerance <input type="number" step="0.01" min="0" id="ct-tol" value="${fmt(contact.tolerance)}"></label>
    <label>固定搭接点 anchorX <input type="number" step="0.5" id="anchor-x" value="${fmt(anchorX)}"></label>
    <div class="slider-row">
      shift 拖动 <input type="range" id="shift-range" min="-12" max="12" step="0.05" value="${fmt(overlap.shift)}">
    </div>
    <div class="slider-row">
      lift 拖动 <input type="range" id="lift-range" min="-4" max="8" step="0.02" value="${fmt(overlap.lift)}">
    </div>
  `;
  const bind = (id: string, apply: (v: number) => void) =>
    $(id).addEventListener('input', (e) => {
      apply(parseFloat((e.target as HTMLInputElement).value) || 0);
      render();
    });
  bind('ov-left', (v) => (state.overlap.left = v));
  bind('ov-right', (v) => (state.overlap.right = v));
  bind('ov-shift', (v) => (state.overlap.shift = v));
  bind('ov-lift', (v) => (state.overlap.lift = v));
  bind('ct-tol', (v) => (state.contact.tolerance = Math.max(0, v)));
  bind('anchor-x', (v) => (state.anchorX = v));
  bind('shift-range', (v) => (state.overlap.shift = v));
  bind('lift-range', (v) => (state.overlap.lift = v));
}

// ---------------- 错位搜索 ----------------

function runSearch(): void {
  const range: [number, number] = [
    state.overlap.shift - state.rowB.pitch,
    state.overlap.shift + state.rowB.pitch,
  ];
  state.candidates = searchShifts(
    state.rowA,
    state.rowB,
    state.overlap,
    state.contact,
    state.anchorX,
    range,
  );
  renderCandidates();
}

function renderCandidates(): void {
  const el = $('candidates');
  if (!state.candidates.length) {
    el.innerHTML = '<p class="muted">固定点处无贴合方案（可放宽容差或移动 anchorX）。</p>';
    return;
  }
  el.innerHTML = state.candidates
    .map(
      (c, i) => `
      <div class="cand" data-shift="${c.shift}">
        <b>#${i + 1}</b> shift=${c.shift.toFixed(3)}
        ｜穿入长 ${c.penetrateLength.toFixed(2)}
        ｜间隙长 ${c.gapLength.toFixed(2)}
        ｜贴合长 ${c.contactLength.toFixed(2)}
        ｜最深冲突 x=${c.worstX.toFixed(2)} 间隙=${c.worstGap.toFixed(3)}
        ｜固定点间隙=${c.anchorGap.toFixed(3)}
        <button data-act="apply">应用</button>
      </div>`,
    )
    .join('');
  el.querySelectorAll<HTMLElement>('.cand').forEach((node) => {
    node.querySelector('button')!.addEventListener('click', () => {
      state.overlap.shift = parseFloat(node.dataset.shift!);
      buildControls();
      render();
    });
  });
}

// ---------------- 导出 ----------------

function currentSegments(): Segment[] {
  return analyzeSegments(state.rowA, state.rowB, state.overlap, state.contact);
}

function exportCSV(): void {
  downloadText('wafer-contact-intervals.csv', '﻿' + segmentsToCSV(currentSegments()), 'text/csv');
}

function exportJSON(): void {
  downloadText(
    'wafer-contact-intervals.json',
    segmentsToJSON(currentSegments(), {
      rowA: state.rowA,
      rowB: state.rowB,
      overlap: state.overlap,
      contact: state.contact,
    }),
    'application/json',
  );
}

// ---------------- SVG 渲染 ----------------

function render(): void {
  const svg = $('svg') as unknown as SVGSVGElement;
  const segs = currentSegments();
  const view = computeView();
  const { scale, xToPx, yToPx, xLo, xHi, yLo, yHi } = view;

  const parts: string[] = [];
  parts.push(renderGrid(xLo, xHi, yLo, yHi, xToPx, yToPx, scale));
  parts.push(rulerBelt(segs, xToPx, scale));
  parts.push(renderRow(state.rowA, false, xLo, xHi, xToPx, yToPx));
  parts.push(renderRow(state.rowB, true, xLo, xHi, xToPx, yToPx));
  parts.push(renderOverlapFrame(xToPx));
  parts.push(renderAnchor(xToPx));
  parts.push(renderWorstMarkers(segs, xToPx, yToPx));
  svg.innerHTML = parts.join('');

  renderSegmentTable(segs);
  renderStats(segs);
}

function computeView() {
  const xs: number[] = [];
  const ys: number[] = [];
  const consider = (row: RowConfig, shifted: boolean) => {
    const shiftX = shifted ? state.overlap.shift : 0;
    const lo = Math.max(row.cutLeft + shiftX, state.overlap.left - 2);
    const hi = Math.min(row.cutRight + shiftX, state.overlap.right + 2);
    if (hi <= lo) return;
    const rr: RowConfig = shifted
      ? { ...row, startX: row.startX + state.overlap.shift, baseY: row.baseY + state.overlap.lift }
      : row;
    for (let x = lo; x <= hi; x += Math.min(row.pitch / 20, 0.25)) {
      xs.push(x);
      const b = rowBand(rr, x);
      ys.push(b.top, b.bottom);
    }
  };
  consider(state.rowA, false);
  consider(state.rowB, true);

  // 两排窗口与重叠段完全不相交时的兜底视口，避免 Infinity 坐标
  if (!xs.length) {
    xs.push(state.overlap.left, state.overlap.right);
    ys.push(0, 1);
  }
  const xLo = Math.min(...xs, state.overlap.left) - 0.5;
  const xHi = Math.max(...xs, state.overlap.right) + 0.5;
  const yLo = Math.min(...ys) - 0.6;
  const yHi = Math.max(...ys) + 0.6;

  const plotW = SVG_W - MARGIN.left - MARGIN.right;
  const plotH = SVG_H - MARGIN.top - MARGIN.bottom;
  const scale = Math.min(plotW / (xHi - xLo), plotH / (yHi - yLo));
  const usedW = (xHi - xLo) * scale;
  const offX = MARGIN.left + (plotW - usedW) / 2;
  const xToPx = (x: number) => offX + (x - xLo) * scale;
  const yToPx = (y: number) => MARGIN.top + plotH - (y - yLo) * scale;
  return { scale, xToPx, yToPx, xLo, xHi, yLo, yHi };
}

function renderGrid(
  xLo: number,
  xHi: number,
  yLo: number,
  yHi: number,
  xToPx: (x: number) => number,
  yToPx: (y: number) => number,
  scale: number,
): string {
  const lines: string[] = [];
  const xStep = niceStep((xHi - xLo) / 12);
  for (let x = Math.ceil(xLo / xStep) * xStep; x <= xHi; x += xStep) {
    const px = xToPx(x);
    lines.push(
      `<line x1="${px}" y1="${MARGIN.top}" x2="${px}" y2="${SVG_H - MARGIN.bottom}" stroke="#e3e8ee" stroke-width="1"/>`,
    );
    lines.push(
      `<text x="${px}" y="${SVG_H - MARGIN.bottom + 16}" text-anchor="middle" class="tick">${x.toFixed(xStep < 1 ? 1 : 0)}</text>`,
    );
  }
  const yStep = niceStep((yHi - yLo) / 6);
  for (let y = Math.ceil(yLo / yStep) * yStep; y <= yHi; y += yStep) {
    const py = yToPx(y);
    lines.push(
      `<line x1="${MARGIN.left}" y1="${py}" x2="${SVG_W - MARGIN.right}" y2="${py}" stroke="#eef2f6" stroke-width="1"/>`,
    );
    lines.push(`<text x="${MARGIN.left - 8}" y="${py + 4}" text-anchor="end" class="tick">${y.toFixed(1)}</text>`);
  }
  lines.push(
    `<text x="${MARGIN.left}" y="20" class="axis-label">共享水平尺（长尺坐标，等比缩放 ${scale.toFixed(1)} px/单位）</text>`,
  );
  return lines.join('');
}

function niceStep(raw: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * pow;
}

/** 顶部贴合/穿入/间隙区间色带 */
function rulerBelt(segs: Segment[], xToPx: (x: number) => number, scale: number): string {
  const y = MARGIN.top - 26;
  const h = 14;
  const rects = segs
    .map((s) => {
      const x = xToPx(s.from);
      const w = Math.max(1, (s.to - s.from) * scale);
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${KIND_COLOR[s.kind]}" opacity="0.9"><title>${KIND_NAME[s.kind]} ${s.from.toFixed(2)}→${s.to.toFixed(2)} 间隙[${s.minGap.toFixed(3)}, ${s.maxGap.toFixed(3)}]</title></rect>`;
    })
    .join('');
  const legend = (Object.keys(KIND_COLOR) as Segment['kind'][])
    .map((k, i) => {
      const lx = SVG_W - MARGIN.right - 260 + i * 92;
      return `<rect x="${lx}" y="${y - 2}" width="12" height="12" fill="${KIND_COLOR[k]}"/><text x="${lx + 16}" y="${y + 8}" class="legend">${KIND_NAME[k]}</text>`;
    })
    .join('');
  return rects + legend;
}

function renderRow(
  row: RowConfig,
  shifted: boolean,
  xLo: number,
  xHi: number,
  xToPx: (x: number) => number,
  yToPx: (y: number) => number,
): string {
  const rr: RowConfig = shifted
    ? { ...row, startX: row.startX + state.overlap.shift, cutLeft: row.cutLeft + state.overlap.shift, cutRight: row.cutRight + state.overlap.shift, baseY: row.baseY + state.overlap.lift }
    : row;
  const lo = Math.max(rr.cutLeft, xLo);
  const hi = Math.min(rr.cutRight, xHi);
  if (hi <= lo) return '';
  const xs = sampleXs(lo, hi, rr.pitch, 48);

  // 几何坐标 → 像素坐标的折线路径
  const toPath = (geomXs: number[], yGeomAt: (x: number) => number): string =>
    geomXs
      .map((x, i) => `${i === 0 ? 'M' : 'L'}${xToPx(x).toFixed(2)},${yToPx(yGeomAt(x)).toFixed(2)}`)
      .join(' ');

  const topPath = toPath(xs, (x) => rowBand(rr, x).top);
  const bottomRev = toPath([...xs].reverse(), (x) => rowBand(rr, x).bottom);
  const fill = shifted ? 'rgba(25,118,210,0.14)' : 'rgba(123,92,64,0.14)';
  const stroke = shifted ? '#1565c0' : '#6d4c41';
  const center = toPath(xs, (x) => rowCenterY(rr, x));

  // 裁切边界
  const cuts = [lo, hi]
    .map((x) => {
      const b = rowBand(rr, x);
      return `<line x1="${xToPx(x)}" y1="${yToPx(b.top)}" x2="${xToPx(x)}" y2="${yToPx(b.bottom)}" stroke="${stroke}" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    })
    .join('');

  // 标签避开波形：上排 A 标在带顶上方，下排 B 标在带底下方
  const labelBand = rowBand(rr, lo);
  const labelY = shifted ? yToPx(labelBand.bottom) + 16 : yToPx(labelBand.top) - 8;
  return `
    <path d="${topPath} ${bottomRev.replace('M', 'L')} Z" fill="${fill}" stroke="none"/>
    <path d="${center}" fill="none" stroke="${stroke}" stroke-width="1.6"/>
    ${cuts}
    <text x="${xToPx(lo)}" y="${labelY}" class="row-label" fill="${stroke}">${rr.label}</text>`;
}

function renderOverlapFrame(xToPx: (x: number) => number): string {
  const [lo, hi] = boundedOverlap(state.rowA, state.rowB, state.overlap);
  const x1 = xToPx(state.overlap.left);
  const x2 = xToPx(state.overlap.right);
  const top = MARGIN.top;
  const bottom = SVG_H - MARGIN.bottom;
  return `
    <rect x="${x1}" y="${top}" width="${x2 - x1}" height="${bottom - top}" fill="rgba(0,0,0,0.03)" stroke="#90a4ae" stroke-dasharray="6 4"/>
    <line x1="${xToPx(lo)}" y1="${top}" x2="${xToPx(lo)}" y2="${bottom}" stroke="#37474f" stroke-width="1"/>
    <line x1="${xToPx(hi)}" y1="${top}" x2="${xToPx(hi)}" y2="${bottom}" stroke="#37474f" stroke-width="1"/>
    <text x="${(x1 + x2) / 2}" y="${top - 32}" text-anchor="middle" class="axis-label">重叠段（实际公共范围 ${lo.toFixed(2)} → ${hi.toFixed(2)}）</text>`;
}

function renderAnchor(xToPx: (x: number) => number): string {
  const x = state.anchorX;
  const px = xToPx(x);
  const g = safeGap(x);
  const color = g === null ? '#9e9e9e' : g < -1e-9 ? '#c62828' : g <= state.contact.tolerance ? '#2e7d32' : '#f9a825';
  return `
    <line x1="${px}" y1="${MARGIN.top}" x2="${px}" y2="${SVG_H - MARGIN.bottom}" stroke="${color}" stroke-width="1.4" stroke-dasharray="2 3"/>
    <circle cx="${px}" cy="${MARGIN.top - 6}" r="4" fill="${color}"/>
    <text x="${px + 6}" y="${SVG_H - MARGIN.bottom - 6}" class="tick" fill="${color}">固定点 x=${x} 间隙=${g === null ? '范围外' : g.toFixed(3)}</text>`;
}

function renderWorstMarkers(
  segs: Segment[],
  xToPx: (x: number) => number,
  yToPx: (y: number) => number,
): string {
  return segs
    .filter((s) => s.kind === 'penetrate')
    .map((s) => {
      // 最深点取区间中点附近的数值最小值
      let wx = s.from;
      let wg = Infinity;
      const step = (s.to - s.from) / 20;
      for (let x = s.from; x <= s.to; x += step) {
        const g = safeGap(x) ?? Infinity;
        if (g < wg) {
          wg = g;
          wx = x;
        }
      }
      const g = safeGap(wx)!;
      const aBand = rowBand(state.rowA, wx);
      return `<circle cx="${xToPx(wx)}" cy="${yToPx(aBand.bottom)}" r="3.5" fill="#c62828"><title>最深冲突 x=${wx.toFixed(2)} 穿深=${(-g).toFixed(3)}</title></circle>`;
    })
    .join('');
}

function safeGap(x: number): number | null {
  const [lo, hi] = boundedOverlap(state.rowA, state.rowB, state.overlap);
  if (x < lo - 1e-9 || x > hi + 1e-9) return null;
  return gapAt(state.rowA, state.rowB, state.overlap, x);
}

// ---------------- 区间表与统计 ----------------

function renderSegmentTable(segs: Segment[]): void {
  const el = $('seg-table');
  el.innerHTML = `
    <table>
      <thead><tr><th>起点</th><th>终点</th><th>长度</th><th>状态</th><th>最小间隙</th><th>最大间隙</th></tr></thead>
      <tbody>
        ${segs
          .map(
            (s) => `<tr>
            <td>${s.from.toFixed(3)}</td><td>${s.to.toFixed(3)}</td><td>${(s.to - s.from).toFixed(3)}</td>
            <td><span class="badge" style="background:${KIND_COLOR[s.kind]}">${KIND_NAME[s.kind]}</span></td>
            <td>${s.minGap.toFixed(3)}</td><td>${s.maxGap.toFixed(3)}</td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
}

function renderStats(segs: Segment[]): void {
  const total = segs.reduce((m, s) => m + (s.to - s.from), 0) || 1;
  const sum = (k: Segment['kind']) =>
    segs.filter((s) => s.kind === k).reduce((m, s) => m + (s.to - s.from), 0);
  const p = sum('penetrate');
  const c = sum('contact');
  const g = sum('gap');
  $('stats').innerHTML = `
    公共段总长 ${total.toFixed(2)} ｜
    <span style="color:${KIND_COLOR.contact}">贴合 ${c.toFixed(2)} (${((c / total) * 100).toFixed(1)}%)</span> ｜
    <span style="color:${KIND_COLOR.penetrate}">穿入 ${p.toFixed(2)} (${((p / total) * 100).toFixed(1)}%)</span> ｜
    <span style="color:${KIND_COLOR.gap}">间隙 ${g.toFixed(2)} (${((g / total) * 100).toFixed(1)}%)</span>`;
}
