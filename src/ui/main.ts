import { fullCollisionTable, recheckPairs, straightPath, type CollisionOptions } from '../geometry/collision.ts';
import { DEFAULT_PROBE_WIDTH_THIN, DEFAULT_PROBE_WIDTH_WIDE } from '../geometry/constants.ts';
import { rotatedSymbol } from '../geometry/rotate.ts';
import { sweep } from '../geometry/sweep.ts';
import { duplicateSymbol, makeUserSymbol } from '../symbols.ts';
import { exportJSON, importJSON, loadState, saveState } from '../state.ts';
import type { CollisionPair, DragPath, MarkKind, SweepResult, Symbol, Vec2 } from '../types.ts';
import {
  downloadDataURL,
  downloadText,
  profileToSVG,
  svgToPNG,
  symbolToSVG,
} from './export-svg.ts';
import { BoardRenderer } from './render.ts';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;',
  );
}

let state = loadState();
let tool: MarkKind = 'bump';
let hoverCell: { row: number; col: number } | null = null;
let collisionCache: CollisionPair[] = [];
let replayTimer: number | null = null;
let drawing = false;
let dragBuf: DragPath = [];

const canvas = $<HTMLCanvasElement>('board');
const renderer = new BoardRenderer(canvas);

// ---------- 基础查询 ----------
function activeSymbol(): Symbol {
  return state.symbols.find((s) => s.id === state.activeSymbolId) ?? state.symbols[0];
}

function collisionOpts(): CollisionOptions {
  return { probe: state.probe, testDirsDeg: state.testDirsDeg, linesPerDir: 3 };
}

function currentSweep(): SweepResult | null {
  if (!state.lastPath || state.lastPath.length < 2) return null;
  return sweep(activeSymbol(), state.lastPath, state.probe);
}

// ---------- 持久化 ----------
function persist(): void {
  saveState(state);
}

// ---------- 画布交互 ----------
function boardPoint(ev: MouseEvent): Vec2 {
  const rect = canvas.getBoundingClientRect();
  const sx = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const sy = ((ev.clientY - rect.top) / rect.height) * canvas.height;
  return renderer.screenToBoard(sx, sy);
}

function cellAt(p: Vec2): { row: number; col: number } | null {
  const sym = activeSymbol();
  const col = Math.floor(p.x / 10);
  const row = Math.floor(p.y / 10);
  if (row < 0 || row >= sym.size || col < 0 || col >= sym.size) return null;
  return { row, col };
}

/** 编辑/旋转后刷新碰撞表:缓存中已有该图样的对则增量复核,否则回退全量分析 */
function refreshCollisionsFor(id: string): void {
  const known = new Set(collisionCache.flatMap((p) => [p.aId, p.bId]));
  collisionCache = known.has(id)
    ? recheckPairs(state.symbols, collisionCache, id, collisionOpts())
    : fullCollisionTable(state.symbols, collisionOpts());
}

function paintCell(row: number, col: number): void {
  const sym = activeSymbol();
  const idx = row * sym.size + col;
  if (sym.cells[idx] === tool) return;
  let targetId = sym.id;
  if (sym.builtin) {
    const copy = duplicateSymbol(sym);
    state.symbols = state.symbols.map((s) => (s.id === sym.id ? copy : s));
    state.activeSymbolId = copy.id;
    targetId = copy.id;
  }
  activeSymbol().cells[idx] = tool;
  // 增量复核:只重算涉及该图样的对(新副本不在缓存中时回退全量)
  refreshCollisionsFor(targetId);
  persist();
  renderAll();
}

canvas.addEventListener('mousedown', (ev) => {
  // 按住 Shift 拖出触线;普通拖拽用于编辑格子
  if (ev.shiftKey) {
    ev.preventDefault();
    dragBuf = [boardPoint(ev)];
    return;
  }
  drawing = true;
  const cell = cellAt(boardPoint(ev));
  if (cell) paintCell(cell.row, cell.col);
});
canvas.addEventListener('mousemove', (ev) => {
  const cell = cellAt(boardPoint(ev));
  hoverCell = cell;
  if (drawing && cell) paintCell(cell.row, cell.col);
  drawBoard();
});
window.addEventListener('mouseup', () => (drawing = false));
canvas.addEventListener('mouseleave', () => {
  hoverCell = null;
  drawBoard();
});

canvas.addEventListener('mousemove', (ev) => {
  if (!ev.shiftKey || dragBuf.length === 0) return;
  dragBuf.push(boardPoint(ev));
  state.lastPath = dragBuf.slice();
  drawBoard();
});
window.addEventListener('mouseup', () => {
  if (dragBuf.length > 1) {
    state.lastPath = dragBuf.slice();
    persist();
    renderTouchList();
    renderProfileChart();
  }
  dragBuf = [];
});

