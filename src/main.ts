import './style.css';
import { Interval, Mic, Polyline, dist, edgeStarts, pointAt, tangentAt, v } from './lib/geometry';
import {
  RouteSegment,
  TimeWindow,
  classifyRoute,
  diagnose,
  effectiveCoverage,
  gapsOf,
  geometricCoverage,
  timeAt,
} from './lib/coverage';
import { Scenario, arcVertexScenario, cloneScenario, defaultScenario, totalTime } from './scenarios';
import {
  HitTarget,
  computeTransform,
  cursorFor,
  hitTest,
  render,
  screenToWorld,
  worldToScreen,
} from './render';
import { exportRoutePng } from './export';
import { runSelfTests } from './lib/selftest';

interface Snapshot {
  mics: Mic[];
  gaps: Interval[];
}

interface GapChange {
  type: 'fixed' | 'new' | 'moved';
  oldGap?: Interval;
  newGap?: Interval;
}

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const panel = document.getElementById('panel')!;
const badge = document.getElementById('selftest-badge')!;

let scenario: Scenario = defaultScenario();
let snapshot: Snapshot | null = null;
let ghostMics: Mic[] | null = null;
let selectedS: number | null = null;
let hoverS: number | null = null;
let timeCursorS: number | null = null;
let dragging:
  | { type: 'mic-body' | 'mic-heading'; micId: string }
  | null = null;
let transform = computeTransform(canvas, scenario.room);

// ---------- 计算 ----------

function pathLengthOf(path: Polyline): number {
  const pts = path.points;
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) s += dist(pts[i], pts[i + 1]);
  return s;
}

function recompute(): { segments: RouteSegment[]; cov: Record<string, Interval[]>; gaps: Interval[] } {
  const total = pathLengthOf(scenario.path);
  const cov: Record<string, Interval[]> = {};
  for (const m of scenario.mics) {
    cov[m.id] = effectiveCoverage(scenario.path, m, scenario.windows[m.id], scenario.speed);
  }
  const segments = classifyRoute(total, cov.m1, cov.m2);
  const gaps = gapsOf([...cov.m1, ...cov.m2], total);
  return { segments, cov, gaps };
}

function geoCovAll(): Record<string, Interval[]> {
  const out: Record<string, Interval[]> = {};
  for (const m of scenario.mics) out[m.id] = geometricCoverage(scenario.path, m);
  return out;
}

// ---------- 渲染 ----------

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  transform = computeTransform(canvas, scenario.room);
}

function draw(): void {
  const { segments } = recompute();
  render({
    ctx,
    room: scenario.room,
    path: scenario.path,
    mics: scenario.mics,
    segments,
    transform,
    selectedS,
    hoverS,
    timeCursorS,
    ghostMics: ghostMics ?? undefined,
  });
}

// ---------- 画布交互 ----------

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  const hit = pick(e);
  if (hit && (hit.kind === 'mic-body' || hit.kind === 'mic-heading')) {
    dragging = { type: hit.kind, micId: hit.micId };
  }
});

canvas.addEventListener('pointermove', (e) => {
  const screen = pointer(e);
  if (dragging) {
    const m = scenario.mics.find((x) => x.id === dragging!.micId)!;
    const world = screenToWorld(screen, transform);
    if (dragging.type === 'mic-body') {
      m.pos = clampToRoom(world);
    } else {
      const d = { x: world.x - m.pos.x, y: world.y - m.pos.y };
      m.heading = (Math.atan2(d.y, d.x) * 180) / Math.PI;
    }
    selectedS = null;
    draw();
    refreshPanelSilently();
    return;
  }
  const hit = pick(e);
  canvas.style.cursor = cursorFor(hit);
  if (hit && hit.kind === 'path') hoverS = hit.s;
  else hoverS = null;
  draw();
});

canvas.addEventListener('pointerup', (e) => {
  if (dragging) {
    dragging = null;
    refreshPanel();
    return;
  }
  const hit = pick(e);
  if (hit && hit.kind === 'path') {
    selectedS = hit.s;
    draw();
    refreshPanel();
  } else if (!hit) {
    selectedS = null;
    draw();
    refreshPanel();
  }
});

canvas.addEventListener('pointerleave', () => {
  hoverS = null;
  draw();
});

