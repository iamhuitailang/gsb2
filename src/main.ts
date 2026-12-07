import './styles.css';

import {
  compareSnapshots,
  runScenario,
  takeSnapshot,
  temperatureProfile,
  totalOriginalLength,
} from './demo/engine.js';
import { presets, type Preset } from './demo/presets.js';
import type { ClampDef, Snapshot, ThermalEvent } from './demo/types.js';
import { renderBarChart } from './ui/barChart.js';
import { clear, dom, fmt } from './ui/dom.js';
import { renderStrainChart, renderTemperatureChart } from './ui/profileCharts.js';
import { renderCompare, renderConflictPanel, renderPieceTable } from './ui/tables.js';

interface AppState {
  preset: Preset;
  events: ThermalEvent[];
  clamps: ClampDef[];
  snapshotA: Snapshot | null;
  snapshotB: Snapshot | null;
}

const $ = (id: string): HTMLElement => document.getElementById(id)!;

function clonePreset(preset: Preset): { events: ThermalEvent[]; clamps: ClampDef[] } {
  return {
    events: preset.events.map((e) => ({ ...e, range: [...e.range] as [number, number] })),
    clamps: preset.clamps.map((c) => ({ ...c })),
  };
}

const first = clonePreset(presets[0]);
const state: AppState = {
  preset: presets[0],
  events: first.events,
  clamps: first.clamps,
  snapshotA: null,
  snapshotB: null,
};

function render(): void {
  const { preset, events, clamps } = state;
  const segments = preset.segments;
  const totalOriginal = totalOriginalLength(segments);
  const { pieces, layout } = runScenario(segments, events, clamps);
  const spliceCuts = segments.slice(1).map((_, i) =>
    segments.slice(0, i + 1).reduce((s, seg) => s + seg.length, 0),
  );

  // 场景说明
  $('scenario-desc').textContent = preset.description;

  // 统计瓦片
  const tiles = $('stat-tiles');
  clear(tiles);
  const activeEvents = events.filter((e) => e.enabled).length;
  const activeClamps = clamps.filter((c) => c.enabled).length;
  tiles.append(
    statTile('原始总长', fmt(totalOriginal), `${segments.length} 个批次拼接`),
    statTile('当前实际总长', fmt(layout.totalLength), `Δ = ${fmt(layout.totalLength - totalOriginal)}`),
    statTile('生效事件', String(activeEvents), `共 ${events.length} 个，按列表顺序`),
    statTile('启用夹点', String(activeClamps), activeClamps === 2 ? layout.conflicts.length ? '存在约束冲突' : '双夹点已固定' : activeClamps === 1 ? '单点固定，两侧朝外伸缩' : '无固定点'),
  );

  renderBarChart($('bar-chart'), layout, segments, clamps, totalOriginal, {
    onClampDrag: (clampId, u) => {
      const clamp = state.clamps.find((c) => c.id === clampId);
      if (!clamp) return;
      clamp.u = Math.round(u * 10) / 10;
      renderClampControls();
      render();
    },
  });
  renderConflictPanel($('conflict-panel'), layout, pieces);
  renderTemperatureChart($('temp-chart'), temperatureProfile(segments, events), totalOriginal, spliceCuts);
  renderStrainChart($('strain-chart'), pieces, totalOriginal, spliceCuts);
  renderPieceTable($('piece-table'), pieces);

  const rows =
    state.snapshotA && state.snapshotB
      ? compareSnapshots(state.snapshotA, state.snapshotB)
      : null;
  renderCompare($('compare-card'), $('compare-view'), $('compare-summary'), state.snapshotA, state.snapshotB, rows);
}

function statTile(label: string, value: string, sub: string): HTMLElement {
  const tile = dom('div', 'stat-tile');
  tile.append(dom('div', 'stat-label', label), dom('div', 'stat-value', value), dom('div', 'stat-sub', sub));
  return tile;
}

