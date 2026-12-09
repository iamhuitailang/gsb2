// 升温坡段折线图：视口降采样 + rAF 合帧，保证 180000 点下交互仍是短任务。
// 缩放（滚轮/按钮/拖拽平移）与测组高亮在后台统计期间照常工作，互不阻塞。
import { COUNT, BAND_COUNT, probe } from './data-model.js';

const palette = band => `hsl(${(band * 360) / BAND_COUNT} 62% 40%)`;
const MISSING_COLOR = '#c2700d'; // 缺测：琥珀色，只画在底部缺测带，不暗示任何数值
const MISSING_FILL = 'rgba(194, 112, 13, .55)';
const ZERO_COLOR = '#006c65';    // 有效零：青色点，落在零线上，与缺测明确区分
const ENVELOPE = 'rgba(23, 78, 71, .18)';
const MIN_SPAN = 40;             // 最小视窗（行数），防止无限放大
const MARKER_THRESHOLD = 6000;   // 视窗小于该值时逐个画缺测/零值标记

export function createChart(canvas, tooltip, onSelect) {
  const ctx = canvas.getContext('2d');
  const state = {
    dataset: null,
    view: { start: 0, end: COUNT },
    selected: null,
    hover: null,
    domain: [-210, 210],
    dragging: null,
    raf: 0,
  };

  function scheduleDraw() {
    if (!state.raf) state.raf = requestAnimationFrame(() => { state.raf = 0; draw(); });
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const pixelW = Math.round(width * dpr);
    const pixelH = Math.round(height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width, height };
  }

  const pad = { left: 46, right: 12, top: 12, bottom: 44 };

  function xFor(index, plotW) {
    const { start, end } = state.view;
    return pad.left + ((index - start) / (end - start)) * plotW;
  }

  function clampView() {
    const { view } = state;
    if (view.end - view.start < MIN_SPAN) {
      const mid = (view.start + view.end) / 2;
      view.start = mid - MIN_SPAN / 2;
      view.end = mid + MIN_SPAN / 2;
    }
    if (view.start < 0) { view.end -= view.start; view.start = 0; }
    if (view.end > COUNT) { view.start -= view.end - COUNT; view.end = COUNT; }
    view.start = Math.max(0, view.start);
    view.end = Math.min(COUNT, view.end);
  }

  function draw() {
    if (!state.dataset) return;
    const { width, height } = resize();
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const { value, bandOf, missing } = state.dataset;
    const [minV, maxV] = state.domain;

    ctx.clearRect(0, 0, width, height);
    // 网格与坐标
    ctx.strokeStyle = '#dfe8e5';
    ctx.fillStyle = '#49625d';
    ctx.font = '11px system-ui, sans-serif';
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const v = minV + ((maxV - minV) * g) / 4;
      const y = pad.top + plotH - (g / 4) * plotH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillText(v.toFixed(0), pad.left - 6, y);
    }

    const yFor = v => pad.top + plotH - ((v - minV) / (maxV - minV)) * plotH;
    const zeroY = yFor(0);
    // 零线强调：有效零就落在这里
    ctx.strokeStyle = ZERO_COLOR;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pad.left, zeroY);
    ctx.lineTo(pad.left + plotW, zeroY);
    ctx.stroke();

    const { start, end } = state.view;
    const i0 = Math.max(0, Math.floor(start));
    const i1 = Math.min(COUNT - 1, Math.ceil(end));
    const span = end - start;
    const bucketSize = Math.max(span / plotW, 0.0001);

    // 每个像素桶聚合：全体包络 + 选中测组包络 + 缺测/零值标记位
    const buckets = Math.max(1, Math.ceil(plotW));
    const lo = new Float64Array(buckets).fill(Infinity);
    const hi = new Float64Array(buckets).fill(-Infinity);
    const selLo = new Float64Array(buckets).fill(Infinity);
    const selHi = new Float64Array(buckets).fill(-Infinity);
    const hasMissing = new Uint8Array(buckets);
    const missingRows = [];
    const zeroRows = [];
    const detailMarkers = span <= MARKER_THRESHOLD;

    for (let i = i0; i <= i1; i++) {
      const b = Math.min(buckets - 1, Math.floor((i - start) / bucketSize));
      if (missing[i]) {
        hasMissing[b] = 1;
        if (detailMarkers) missingRows.push(i);
        continue;
      }
      const v = value[i];
      if (v < lo[b]) lo[b] = v;
      if (v > hi[b]) hi[b] = v;
      if (v === 0 && detailMarkers) zeroRows.push(i);
      if (state.selected !== null && bandOf[i] === state.selected) {
        if (v < selLo[b]) selLo[b] = v;
        if (v > selHi[b]) selHi[b] = v;
      }
    }

    // 全体点的 min/max 包络
    ctx.strokeStyle = ENVELOPE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let b = 0; b < buckets; b++) {
      if (lo[b] === Infinity) continue;
      const x = pad.left + (b + 0.5) * (plotW / buckets);
      ctx.moveTo(x, yFor(lo[b]));
      ctx.lineTo(x, yFor(hi[b]));
    }
    ctx.stroke();

    // 选中测组的高亮折线（包络）
    if (state.selected !== null) {
      ctx.strokeStyle = palette(state.selected);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let pen = false;
      for (let b = 0; b < buckets; b++) {
        if (selLo[b] === Infinity) { pen = false; continue; }
        const x = pad.left + (b + 0.5) * (plotW / buckets);
        if (!pen) { ctx.moveTo(x, yFor(selLo[b])); pen = true; }
        else ctx.lineTo(x, yFor(selLo[b]));
        ctx.lineTo(x, yFor(selHi[b]));
      }
      ctx.stroke();
    }

    // 缺测带（图表下方独立一行）：未知值不占数值坐标
    const bandY = pad.top + plotH + 12;
    ctx.fillStyle = MISSING_FILL;
    ctx.strokeStyle = MISSING_COLOR;
    if (detailMarkers) {
      ctx.lineWidth = 1.2;
      for (const i of missingRows) {
        const x = xFor(i, plotW);
        ctx.beginPath();
        ctx.arc(x, bandY, 2.6, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      for (let b = 0; b < buckets; b++) {
        if (!hasMissing[b]) continue;
        ctx.fillRect(pad.left + b * (plotW / buckets), bandY - 2, Math.max(1, plotW / buckets), 4);
      }
    }

    // 有效零：零线上的实心点
    if (detailMarkers) {
      ctx.fillStyle = ZERO_COLOR;
      for (const i of zeroRows) {
        const x = xFor(i, plotW);
        ctx.beginPath();
        ctx.arc(x, zeroY, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 悬停十字线与探针
    if (state.hover) {
      const hx = state.hover.x;
      ctx.strokeStyle = 'rgba(24,43,42,.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      const row = probe(state.dataset, state.hover.index);
      if (row) {
        tooltip.hidden = false;
        tooltip.style.left = Math.min(hx + 10, width - 150) + 'px';
        tooltip.style.top = Math.max(pad.top + 4, state.hover.y - 8) + 'px';
        tooltip.textContent = row.missing
          ? `#${row.id} ${row.bandName} · 缺测（未知值）`
          : `#${row.id} ${row.bandName} · ${row.value === 0 ? '0.00（有效零）' : row.value.toFixed(2)}`;
      }
    } else {
      tooltip.hidden = true;
    }

    // X 轴范围标注
    ctx.fillStyle = '#49625d';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`记录 ${Math.round(start)} – ${Math.round(end)}（共 ${COUNT}）`, pad.left, pad.top + plotH + 24);
  }

  function indexAt(clientX) {
    const rect = canvas.getBoundingClientRect();
    const plotW = rect.width - pad.left - pad.right;
    const ratio = (clientX - rect.left - pad.left) / plotW;
    const index = Math.round(state.view.start + ratio * (state.view.end - state.view.start));
    return Math.max(0, Math.min(COUNT - 1, index));
  }

  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const focus = (event.clientX - rect.left - pad.left) / (rect.width - pad.left - pad.right);
    const factor = event.deltaY > 0 ? 1.25 : 0.8;
    const { start, end } = state.view;
    const pivot = start + focus * (end - start);
    state.view.start = pivot - (pivot - start) * factor;
    state.view.end = pivot + (end - pivot) * factor;
    clampView();
    scheduleDraw();
  }, { passive: false });

  canvas.addEventListener('pointerdown', event => {
    state.dragging = { x: event.clientX, start: state.view.start, end: state.view.end, moved: 0 };
    try { canvas.setPointerCapture(event.pointerId); } catch { /* 合成事件无活动指针时忽略 */ }
  });

  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect();
    if (state.dragging) {
      const dx = event.clientX - state.dragging.x;
      state.dragging.moved += Math.abs(dx);
      const plotW = rect.width - pad.left - pad.right;
      const shift = -(dx / plotW) * (state.dragging.end - state.dragging.start);
      state.view.start = state.dragging.start + shift;
      state.view.end = state.dragging.end + shift;
      clampView();
    }
    const index = indexAt(event.clientX);
    state.hover = { x: event.clientX - rect.left, y: event.clientY - rect.top, index };
    scheduleDraw();
  });

  canvas.addEventListener('pointerup', event => {
    const wasDrag = state.dragging && state.dragging.moved > 4;
    state.dragging = null;
    if (!wasDrag && state.dataset) {
      // 单击：高亮该点所属测组；再次单击同一测组则取消高亮
      const row = probe(state.dataset, indexAt(event.clientX));
      if (row) {
        state.selected = state.selected === row.band ? null : row.band;
        onSelect && onSelect(state.selected);
      }
    }
    scheduleDraw();
  });

  canvas.addEventListener('pointerleave', () => {
    state.hover = null;
    state.dragging = null;
    scheduleDraw();
  });

  function zoom(factor) {
    const { start, end } = state.view;
    const pivot = (start + end) / 2;
    state.view.start = pivot - (pivot - start) * factor;
    state.view.end = pivot + (end - pivot) * factor;
    clampView();
    scheduleDraw();
  }

  window.addEventListener('resize', scheduleDraw);

  return {
    setDataset(dataset) {
      state.dataset = dataset;
      let minV = Infinity;
      let maxV = -Infinity;
      for (let i = 0; i < COUNT; i++) {
        if (dataset.missing[i]) continue;
        const v = dataset.value[i];
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      state.domain = [minV, maxV];
      scheduleDraw();
    },
    setSelected(band) { state.selected = band; scheduleDraw(); },
    getSelected: () => state.selected,
    zoomIn: () => zoom(0.8),
    zoomOut: () => zoom(1.25),
    reset() { state.view = { start: 0, end: COUNT }; scheduleDraw(); },
    redraw: scheduleDraw,
  };
}