// ---------- 绘制 ----------
function drawBoard(replayProgress: number | null = null): void {
  renderer.render(activeSymbol(), {
    probe: state.probe,
    path: state.lastPath,
    sweepResult: currentSweep(),
    replayProgress,
    hoverCell,
    selectedTool: tool,
  });
}

function renderTouchList(): void {
  const ol = $<HTMLOListElement>('touch-list');
  const r = currentSweep();
  if (!r) {
    ol.innerHTML = '<li class="hint">按住 Shift 在画板上拖出一条触线(支持任意方向、折线)</li>';
    return;
  }
  ol.innerHTML = r.touched
    .map(
      (t, i) =>
        `<li class="${t.level}"><b>${i + 1}.</b> 第${t.row + 1}行第${t.col + 1}列 · ${kindLabel(t.kind)} · ` +
        `<em>${t.level === 'cross' ? '跨过' : '擦边'}</em> · t=${t.t0.toFixed(2)}s→${t.t1.toFixed(2)}s</li>`,
    )
    .join('');
}

function kindLabel(k: MarkKind): string {
  return k === 'bump' ? '凸点' : k === 'groove' ? '沟槽' : '空格';
}

// ---------- 剖面图(同尺比较细/宽两种触针)----------
function renderProfileChart(): void {
  const host = $<HTMLDivElement>('profile-chart');
  if (!state.lastPath || state.lastPath.length < 2) {
    host.innerHTML = '<p class="hint">先在画板上拖出触线</p>';
    return;
  }
  const sym = activeSymbol();
  const thin = sweep(sym, state.lastPath, { ...state.probe, width: DEFAULT_PROBE_WIDTH_THIN });
  const wide = sweep(sym, state.lastPath, { ...state.probe, width: DEFAULT_PROBE_WIDTH_WIDE });
  const current = currentSweep()!;
  const svg = profileToSVG([
    { label: `细触针 w=${DEFAULT_PROBE_WIDTH_THIN}`, result: thin, color: '#0e9f8a' },
    { label: `宽触针 w=${DEFAULT_PROBE_WIDTH_WIDE}`, result: wide, color: '#c25e9b' },
    ...(state.probe.width !== DEFAULT_PROBE_WIDTH_THIN && state.probe.width !== DEFAULT_PROBE_WIDTH_WIDE
      ? [{ label: `当前 w=${state.probe.width}`, result: current, color: '#3a6ea5' }]
      : []),
  ]);
  host.innerHTML = svg;
}

// ---------- 碰撞表 ----------
function analyzeAll(): void {
  collisionCache = fullCollisionTable(state.symbols, collisionOpts());
  renderCollisionTable();
}

function renderCollisionTable(): void {
  const host = $<HTMLDivElement>('collision-table');
  if (collisionCache.length === 0) {
    host.innerHTML = '<p class="hint">点击「重新分析」</p>';
    return;
  }
  const name = (id: string) => state.symbols.find((s) => s.id === id)?.name ?? id;
  host.innerHTML =
    '<table><thead><tr><th>图样 A</th><th>图样 B</th><th>结论</th><th>A 的碰撞转角</th><th>分开它们的方向</th><th>最大高度差</th></tr></thead><tbody>' +
    collisionCache
      .map((p) => {
        const cls = p.collide ? 'collide' : 'separate';
        const conclusion = p.collide ? '⚠ 触感碰撞' : '可分开';
        const sep = p.collide ? '—' : `${p.separatingDirDeg}°`;
        return `<tr class="${cls}"><td>${esc(name(p.aId))}</td><td>${esc(name(p.bId))}</td><td>${conclusion}</td>` +
          `<td>${p.aRotationDeg}°</td><td>${sep}</td><td>${p.maxDiff.toFixed(2)}</td></tr>`;
      })
      .join('') +
    '</tbody></table>';
}

// ---------- 控件绑定 ----------
function bindRange(id: string, valId: string, get: () => number, set: (v: number) => void, fmt = (v: number) => String(v)): void {
  const inp = $<HTMLInputElement>(id);
  const val = $<HTMLSpanElement>(valId);
  inp.value = String(get());
  val.textContent = fmt(get());
  inp.addEventListener('input', () => {
    set(Number(inp.value));
    val.textContent = fmt(Number(inp.value));
    persist();
    drawBoard();
    renderProfileChart();
  });
}