function renderEventList(): void {
  const list = $('event-list');
  clear(list);
  state.events.forEach((ev, index) => {
    const li = dom('li', `event-row${ev.enabled ? '' : ' off'}`);
    li.draggable = true;
    li.dataset.id = ev.id;

    const badge = dom('span', 'order-badge', ev.enabled ? String(index + 1) : '–');
    const meta = dom('div', 'event-meta');
    meta.append(dom('div', 'event-label', ev.label));
    const sub =
      ev.kind === 'strain'
        ? `覆盖 u=${fmt(ev.range[0], 0)}…${fmt(ev.range[1], 0)} ｜ 相对伸缩 ${fmt((ev.strain ?? 0) * 100, 1)}% ｜ ΔT ${ev.deltaT}°C`
        : `覆盖 u=${fmt(ev.range[0], 0)}…${fmt(ev.range[1], 0)} ｜ 绝对伸缩 ${fmt(ev.delta ?? 0)}（按当时长度摊派）｜ ΔT ${ev.deltaT}°C`;
    meta.append(dom('div', 'event-sub', sub));

    const toggle = dom('button', 'icon-btn', ev.enabled ? '✓' : '↺');
    toggle.title = ev.enabled ? '撤回此事件（重算，身份仍可追踪）' : '重新启用';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.addEventListener('click', () => {
      ev.enabled = !ev.enabled;
      renderEventList();
      render();
    });

    const up = dom('button', 'icon-btn', '↑');
    up.title = '上移（提前生效）';
    up.disabled = index === 0;
    up.addEventListener('click', () => moveEvent(index, index - 1));
    const down = dom('button', 'icon-btn', '↓');
    down.title = '下移（延后生效）';
    down.disabled = index === state.events.length - 1;
    down.addEventListener('click', () => moveEvent(index, index + 1));

    li.append(badge, meta, toggle, up, down);
    li.style.gridTemplateColumns = 'auto 1fr auto auto auto';

    // HTML5 拖拽排序
    li.addEventListener('dragstart', (e) => {
      li.classList.add('dragging');
      e.dataTransfer!.setData('text/plain', ev.id);
      e.dataTransfer!.effectAllowed = 'move';
    });
    li.addEventListener('dragend', () => li.classList.remove('dragging'));
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      li.classList.add('drag-over');
    });
    li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drag-over');
      const draggedId = e.dataTransfer!.getData('text/plain');
      const from = state.events.findIndex((x) => x.id === draggedId);
      if (from >= 0 && from !== index) moveEvent(from, index);
    });

    list.append(li);
  });
}

function moveEvent(from: number, to: number): void {
  const [ev] = state.events.splice(from, 1);
  state.events.splice(to, 0, ev);
  renderEventList();
  render();
}

function renderClampControls(): void {
  const wrap = $('clamp-controls');
  clear(wrap);
  const totalOriginal = totalOriginalLength(state.preset.segments);
  state.clamps.forEach((c) => {
    const row = dom('div', 'clamp-row');
    row.append(dom('span', 'clamp-key'));

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = c.enabled;
    check.id = `clamp-check-${c.id}`;
    check.addEventListener('change', () => {
      c.enabled = check.checked;
      renderClampControls();
      render();
    });

    const label = dom('label', undefined, c.label);
    label.setAttribute('for', check.id);

    const uInput = document.createElement('input');
    uInput.type = 'number';
    uInput.step = '0.5';
    uInput.min = '0';
    uInput.max = String(totalOriginal);
    uInput.value = String(c.u);
    uInput.disabled = !c.enabled;
    uInput.addEventListener('change', () => {
      const v = Number(uInput.value);
      if (Number.isFinite(v)) {
        c.u = Math.max(0, Math.min(totalOriginal, v));
        renderClampControls();
        render();
      }
    });

    const uLabel = dom('span', 'muted', '钉住 u =');
    row.append(check, label, uLabel, uInput);
    wrap.append(row);
  });

  // 双夹点顺序校验
  const active = state.clamps.filter((c) => c.enabled).sort((a, b) => a.u - b.u);
  if (active.length === 2 && active[0].u >= active[1].u) {
    const warn = dom('p', 'hint', '夹点 1 的材料坐标必须小于夹点 2，请调整位置。');
    warn.style.color = 'var(--critical)';
    wrap.append(warn);
  }
}

function initControls(): void {
  const select = $('preset-select') as HTMLSelectElement;
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    select.append(opt);
  }
  select.addEventListener('change', () => {
    const preset = presets.find((p) => p.id === select.value)!;
    state.preset = preset;
    const cloned = clonePreset(preset);
    state.events = cloned.events;
    state.clamps = cloned.clamps;
    renderEventList();
    renderClampControls();
    render();
  });

  $('btn-reset').addEventListener('click', () => {
    const cloned = clonePreset(state.preset);
    state.events = cloned.events;
    state.clamps = cloned.clamps;
    renderEventList();
    renderClampControls();
    render();
  });

  $('btn-capture-a').addEventListener('click', () => {
    state.snapshotA = takeSnapshot('A', state.preset.segments, state.events, state.clamps);
    render();
  });
  $('btn-capture-b').addEventListener('click', () => {
    state.snapshotB = takeSnapshot('B', state.preset.segments, state.events, state.clamps);
    render();
  });
  $('btn-clear-snap').addEventListener('click', () => {
    state.snapshotA = null;
    state.snapshotB = null;
    render();
  });

  // 主题切换（默认跟随系统）
  const toggle = $('theme-toggle') as HTMLInputElement;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const applyTheme = (dark: boolean): void => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  };
  applyTheme(mq.matches);
  toggle.checked = mq.matches;
  toggle.addEventListener('change', () => applyTheme(toggle.checked));
  mq.addEventListener('change', (e) => {
    toggle.checked = e.matches;
    applyTheme(e.matches);
  });
}

initControls();
renderEventList();
renderClampControls();
render();
