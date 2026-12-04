import {
  Viseme, sampleVisemes, cutRange, compressBetween, previewClicks,
  boundaries, totalDuration, MIN_DURATION,
} from './model.ts';
import { playEvents, elapsed, ScheduledPlayback } from './audio.ts';

const PX_PER_SEC = 140;

// ---------- 状态 ----------
let visemes: Viseme[] = sampleVisemes();
const history: Viseme[][] = [];
let selection: { start: number; end: number } | null = null;
let warnings: string[] = [];
let clampedIds = new Set<string>();
let playback: ScheduledPlayback | null = null;
let playRange: { start: number; end: number } | null = null;
let rafId = 0;

// ---------- DOM ----------
const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel)!;
const rulerEl = $('#ruler');
const trackEl = $('#track');
const selectionEl = $('#selection');
const playheadEl = $('#playhead');
const warningsEl = $('#warnings');
const selInfoEl = $('#selInfo');
const lockAEl = $<HTMLSelectElement>('#lockA');
const lockBEl = $<HTMLSelectElement>('#lockB');
const targetEl = $<HTMLInputElement>('#targetSec');

function snapshot(): void {
  history.push(visemes.map(v => ({ ...v })));
}

// ---------- 渲染 ----------
function render(): void {
  const total = totalDuration(visemes) + 1;
  const width = total * PX_PER_SEC;
  rulerEl.style.width = trackEl.style.width = `${width}px`;

  // 刻度尺：半秒小刻度、整秒大刻度
  rulerEl.innerHTML = '';
  for (let t = 0; t <= total + 1e-9; t += 0.5) {
    const tick = document.createElement('div');
    const whole = Math.abs(t - Math.round(t)) < 1e-9;
    tick.className = whole ? 'tick whole' : 'tick half';
    tick.style.left = `${t * PX_PER_SEC}px`;
    if (whole) tick.textContent = `${Math.round(t)}s`;
    rulerEl.appendChild(tick);
  }

  // 口型块
  trackEl.querySelectorAll('.viseme,.warn-tick').forEach(el => el.remove());
  for (const v of visemes) {
    const el = document.createElement('div');
    el.className = 'viseme';
    if (v.locked) el.classList.add('locked');
    if (v.keptOriginal) el.classList.add('kept');
    if (clampedIds.has(v.id) || v.clamped) el.classList.add('clamped');
    el.style.left = `${v.start * PX_PER_SEC}px`;
    el.style.width = `${(v.end - v.start) * PX_PER_SEC}px`;
    el.style.background = v.color;
    el.title = `${v.syllable}: ${v.start.toFixed(2)}s – ${v.end.toFixed(2)}s` +
      (v.locked ? '（锁定）' : '') + (v.keptOriginal ? '（保留原定时刻）' : '');
    const label = document.createElement('span');
    label.className = 'syl';
    label.textContent = v.syllable;
    const times = document.createElement('span');
    times.className = 'times';
    times.textContent = `${v.start.toFixed(2)}–${v.end.toFixed(2)}`;
    el.append(label, times);
    if (v.locked) el.append(badge('🔒'));
    if (v.keptOriginal) el.append(badge('⚑'));
    if (clampedIds.has(v.id) || v.clamped) el.append(badge('下限'));
    trackEl.appendChild(el);
  }

  // 相邻交接刻度（去重后只画一次的验证在 model.boundaries 的测试中）
  void boundaries(visemes);

  // 挤压警告：文字列表 + 时间轴上的红色标记
  warningsEl.innerHTML = warnings.map(w => `<li>⚠ ${w}</li>`).join('');
  for (const v of visemes) {
    if (!v.keptOriginal) continue;
    const mark = document.createElement('div');
    mark.className = 'warn-tick';
    mark.style.left = `${v.start * PX_PER_SEC}px`;
    mark.title = '保留原定时刻，可能与邻居相挤';
    trackEl.appendChild(mark);
  }

  // 锁定点下拉
  const locked = visemes.filter(v => v.locked);
  for (const [sel, other] of [[lockAEl, lockBEl], [lockBEl, lockAEl]] as const) {
    const cur = sel.value;
    sel.innerHTML = locked.map(v =>
      `<option value="${v.id}">${v.syllable} @ ${v.start.toFixed(2)}s</option>`).join('');
    if (locked.some(v => v.id === cur)) sel.value = cur;
    else if (other.value && locked.some(v => v.id === other.value)) sel.value = other.value;
  }

  renderSelection();
}

function badge(text: string): HTMLSpanElement {
  const b = document.createElement('span');
  b.className = 'badge';
  b.textContent = text;
  return b;
}