function bindProbeControls(): void {
  bindRange('inp-width', 'val-width', () => state.probe.width, (v) => (state.probe.width = v));
  bindRange('inp-speed', 'val-speed', () => state.probe.speed, (v) => (state.probe.speed = v));
  bindRange('inp-view', 'val-view', () => state.probe.viewAngleDeg, (v) => (state.probe.viewAngleDeg = v));
  bindRange('inp-step', 'val-step', () => state.probe.step, (v) => (state.probe.step = v), (v) => v.toFixed(2));
  bindRange('inp-tol', 'val-tol', () => state.probe.collisionTol, (v) => (state.probe.collisionTol = v), (v) => v.toFixed(2));

  $<HTMLButtonElement>('btn-thin').addEventListener('click', () => {
    state.probe.width = DEFAULT_PROBE_WIDTH_THIN;
    bindProbeRefresh();
  });
  $<HTMLButtonElement>('btn-wide').addEventListener('click', () => {
    state.probe.width = DEFAULT_PROBE_WIDTH_WIDE;
    bindProbeRefresh();
  });
}

function bindProbeRefresh(): void {
  const inp = $<HTMLInputElement>('inp-width');
  inp.value = String(state.probe.width);
  $<HTMLSpanElement>('val-width').textContent = String(state.probe.width);
  persist();
  drawBoard();
  renderProfileChart();
}

function bindTools(): void {
  document.querySelectorAll<HTMLButtonElement>('button.tool').forEach((btn) => {
    btn.addEventListener('click', () => {
      tool = btn.dataset.tool as MarkKind;
      document.querySelectorAll('button.tool').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
}

function bindSymbolControls(): void {
  const select = $<HTMLSelectElement>('symbol-select');
  select.addEventListener('change', () => {
    state.activeSymbolId = select.value;
    persist();
    renderAll();
  });

  $<HTMLButtonElement>('btn-duplicate').addEventListener('click', () => {
    const copy = duplicateSymbol(activeSymbol());
    state.symbols.push(copy);
    state.activeSymbolId = copy.id;
    persist();
    renderAll();
  });

  $<HTMLButtonElement>('btn-new').addEventListener('click', () => {
    const size = Number(prompt('新图样边长(格数,2–6):', '3'));
    if (!Number.isFinite(size) || size < 2 || size > 6) return;
    const sym = makeUserSymbol(size);
    state.symbols.push(sym);
    state.activeSymbolId = sym.id;
    persist();
    renderAll();
  });

  $<HTMLButtonElement>('btn-delete').addEventListener('click', () => {
    const sym = activeSymbol();
    if (sym.builtin) return alert('内置图样不可删除,可先复制再改副本');
    state.symbols = state.symbols.filter((s) => s.id !== sym.id);
    state.activeSymbolId = state.symbols[0].id;
    collisionCache = [];
    persist();
    renderAll();
  });

  const nameInput = $<HTMLInputElement>('symbol-name');
  nameInput.addEventListener('change', () => {
    const sym = activeSymbol();
    if (sym.builtin) return;
    sym.name = nameInput.value.trim() || sym.name;
    persist();
    renderSymbolSelect();
  });

  document.querySelectorAll<HTMLButtonElement>('button[data-rot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const deg = Number(btn.dataset.rot) as 90 | 180 | 270;
      let sym = activeSymbol();
      if (sym.builtin) {
        const copy = duplicateSymbol(sym);
        state.symbols.push(copy);
        state.activeSymbolId = copy.id;
        sym = copy;
      }
      const rotated = rotatedSymbol(sym, deg);
      sym.cells = rotated.cells;
      refreshCollisionsFor(sym.id);
      persist();
      renderAll();
    });
  });

  $<HTMLButtonElement>('btn-rotate-reset').addEventListener('click', () => {
    const sym = activeSymbol();
    if (sym.builtin) return;
    // 用户图样没有保存「原始朝向」,复位按钮对内置副本提示重新复制
    alert('用户图样已就地旋转;如需原始朝向,请重新从内置图样复制一份');
  });
}

function renderSymbolSelect(): void {
  const select = $<HTMLSelectElement>('symbol-select');
  select.innerHTML = state.symbols
    .map((s) => `<option value="${esc(s.id)}" ${s.id === state.activeSymbolId ? 'selected' : ''}>${esc(s.name)} (${s.size}×${s.size})${s.builtin ? ' · 内置' : ''}</option>`)
    .join('');
  const sym = activeSymbol();
  const nameInput = $<HTMLInputElement>('symbol-name');
  nameInput.value = sym.name;
  nameInput.disabled = sym.builtin;
  $<HTMLButtonElement>('btn-delete').disabled = sym.builtin;
}

// ---------- 回放 ----------
function bindReplay(): void {
  $<HTMLButtonElement>('btn-clear-path').addEventListener('click', () => {
    state.lastPath = null;
    stopReplay();
    persist();
    renderAll();
  });

  $<HTMLButtonElement>('btn-replay').addEventListener('click', () => {
    if (!state.lastPath || state.lastPath.length < 2) return alert('还没有触线可回放');
    stopReplay();
    const total = Math.max(0.4, (currentSweep()?.duration ?? 1));
    const t0 = performance.now();
    const info = $<HTMLSpanElement>('replay-info');
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / 1000 / total);
      drawBoard(p);
      info.textContent = `回放中 ${(p * 100).toFixed(0)}%`;
      if (p < 1) replayTimer = requestAnimationFrame(tick);
      else {
        replayTimer = null;
        info.textContent = '回放完成';
        drawBoard();
      }
    };
    replayTimer = requestAnimationFrame(tick);
  });
}