function pointer(e: PointerEvent) {
  const rect = canvas.getBoundingClientRect();
  return v(e.clientX - rect.left, e.clientY - rect.top);
}

function pick(e: PointerEvent): HitTarget | null {
  return hitTest(scenario.path, scenario.mics, pointer(e), transform);
}

function clampToRoom(p: { x: number; y: number }) {
  return {
    x: Math.min(scenario.room.width, Math.max(0, p.x)),
    y: Math.min(scenario.room.height, Math.max(0, p.y)),
  };
}

// ---------- 对照方案 diff ----------

function takeSnapshot(): void {
  const { gaps } = recompute();
  snapshot = {
    mics: JSON.parse(JSON.stringify(scenario.mics)) as Mic[],
    gaps: JSON.parse(JSON.stringify(gaps)) as Interval[],
  };
  ghostMics = JSON.parse(JSON.stringify(scenario.mics)) as Mic[];
  refreshPanel();
  draw();
}

function clearSnapshot(): void {
  snapshot = null;
  ghostMics = null;
  refreshPanel();
  draw();
}

const MATCH_TOL = 0.35;

function diffGaps(oldGaps: Interval[], newGaps: Interval[]): GapChange[] {
  const changes: GapChange[] = [];
  const usedNew = new Set<number>();
  for (const og of oldGaps) {
    const om = (og.a + og.b) / 2;
    let best = -1;
    let bestD = MATCH_TOL;
    newGaps.forEach((ng, i) => {
      if (usedNew.has(i)) return;
      const d = Math.abs((ng.a + ng.b) / 2 - om);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0) {
      usedNew.add(best);
      const ng = newGaps[best];
      const moved =
        Math.abs(ng.a - og.a) > 0.05 || Math.abs(ng.b - og.b) > 0.05;
      changes.push({ type: moved ? 'moved' : 'fixed', oldGap: og, newGap: ng });
    } else {
      changes.push({ type: 'fixed', oldGap: og });
    }
  }
  newGaps.forEach((ng, i) => {
    if (!usedNew.has(i)) changes.push({ type: 'new', newGap: ng });
  });
  return changes.sort((a, b) => mid(a) - mid(b));
}

function mid(c: GapChange): number {
  const g = c.newGap ?? c.oldGap!;
  return (g.a + g.b) / 2;
}

// ---------- 面板 ----------

function refreshPanelSilently(): void {
  // 拖拽中只更新数字，不重建输入焦点
  const live = document.getElementById('live-summary');
  if (live) live.innerHTML = summaryHtml();
  const diff = document.getElementById('diff-block');
  if (diff && snapshot) diff.innerHTML = diffHtml();
}

function refreshPanel(): void {
  const { segments, gaps } = recompute();
  const total = pathLengthOf(scenario.path);
  const totalTimeSec = total / Math.max(scenario.speed, 1e-6);
  panel.innerHTML = `
    <div class="card">
      <h2>场景</h2>
      <div class="row">
        <button data-act="scene-default">默认折线场景</button>
        <button data-act="scene-arc">圆弧过拐点样例</button>
      </div>
      <div class="row">
        <label>走位速度
          <input type="number" step="0.1" min="0.1" value="${scenario.speed}" data-act="speed" />
        </label>
        <span class="muted">m/s · 全程 ${total.toFixed(1)}m / ${totalTimeSec.toFixed(1)}s</span>
      </div>
      <div class="row">
        <label>时间游标
          <input type="range" min="0" max="${totalTimeSec.toFixed(2)}" step="0.05"
            value="${timeCursorS === null ? 0 : timeAt(timeCursorS, scenario.speed).toFixed(2)}"
            data-act="time" />
        </label>
        <span class="muted" id="time-readout">${timeCursorS === null ? '关闭' : timeAt(timeCursorS, scenario.speed).toFixed(1) + 's'}</span>
      </div>
    </div>

    ${scenario.mics.map((m) => micCard(m)).join('')}

    <div class="card">
      <h2>路线覆盖（按解析区间）</h2>
      <div id="live-summary">${summaryHtml()}</div>
      <div class="row segment-list">
        ${segmentListHtml(segments)}
      </div>
    </div>

    <div class="card">
      <h2>旧方案对照</h2>
      <div class="row">
        <button data-act="snapshot">${snapshot ? '更新对照快照' : '保存当前为旧方案'}</button>
        <button data-act="clear-snapshot" ${snapshot ? '' : 'disabled'}>清除对照</button>
      </div>
      <div id="diff-block">${snapshot ? diffHtml() : '<p class="muted">拖动话筒前先保存快照，之后这里列出「补好一处、新增一处」的变化。虚影为旧话筒位置。</p>'}</div>
    </div>

    <div class="card">
      <h2>位置诊断</h2>
      ${selectedS === null ? '<p class="muted">点击路线上任意色带（尤其红色缺口）查看该处听不到的具体因素。</p>' : diagnosisHtml(selectedS)}
    </div>

    <div class="card">
      <h2>导出</h2>
      <div class="row">
        <button data-act="export" class="primary">导出路线图 PNG（带位置与秒数）</button>
      </div>
    </div>

    <div class="card selftest">
      <h2>启动自检</h2>
      <div id="selftest-detail"></div>
    </div>
  `;
  bindPanel();
  renderSelfTestDetail();
}

function micCard(m: Mic): string {
  const wins = scenario.windows[m.id];
  const headingNorm = ((m.heading % 360) + 360) % 360;
  return `
  <div class="card mic-card" style="border-left:4px solid ${m.color}">
    <h2>${m.name}</h2>
    <div class="grid3">
      <label>位置 x <input type="number" step="0.1" value="${m.pos.x.toFixed(2)}" data-act="posx" data-mic="${m.id}"></label>
      <label>位置 y <input type="number" step="0.1" value="${m.pos.y.toFixed(2)}" data-act="posy" data-mic="${m.id}"></label>
      <label>朝向° <input type="number" step="1" value="${headingNorm.toFixed(0)}" data-act="heading" data-mic="${m.id}"></label>
      <label>半开角° <input type="number" step="1" min="5" max="89" value="${m.halfAngle.toFixed(0)}" data-act="half" data-mic="${m.id}"></label>
      <label>半径 m <input type="number" step="0.1" min="0.5" value="${m.range.toFixed(2)}" data-act="range" data-mic="${m.id}"></label>
    </div>
    <div class="windows" data-mic="${m.id}">
      <div class="win-head"><strong>工作时段（秒，相对走位开始）</strong>
        <button data-act="add-win" data-mic="${m.id}">+ 窗口</button>
      </div>
      ${wins
        .map(
          (w, i) => `
        <div class="win-row">
          <label>开 <input type="number" step="0.5" value="${w.on}" data-act="win-on" data-mic="${m.id}" data-i="${i}"></label>
          <label>关 <input type="number" step="0.5" value="${w.off}" data-act="win-off" data-mic="${m.id}" data-i="${i}"></label>
          <button data-act="del-win" data-mic="${m.id}" data-i="${i}">删</button>
        </div>`,
        )
        .join('')}
      ${wins.length === 0 ? '<p class="muted">无窗口＝全程关机</p>' : ''}
    </div>
  </div>`;
}

function summaryHtml(): string {
  const { segments, gaps } = recompute();
  const total = pathLengthOf(scenario.path);
  const len = (list: RouteSegment[], k: RouteSegment['kind']) =>
    list.filter((s) => s.kind === k).reduce((sum, s) => sum + (s.iv.b - s.iv.a), 0);
  const noneLen = len(segments, 'none');
  const oneLen = len(segments, 'one');
  const bothLen = len(segments, 'both');
  const pct = (x: number) => ((x / total) * 100).toFixed(1);
  return `
    <div class="stat-row">
      <span class="stat both">双覆盖 ${bothLen.toFixed(2)}m · ${pct(bothLen)}%</span>
      <span class="stat one">单覆盖 ${oneLen.toFixed(2)}m · ${pct(oneLen)}%</span>
      <span class="stat none">缺口 ${noneLen.toFixed(2)}m · ${pct(noneLen)}%</span>
    </div>
    <p class="muted">缺口 ${gaps.length} 段${gaps.some((g) => g.b - g.a < 0.1) ? '（含不足 10cm 的极短缺口，已用圆圈标出）' : ''}</p>
  `;
}

function segmentListHtml(segments: RouteSegment[]): string {
  const speed = scenario.speed;
  const label: Record<RouteSegment['kind'], string> = { none: '无覆盖', one: '单覆盖', both: '双覆盖' };
  return segments
    .map((seg) => {
      const t0 = timeAt(seg.iv.a, speed);
      const t1 = timeAt(seg.iv.b, speed);
      const lenM = seg.iv.b - seg.iv.a;
      const short = lenM < 0.1 ? ' short' : '';
      return `
        <button class="seg-row ${seg.kind}${short}" data-act="pick" data-s="${(seg.iv.a + seg.iv.b) / 2}">
          <span class="dot ${seg.kind}"></span>
          ${label[seg.kind]} · ${seg.iv.a.toFixed(2)}–${seg.iv.b.toFixed(2)}m
          <em>${t0.toFixed(1)}–${t1.toFixed(1)}s · ${lenM.toFixed(3)}m</em>
        </button>`;
    })
    .join('');
}

function diagnosisHtml(s: number): string {
  const d = diagnose(scenario.path, s, scenario.mics, scenario.windows, scenario.speed);
  const starts = edgeStarts(scenario.path);
  let edgeIdx = 0;
  for (let i = 0; i < starts.length - 1; i++) {
    if (s >= starts[i] && s <= starts[i + 1]) edgeIdx = i;
  }
  const tangent = tangentAt(scenario.path, s);
  return `
    <p>位置 <strong>(${d.point.x.toFixed(2)}, ${d.point.y.toFixed(2)})</strong>
      弧长 ${d.s.toFixed(2)}m · 第 <strong>${d.t.toFixed(2)}</strong> 秒 · 线段 P${edgeIdx}→P${edgeIdx + 1} · 走向 ${normAng(tangent).toFixed(0)}°</p>
    ${d.factors
      .map(
        (f) => `
      <div class="factor" style="border-left:4px solid ${scenario.mics.find((m) => m.id === f.micId)!.color}">
        <strong>${f.micName}</strong> ${f.active ? '<span class="tag on">工作中</span>' : '<span class="tag off">已关机</span>'}
        <ul>${f.reasons.map((r) => `<li>${r}</li>`).join('')}</ul>
        <p class="muted">参考数值：距离 ${f.distance.toFixed(2)}/${f.range.toFixed(2)}m，角度差 ${f.angleDiff.toFixed(1)}/${f.halfAngle.toFixed(1)}°</p>
      </div>`,
      )
      .join('')}
  `;
}

function diffHtml(): string {
  if (!snapshot) return '';
  const { gaps } = recompute();
  const changes = diffGaps(snapshot.gaps, gaps);
  const fixed = changes.filter((c) => c.type === 'fixed');
  const added = changes.filter((c) => c.type === 'new');
  const moved = changes.filter((c) => c.type === 'moved');
  const warn = fixed.length > 0 && added.length > 0;
  const fmt = (g: Interval) =>
    `${g.a.toFixed(2)}–${g.b.toFixed(2)}m（${(g.b - g.a).toFixed(3)}m，${timeAt(g.a, scenario.speed).toFixed(1)}–${timeAt(g.b, scenario.speed).toFixed(1)}s）`;
  return `
    ${warn ? `<div class="warn">⚠ 修补了 ${fixed.length} 处缺口，却新增了 ${added.length} 处：</div>` : ''}
    ${fixed.length ? `<h3>已修补 / 消失的缺口（${fixed.length}）</h3>${fixed.map((c) => `<p class="change fixed">旧 ${fmt(c.oldGap!)}</p>`).join('')}` : ''}
    ${added.length ? `<h3>新增的缺口（${added.length}）</h3>${added.map((c) => `<p class="change new">新 ${fmt(c.newGap!)}</p>`).join('')}` : ''}
    ${moved.length ? `<h3>位置变化的缺口（${moved.length}）</h3>${moved
      .map((c) => `<p class="change moved">旧 ${fmt(c.oldGap!)} → 新 ${fmt(c.newGap!)}</p>`)
      .join('')}` : ''}
    ${changes.length === 0 ? '<p class="muted">两方案缺口完全一致。</p>' : ''}
    ${!warn && (fixed.length || added.length) ? '<p class="muted">本次拖动只有单向变化，没有「补一处坏一处」。</p>' : ''}
  `;
}

function renderSelfTestDetail(): void {
  const el = document.getElementById('selftest-detail');
  if (!el) return;
  const results = runSelfTests();
  el.innerHTML = results
    .map((r) => `<p class="${r.pass ? 'pass' : 'fail'}">${r.pass ? '✓' : '✗'} ${r.name} — ${r.detail}</p>`)
    .join('');
}

function normAng(a: number): number {
  let x = a % 360;
  if (x < 0) x += 360;
  return x;
}

// ---------- 面板事件 ----------

function bindPanel(): void {
  panel.querySelectorAll<HTMLElement>('[data-act]').forEach((el) => {
    const act = el.dataset.act!;
    if (el.tagName === 'INPUT') {
      el.addEventListener('input', onInput);
      el.addEventListener('change', onInput);
    } else {
      el.addEventListener('click', onClick);
    }
  });
}

function onInput(e: Event): void {
  const el = e.target as HTMLInputElement;
  const act = el.dataset.act!;
  const micId = el.dataset.mic;
  const val = parseFloat(el.value);
  if (act === 'speed') {
    scenario.speed = Math.max(0.1, Number.isFinite(val) ? val : scenario.speed);
  } else if (act === 'time') {
    const t = Math.max(0, Number.isFinite(val) ? val : 0);
    timeCursorS = t * scenario.speed;
    const ro = document.getElementById('time-readout');
    if (ro) ro.textContent = `${t.toFixed(1)}s`;
    draw();
    return;
  } else if (micId) {
    const m = scenario.mics.find((x) => x.id === micId)!;
    if (!Number.isFinite(val)) return;
    if (act === 'posx') m.pos.x = val;
    if (act === 'posy') m.pos.y = val;
    if (act === 'heading') m.heading = val;
    if (act === 'half') m.halfAngle = Math.min(89, Math.max(5, val));
    if (act === 'range') m.range = Math.max(0.5, val);
    if (act === 'win-on' || act === 'win-off') {
      const w = scenario.windows[micId][Number(el.dataset.i)];
      if (act === 'win-on') w.on = Math.min(val, w.off);
      if (act === 'win-off') w.off = Math.max(val, w.on);
    }
  }
  draw();
  refreshPanel();
}

function onClick(e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement;
  const act = el.dataset.act!;
  if (act === 'scene-default') loadScenario(defaultScenario());
  if (act === 'scene-arc') loadScenario(arcVertexScenario());
  if (act === 'snapshot') takeSnapshot();
  if (act === 'clear-snapshot') clearSnapshot();
  if (act === 'add-win') {
    const micId = el.dataset.mic!;
    scenario.windows[micId].push({ on: 0, off: 5 });
    refreshPanel();
    draw();
  }
  if (act === 'del-win') {
    const micId = el.dataset.mic!;
    scenario.windows[micId].splice(Number(el.dataset.i), 1);
    refreshPanel();
    draw();
  }
  if (act === 'pick') {
    selectedS = parseFloat(el.dataset.s!);
    draw();
    refreshPanel();
  }
  if (act === 'export') {
    const { segments } = recompute();
    exportRoutePng(scenario.room, scenario.path, scenario.mics, segments,
      `拾音路线图_${scenario.id}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`,
      scenario.speed);
  }
}

function loadScenario(s: Scenario): void {
  scenario = cloneScenario(s);
  snapshot = null;
  ghostMics = null;
  selectedS = null;
  timeCursorS = null;
  transform = computeTransform(canvas, scenario.room);
  refreshPanel();
  draw();
}

// ---------- 启动 ----------

function init(): void {
  const results = runSelfTests();
  const failed = results.filter((r) => !r.pass);
  badge.textContent = failed.length ? `自检失败 ${failed.length}/${results.length}` : `自检通过 ${results.length}/${results.length}`;
  badge.className = `badge ${failed.length ? 'bad' : 'good'}`;

  const ro = new ResizeObserver(() => {
    resizeCanvas();
    draw();
  });
  ro.observe(canvas);
  resizeCanvas();
  refreshPanel();
  draw();
}

init();

// 供浏览器控制台手工检查
export { recompute, geoCovAll, totalTime };