function renderSelection(): void {
  if (!selection) {
    selectionEl.style.display = 'none';
    selInfoEl.textContent = '未选择范围（在时间轴上拖动选择）';
    return;
  }
  selectionEl.style.display = 'block';
  selectionEl.style.left = `${selection.start * PX_PER_SEC}px`;
  selectionEl.style.width = `${(selection.end - selection.start) * PX_PER_SEC}px`;
  selInfoEl.textContent =
    `选区 ${selection.start.toFixed(2)}s – ${selection.end.toFixed(2)}s（${(selection.end - selection.start).toFixed(2)}s）`;
}

// ---------- 试听 ----------
function stopPlayback(): void {
  playback?.stop();
  playback = null;
  playRange = null;
  cancelAnimationFrame(rafId);
  playheadEl.style.display = 'none';
  trackEl.querySelectorAll('.viseme.active').forEach(el => el.classList.remove('active'));
}

function preview(start: number, end: number): void {
  stopPlayback();
  // 每次都按当前（可能已编辑过的）时间重新取样
  const clicks = previewClicks(visemes, start, end)
    .map(e => ({ time: e.time, kind: 'viseme' as const }));
  // 选区内的半秒/整秒刻度音
  const ticks: Array<{ time: number; kind: 'whole' | 'half' }> = [];
  for (let t = Math.ceil(start * 2) / 2; t < end; t += 0.5) {
    ticks.push({
      time: t - start,
      kind: Math.abs(t - Math.round(t)) < 1e-9 ? 'whole' : 'half',
    });
  }
  playback = playEvents([...clicks, ...ticks]);
  playRange = { start, end };
  playheadEl.style.display = 'block';
  animatePlayhead();
}

function animatePlayhead(): void {
  if (!playback || !playRange) return;
  const t = elapsed(playback);
  const abs = playRange.start + t;
  playheadEl.style.left = `${abs * PX_PER_SEC}px`;
  // 高亮当前口型
  trackEl.querySelectorAll('.viseme').forEach(el => el.classList.remove('active'));
  const idx = visemes.findIndex(v => v.start <= abs && abs < v.end);
  if (idx >= 0) {
    (trackEl.querySelectorAll('.viseme')[idx] as HTMLElement)?.classList.add('active');
  }
  if (t <= playRange.end - playRange.start + 0.1) {
    rafId = requestAnimationFrame(animatePlayhead);
  } else {
    stopPlayback();
  }
}

// ---------- 交互 ----------
function timeAt(clientX: number): number {
  const rect = trackEl.getBoundingClientRect();
  return Math.max(0, (clientX - rect.left) / PX_PER_SEC);
}

let dragAnchor: number | null = null;
trackEl.addEventListener('mousedown', e => {
  dragAnchor = timeAt(e.clientX);
  selection = { start: dragAnchor, end: dragAnchor };
  renderSelection();
});
window.addEventListener('mousemove', e => {
  if (dragAnchor === null) return;
  const t = timeAt(e.clientX);
  selection = { start: Math.min(dragAnchor, t), end: Math.max(dragAnchor, t) };
  renderSelection();
});
window.addEventListener('mouseup', () => {
  if (dragAnchor !== null && selection && selection.end - selection.start < 0.01) {
    selection = null; // 视为单击，取消选择
  }
  dragAnchor = null;
  renderSelection();
});

$('#btnPlaySel').addEventListener('click', () => {
  if (!selection) { selInfoEl.textContent = '请先在时间轴上拖出选区'; return; }
  preview(selection.start, selection.end); // 只放选区，声音从选区起点算
});
$('#btnPlayAll').addEventListener('click', () => preview(0, totalDuration(visemes) + 0.5));
$('#btnStop').addEventListener('click', stopPlayback);

$('#btnCut').addEventListener('click', () => {
  if (!selection) { selInfoEl.textContent = '请先拖出要剪掉的空白段'; return; }
  snapshot();
  const res = cutRange(visemes, selection.start, selection.end);
  visemes = res.visemes;
  warnings = res.warnings;
  clampedIds = new Set();
  selection = null;
  render();
});

$('#btnCompress').addEventListener('click', () => {
  const target = parseFloat(targetEl.value);
  try {
    snapshot();
    const res = compressBetween(visemes, lockAEl.value, lockBEl.value, target);
    visemes = res.visemes;
    clampedIds = new Set(res.clamped.map(v => v.id));
    warnings = res.clamped.map(v =>
      `「${v.syllable}」触到最短时长下限 ${MIN_DURATION}s，相对比例超长`);
    render();
  } catch (err) {
    history.pop();
    warnings = [String(err)];
    render();
  }
});

$('#btnUndo').addEventListener('click', () => {
  const prev = history.pop();
  if (!prev) return;
  stopPlayback();
  visemes = prev; // 撤销后试听也按恢复后的时间取样
  warnings = [];
  clampedIds = new Set();
  render();
});

$('#btnReset').addEventListener('click', () => {
  stopPlayback();
  snapshot();
  visemes = sampleVisemes();
  warnings = [];
  clampedIds = new Set();
  selection = null;
  render();
});

render();