function stopReplay(): void {
  if (replayTimer !== null) cancelAnimationFrame(replayTimer);
  replayTimer = null;
  $<HTMLSpanElement>('replay-info').textContent = '';
}

// ---------- 分析按钮 / 方向 ----------
function bindAnalysis(): void {
  const dirs = $<HTMLInputElement>('inp-dirs');
  dirs.value = state.testDirsDeg.join(', ');
  $<HTMLButtonElement>('btn-analyze').addEventListener('click', () => {
    const parsed = dirs.value
      .split(/[,，]/)
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isFinite(x));
    if (parsed.length === 0) return alert('至少填一个方向');
    state.testDirsDeg = parsed;
    persist();
    analyzeAll();
  });
}

// ---------- 导出 ----------
function bindExport(): void {
  const row = $<HTMLDivElement>('export-row');
  const pair = state.symbols.filter((s) => ['builtin-corner-full', 'builtin-corner-missing'].includes(s.id));
  // 0° 法线朝下用负偏移落到第 0 行;90° 法线朝左用正偏移落到第 0 列(缺角所在行列)
  const dirs = [
    { deg: 0, label: '方向A·横向0°', offset: -16 },
    { deg: 90, label: '方向B·纵向90°', offset: 16 },
  ];

  for (const sym of pair) {
    const group = document.createElement('div');
    group.className = 'export-group';
    const preview = symbolToSVG(sym, { withDirs: dirs.map((d) => straightPath(sym.size, d.deg, d.offset)) });
    group.innerHTML = `<h4>${sym.name}</h4>${preview}`;
    const btns = document.createElement('div');
    btns.className = 'row';
    const slug = sym.id.replace('builtin-', '');

    const svgBtn = document.createElement('button');
    svgBtn.textContent = '导出 SVG 小格图';
    svgBtn.addEventListener('click', () =>
      downloadText(`${slug}.svg`, symbolToSVG(sym, { withDirs: dirs.map((d) => straightPath(sym.size, d.deg, d.offset)) }), 'image/svg+xml'),
    );

    const pngBtn = document.createElement('button');
    pngBtn.textContent = '导出 PNG(3×)';
    pngBtn.addEventListener('click', async () => {
      const url = await svgToPNG(symbolToSVG(sym, { withDirs: dirs.map((d) => straightPath(sym.size, d.deg, d.offset)) }));
      downloadDataURL(`${slug}.png`, url);
    });

    for (const d of dirs) {
      const b = document.createElement('button');
      b.textContent = `${d.label} SVG`;
      b.addEventListener('click', () =>
        downloadText(`${slug}-dir${d.deg}.svg`, symbolToSVG(sym, { withDirs: [straightPath(sym.size, d.deg, d.offset)] }), 'image/svg+xml'),
      );
      btns.appendChild(b);
    }
    btns.prepend(svgBtn, pngBtn);
    group.appendChild(btns);
    row.appendChild(group);
  }

  $<HTMLButtonElement>('btn-export-json').addEventListener('click', () =>
    downloadText('tactile-lab-project.json', exportJSON(state), 'application/json'),
  );
  $<HTMLButtonElement>('btn-import-json').addEventListener('click', () => $<HTMLInputElement>('import-file').click());
  $<HTMLInputElement>('import-file').addEventListener('change', async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      state = importJSON(await file.text());
      collisionCache = [];
      persist();
      renderAll();
      alert('导入成功');
    } catch (e) {
      alert((e as Error).message);
    }
  });
}

// ---------- 总渲染 ----------
function renderAll(): void {
  renderSymbolSelect();
  drawBoard();
  renderTouchList();
  renderProfileChart();
  renderCollisionTable();
}

bindProbeControls();
bindTools();
bindSymbolControls();
bindReplay();
bindAnalysis();
bindExport();
analyzeAll();
renderAll();
