// 影针纸盘模拟器 —— 界面与渲染层
import {
  normalize, plateFrame, needleTip, needleDirection, localToRoom,
  edgePoint, edgeLabel, raycast, lightAt, buildTrack, measureAt,
  gapReason, GAP_REASON_TEXT, angleDeg,
  DEFAULT_KEYFRAMES, SAMPLE_KEYFRAMES,
} from './geometry.js';

const NS = 'http://www.w3.org/2000/svg';
const T_MIN = 0;
const T_MAX = 4;
const T_STEP = 0.05;

// 两套配置的盘根在房间中错开，避免叠看时完全重合
const state = {
  t: 0,
  keyframes: DEFAULT_KEYFRAMES,
  sampleMode: false,
  overlay: true,
  playing: false,
  playTimer: null,
  cfgs: [
    { id: 'A', origin: { x: -2, y: 0 }, alphaDeg: 0,  betaDeg: 0, needleL: 2, halfW: 3 },
    { id: 'B', origin: { x: 2, y: 0 },  alphaDeg: 90, betaDeg: 0, needleL: 2, halfW: 3 },
  ],
};

const ACCENT = ['var(--blue)', 'var(--orange)'];
const VIEW = { w: 440, h: 300, scale: 26, cx: 220, cy: 150 };
const OVIEW = { w: 760, h: 420, scale: 30, cx: 380, cy: 210 };

// ---------- SVG 小工具 ----------
function svgEl(tag, attrs = {}, parent) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  if (parent) parent.appendChild(node);
  return node;
}
function makeMapper(cx, cy, scale) {
  return { scale, px: (x) => cx + x * scale, py: (y) => cy - y * scale };
}
function line(m, a, b, attrs, parent) {
  return svgEl('line', { x1: m.px(a.x), y1: m.py(a.y), x2: m.px(b.x), y2: m.py(b.y), ...attrs }, parent);
}
function circle(m, p, r, attrs, parent) {
  return svgEl('circle', { cx: m.px(p.x), cy: m.py(p.y), r, ...attrs }, parent);
}
function text(m, p, str, attrs = {}, parent) {
  const node = svgEl('text', { x: m.px(p.x), y: m.py(p.y), ...attrs }, parent);
  node.textContent = str;
  return node;
}
function title(node, str) {
  const t = svgEl('title', {}, node);
  t.textContent = str;
  return t;
}

// 场景左上角的状态横幅（不与盘/针/刻度争位置）
function banner(svg, str, fill = 'var(--warn-bg)') {
  const g = svgEl('g', {}, svg);
  const w = 11.6 * str.length + 16;
  svgEl('rect', {
    x: 10, y: 10, width: w, height: 26, rx: 8,
    fill, stroke: 'var(--ring)', 'stroke-width': 1,
  }, g);
  const node = svgEl('text', {
    x: 18, y: 27, 'font-size': 13, 'font-weight': 600, fill: 'var(--ink-2)',
  }, g);
  node.textContent = str;
}

function addArrowDefs(svg) {
  const defs = svgEl('defs', {}, svg);
  const markerId = `arrow-${svg.id || Math.random().toString(36).slice(2)}`;
  const marker = svgEl('marker', {
    id: markerId, viewBox: '0 0 10 10', refX: 9, refY: 5,
    markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse',
  }, defs);
  svgEl('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'var(--ray)' }, marker);
  return markerId;
}

// 房间网格与方位标注（所有视图共用同一房间坐标）
function drawGrid(svg, m, xRange, yRange) {
  for (let x = xRange[0]; x <= xRange[1]; x++) {
    line(m, { x, y: yRange[0] }, { x, y: yRange[1] }, {
      stroke: x === 0 ? 'var(--baseline)' : 'var(--grid)', 'stroke-width': x === 0 ? 1.4 : 1,
    }, svg);
  }
  for (let y = yRange[0]; y <= yRange[1]; y++) {
    line(m, { x: xRange[0], y }, { x: xRange[1], y }, {
      stroke: y === 0 ? 'var(--baseline)' : 'var(--grid)', 'stroke-width': y === 0 ? 1.4 : 1,
    }, svg);
  }
  text(m, { x: xRange[1] - 0.4, y: 0.35 }, '房间右 +x', {
    'font-size': 10, fill: 'var(--muted)', 'text-anchor': 'end',
  }, svg);
  text(m, { x: 0.15, y: yRange[1] - 0.15 }, '房间上 +y', {
    'font-size': 10, fill: 'var(--muted)',
  }, svg);
}

// ---------- 场景渲染（单个配置卡片） ----------
function drawPlateAndNeedle(svg, m, cfg, accent) {
  const { r, n } = plateFrame(cfg.alphaDeg);
  const O = cfg.origin;
  const left = edgePoint(cfg, 'left');
  const right = edgePoint(cfg, 'right');

  // 盘面（带边界）
  line(m, left, right, { stroke: accent, 'stroke-width': 6, 'stroke-linecap': 'round' }, svg);
  // 边界端帽
  for (const p of [left, right]) {
    circle(m, p, 5, { fill: 'var(--surface)', stroke: accent, 'stroke-width': 2.5 }, svg);
  }

  // 刻度随盘转：整数格位 s 的刻度与数字都按盘的方位角旋转
  for (let s = -Math.floor(cfg.halfW); s <= Math.floor(cfg.halfW); s++) {
    const p = localToRoom(cfg, s);
    const a = { x: p.x - n.x * 0.18, y: p.y - n.y * 0.18 };
    const b = { x: p.x + n.x * 0.18, y: p.y + n.y * 0.18 };
    line(m, a, b, { stroke: 'var(--ink-2)', 'stroke-width': 1.4 }, svg);
    const lp = { x: p.x - n.x * 0.52, y: p.y - n.y * 0.52 };
    const label = text(m, lp, String(s), {
      'font-size': 10, fill: 'var(--ink-2)', 'text-anchor': 'middle', 'dominant-baseline': 'middle',
      transform: `rotate(${-cfg.alphaDeg} ${m.px(lp.x)} ${m.py(lp.y)})`,
    }, svg);
    title(label, `盘内格位 s=${s}`);
  }

  // 盘根
  circle(m, O, 4.5, { fill: 'var(--ink)', stroke: 'var(--surface)', 'stroke-width': 1.5 }, svg);

  // 影针（可倾）
  const T = needleTip(cfg);
  line(m, O, T, { stroke: 'var(--ink)', 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
  circle(m, T, 4.5, { fill: 'var(--surface)', stroke: 'var(--ink)', 'stroke-width': 2.5 }, svg);
  const nd = needleDirection(cfg.alphaDeg, cfg.betaDeg);
  title(line(m, O, T, { stroke: 'transparent', 'stroke-width': 12 }, svg),
    `影针：长 ${cfg.needleL} 格，相对法向倾 ${cfg.betaDeg}°，方向 (${nd.x.toFixed(2)}, ${nd.y.toFixed(2)})`);
}

function drawLightRays(svg, m, cfg, d, markerId) {
  const T = needleTip(cfg);
  const O = cfg.origin;
  const K = 4.2;
  // 过针头的光线
  const tipStart = { x: T.x - K * d.x, y: T.y - K * d.y };
  line(m, tipStart, T, {
    stroke: 'var(--ray)', 'stroke-width': 2, 'marker-end': `url(#${markerId})`,
  }, svg);
  text(m, { x: tipStart.x - d.x * 0.15, y: tipStart.y - d.y * 0.15 + 0.3 }, '来光', {
    'font-size': 11, fill: 'var(--ray)', 'text-anchor': 'end',
  }, svg);
  // 过针根的平行光线（表明阳光平行）
  const rootStart = { x: O.x - K * d.x, y: O.y - K * d.y };
  line(m, rootStart, O, {
    stroke: 'var(--ray)', 'stroke-width': 1.2, opacity: 0.45, 'stroke-dasharray': '5 4',
  }, svg);
}

function drawShadow(svg, m, cfg, result) {
  const O = cfg.origin;
  const T = needleTip(cfg);

  if (result.status === 'parallel') {
    banner(svg, '光线与盘面平行：无影子落点');
    return;
  }
  if (result.status === 'back') {
    banner(svg, '光从盘面背面来：正面无影子落点');
    return;
  }

  const P = result.point;
  // 针头到落点的投影连线（始终画，越界时延伸到理论落点）
  line(m, T, P, { stroke: 'var(--shadow)', 'stroke-width': 1.4, 'stroke-dasharray': '4 4', opacity: 0.7 }, svg);

  if (result.inside) {
    // 盘内实影
    line(m, O, P, { stroke: 'var(--shadow)', 'stroke-width': 4, 'stroke-linecap': 'round' }, svg);
    circle(m, P, 6, { fill: ACCENT[cfg._idx], stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
    title(circle(m, P, 10, { fill: 'transparent' }, svg),
      `针头影子：s=${result.s.toFixed(2)} 格，房间坐标 (${P.x.toFixed(2)}, ${P.y.toFixed(2)})`);
    text(m, { x: P.x, y: P.y - 0.85 }, `影子 s=${result.s.toFixed(2)}`, {
      'font-size': 11, fill: 'var(--ink)', 'text-anchor': 'middle', 'font-weight': 600,
    }, svg);
  } else {
    // 越界：根→边缘为实影，边缘→理论落点为虚线并高亮越出边
    const E = edgePoint(cfg, result.edge);
    line(m, O, E, { stroke: 'var(--shadow)', 'stroke-width': 4, 'stroke-linecap': 'round' }, svg);
    line(m, E, P, { stroke: 'var(--critical)', 'stroke-width': 2, 'stroke-dasharray': '5 4' }, svg);
    circle(m, E, 7.5, { fill: 'none', stroke: 'var(--critical)', 'stroke-width': 2.5 }, svg);
    circle(m, P, 5, { fill: 'var(--critical)', opacity: 0.85 }, svg);
    title(circle(m, P, 10, { fill: 'transparent' }, svg),
      `理论落点 s=${result.s.toFixed(2)}（已越出盘面，边界在 ${result.edge === 'right' ? '+' : '−'}${cfg.halfW} 格）`);
    const labelPos = { x: E.x + (result.edge === 'right' ? 0.25 : -0.25), y: E.y + 0.95 };
    text(m, labelPos, `越出${edgeLabel(result.edge)}`, {
      'font-size': 11, fill: 'var(--critical)', 'font-weight': 700,
      'text-anchor': result.edge === 'right' ? 'start' : 'end',
    }, svg);
  }
}

// 本配置自己的整日影迹（淡色小点，按可见段分开）
function drawOwnTrack(svg, m, track, accent) {
  for (const seg of track.segments) {
    for (let i = 0; i < seg.points.length; i += 2) {
      const smp = seg.points[i];
      circle(m, smp.result.point, 2.2, { fill: accent, opacity: 0.45 }, svg);
    }
  }
  for (const c of track.crossings) {
    circle(m, c.point, 3.5, { fill: 'var(--critical)', opacity: 0.8 }, svg);
  }
}

// ---------- 配置卡片 ----------
function buildConfigCards() {
  const grid = document.getElementById('configGrid');
  grid.innerHTML = '';
  state.cfgs.forEach((cfg, idx) => {
    cfg._idx = idx;
    const card = document.createElement('section');
    card.className = `card cfg-card ${idx === 0 ? 'cfg-a' : 'cfg-b'}`;
    card.innerHTML = `
      <h2><span class="swatch"></span>盘面配置 ${cfg.id}</h2>
      <div class="preset-row">
        <button type="button" data-preset="flat">平摆（盘面水平）</button>
        <button type="button" data-preset="wallL">挂墙·正面朝左</button>
        <button type="button" data-preset="wallR">挂墙·正面朝右</button>
      </div>
      <div class="ctrls">
        <label>盘朝向 α（°）</label>
        <input type="range" min="-180" max="180" step="5" data-k="alphaDeg" aria-label="盘朝向角度">
        <span class="num" data-r="alphaDeg"></span>
        <label>针倾角 β（°，相对法向）</label>
        <input type="range" min="-60" max="60" step="5" data-k="betaDeg" aria-label="影针倾角">
        <span class="num" data-r="betaDeg"></span>
        <label>针长 L（格）</label>
        <input type="range" min="0.5" max="4" step="0.5" data-k="needleL" aria-label="影针长度">
        <span class="num" data-r="needleL"></span>
        <label>盘半宽 h（格，右边界=+h）</label>
        <input type="range" min="0.5" max="5" step="0.5" data-k="halfW" aria-label="盘面半宽">
        <span class="num" data-r="halfW"></span>
      </div>
      <svg id="scene-${cfg.id}" viewBox="0 0 ${VIEW.w} ${VIEW.h}" role="img"
           aria-label="配置${cfg.id}的影针纸盘侧视模拟图"></svg>
      <div id="badge-${cfg.id}" style="margin-top:10px"></div>
      <dl class="measure" id="measure-${cfg.id}"></dl>
      <h3>整日影迹分段（可见段与无落点区间分开记录）</h3>
      <ul class="seg-list" id="seg-${cfg.id}"></ul>
    `;
    grid.appendChild(card);

    card.querySelectorAll('input[type=range]').forEach((input) => {
      input.addEventListener('input', () => {
        cfg[input.dataset.k] = parseFloat(input.value);
        renderAll();
      });
    });
    card.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.preset;
        cfg.alphaDeg = p === 'flat' ? 0 : p === 'wallL' ? 90 : -90;
        renderAll();
      });
    });
  });
}

function renderScene(cfg) {
  const svg = document.getElementById(`scene-${cfg.id}`);
  svg.innerHTML = '';
  const m = makeMapper(VIEW.cx, VIEW.cy, VIEW.scale);
  const markerId = addArrowDefs(svg);
  drawGrid(svg, m, [-7, 7], [-5, 5]);

  const track = buildTrack(cfg, state.keyframes, T_STEP);
  drawOwnTrack(svg, m, track, ACCENT[cfg._idx]);
  drawPlateAndNeedle(svg, m, cfg, ACCENT[cfg._idx]);

  const d = lightAt(state.keyframes, state.t);
  drawLightRays(svg, m, cfg, d, markerId);
  const result = raycast(cfg, d);
  drawShadow(svg, m, cfg, result);

  renderBadgeAndMeasure(cfg, d, result);
  renderSegmentList(cfg, track);
  syncControls(cfg);
}

function statusBadge(result) {
  if (result.status === 'parallel') return ['parallel', '光线与盘面平行 · 无落点'];
  if (result.status === 'back') return ['back', '光从盘面背面来 · 正面无落点'];
  if (result.inside) return ['inside', '影子在盘面内'];
  return ['outside', `影子越出盘面 · ${edgeLabel(result.edge)}`];
}

function renderBadgeAndMeasure(cfg, d, result) {
  const [cls, label] = statusBadge(result);
  document.getElementById(`badge-${cfg.id}`).innerHTML =
    `<span class="badge ${cls}">${label}</span>`;

  const rows = [];
  rows.push(['当前时刻 t', state.t.toFixed(2)]);
  if (result.status === 'intersect') {
    rows.push(['盘内格位 s', `${result.s.toFixed(3)} 格`]);
    rows.push(['落点房间坐标', `(${result.point.x.toFixed(3)}, ${result.point.y.toFixed(3)})`]);
    if (!result.inside) rows.push(['越出边缘', edgeLabel(result.edge)]);
    rows.push(['到平面光程 tₗ', result.t.toFixed(3)]);
  } else {
    rows.push(['盘内格位 s', '—（无落点）']);
    rows.push(['落点房间坐标', '—']);
  }
  rows.push(['来光方向 d', `(${d.x.toFixed(3)}, ${d.y.toFixed(3)})，方位 ${angleDeg(d).toFixed(1)}°`]);
  const { r, n } = plateFrame(cfg.alphaDeg);
  rows.push(['盘右 r 方位', `${angleDeg(r).toFixed(0)}°（随盘朝向转动）`]);
  rows.push(['正面法向 n 方位', `${angleDeg(n).toFixed(0)}°`]);
  document.getElementById(`measure-${cfg.id}`).innerHTML =
    rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

function renderSegmentList(cfg, track) {
  const ul = document.getElementById(`seg-${cfg.id}`);
  const items = [];
  if (track.segments.length) {
    items.push('<li style="list-style:none;color:var(--good);font-weight:700;margin-top:2px">盘内可见段（重入后另起一段，分别记录）</li>');
    track.segments.forEach((seg, i) => {
      items.push(`<li>✅ 可见段 ${i + 1}：t=${seg.start.toFixed(2)} → t=${seg.end.toFixed(2)}（${seg.points.length} 个可测量时刻）</li>`);
    });
  }
  if (track.gaps.length) {
    items.push('<li style="list-style:none;color:var(--ink-2);font-weight:700">无落点 / 越界区间（该时刻仍可在记录表中测量）</li>');
    for (const g of track.gaps) {
      items.push(`<li>⛔ t=${g.start.toFixed(2)} → t=${g.end.toFixed(2)}：${GAP_REASON_TEXT[g.reason]}</li>`);
    }
  }
  if (track.crossings.length) {
    items.push('<li style="list-style:none;color:var(--critical);font-weight:700">越出 / 重入事件（精确时刻与边缘）</li>');
    for (const c of track.crossings) {
      items.push(`<li class="cross-tag">${c.direction === 'exit' ? '↗ 越出' : '↙ 重入'}：t=${c.t.toFixed(3)}，${edgeLabel(c.edge)}（格位 ${c.s.toFixed(2)}）</li>`);
    }
  }
  if (!items.length) items.push('<li class="none">整段时间均无盘内落点</li>');
  ul.innerHTML = items.join('');
}

function syncControls(cfg) {
  const card = document.getElementById(`scene-${cfg.id}`).closest('.card');
  for (const k of ['alphaDeg', 'betaDeg', 'needleL', 'halfW']) {
    card.querySelector(`[data-k="${k}"]`).value = cfg[k];
    card.querySelector(`[data-r="${k}"]`).textContent = cfg[k];
  }
  card.querySelectorAll('[data-preset]').forEach((btn) => {
    const p = btn.dataset.preset;
    const target = p === 'flat' ? 0 : p === 'wallL' ? 90 : -90;
    btn.classList.toggle('active', cfg.alphaDeg === target);
  });
}

// ---------- 叠看图 ----------
function renderOverlay() {
  const svg = document.getElementById('overlaySvg');
  svg.innerHTML = '';
  const m = makeMapper(OVIEW.cx, OVIEW.cy, OVIEW.scale);
  const note = [];
  drawGrid(svg, m, [-11, 11], [-6, 6]);

  state.cfgs.forEach((cfg) => {
    const accent = ACCENT[cfg._idx];
    const track = buildTrack(cfg, state.keyframes, T_STEP);

    // 盘（细线）+ 配置标注（放在盘中段、沿法向偏移，避开边缘标记与另一配置的影迹）
    const { n } = plateFrame(cfg.alphaDeg);
    line(m, edgePoint(cfg, 'left'), edgePoint(cfg, 'right'),
      { stroke: accent, 'stroke-width': 3, 'stroke-linecap': 'round', opacity: 0.85 }, svg);
    const labelAnchor = localToRoom(cfg, cfg.halfW / 2);
    text(m, { x: labelAnchor.x + n.x * 0.95, y: labelAnchor.y + n.y * 0.95 },
      `盘 ${cfg.id}`, { 'font-size': 12, 'font-weight': 700, fill: accent,
        'text-anchor': 'middle', 'dominant-baseline': 'middle' }, svg);

    // 可见影迹：重入的多段分开画
    for (const seg of track.segments) {
      const pts = seg.points.map((smp) => `${m.px(smp.result.point.x)},${m.py(smp.result.point.y)}`).join(' ');
      svgEl('polyline', { points: pts, fill: 'none', stroke: accent, 'stroke-width': 2, opacity: 0.8 }, svg);
      seg.points.forEach((smp, i) => {
        if (i % 2) return;
        const dot = circle(m, smp.result.point, 2.6, { fill: accent, opacity: 0.7 }, svg);
        title(dot, `配置${cfg.id} t=${smp.t.toFixed(2)}：s=${smp.result.s.toFixed(2)} 格`);
      });
    }
    // 越界事件
    for (const c of track.crossings) {
      const x = svgEl('g', {}, svg);
      line(m, { x: c.point.x - 0.18, y: c.point.y - 0.18 }, { x: c.point.x + 0.18, y: c.point.y + 0.18 },
        { stroke: 'var(--critical)', 'stroke-width': 2.5 }, x);
      line(m, { x: c.point.x - 0.18, y: c.point.y + 0.18 }, { x: c.point.x + 0.18, y: c.point.y - 0.18 },
        { stroke: 'var(--critical)', 'stroke-width': 2.5 }, x);
      title(x, `配置${cfg.id} t=${c.t.toFixed(3)} ${c.direction === 'exit' ? '越出' : '重入'} · ${edgeLabel(c.edge)}`);
    }

    // 当前时刻各自显示：一侧无落点时绝不用另一侧结果代替
    const cur = measureAt(cfg, state.keyframes, state.t);
    if (cur.result.status === 'intersect') {
      circle(m, cur.result.point, 7, {
        fill: cur.result.inside ? accent : 'var(--critical)',
        stroke: 'var(--surface)', 'stroke-width': 2,
      }, svg);
      const [, label] = statusBadge(cur.result);
      note.push(`<span class="legend"><span class="swatch" style="background:${accent}"></span>配置 ${cfg.id}：${label}，s=${cur.result.s.toFixed(2)} 格</span>`);
    } else {
      // 在盘根处画空心标记并文字说明该侧缺失
      circle(m, cfg.origin, 6, { fill: 'none', stroke: accent, 'stroke-width': 2, 'stroke-dasharray': '3 3' }, svg);
      const [, label] = statusBadge(cur.result);
      note.push(`<span class="legend missing"><span class="swatch" style="background:${accent}"></span>配置 ${cfg.id}：${label}（本侧无落点，不代用另一侧）</span>`);
    }
  });

  document.getElementById('overlayNote').innerHTML = note.join('；');
  svg.style.display = state.overlay ? '' : 'none';
  document.getElementById('overlayNote').style.display = state.overlay ? '' : 'none';
}

// ---------- 测量记录表 ----------
function renderTable() {
  const idx = document.getElementById('tableCfg').value === 'A' ? 0 : 1;
  const cfg = state.cfgs[idx];
  const track = buildTrack(cfg, state.keyframes, T_STEP);
  const kfTimes = new Set(state.keyframes.map((k) => k.t));
  const tbody = document.querySelector('#measureTable tbody');
  tbody.innerHTML = '';

  for (const smp of track.samples) {
    const r = smp.result;
    const tr = document.createElement('tr');
    if (Math.abs(smp.t - state.t) < T_STEP / 2) tr.classList.add('cur');
    if (kfTimes.has(Number(smp.t.toFixed(2)))) tr.classList.add('kf');

    let statusCell, sCell, xyCell, reasonCell;
    if (r.status === 'parallel') {
      statusCell = '<td class="st-none">平行无落点</td>';
      sCell = '<td>—</td>'; xyCell = '<td>—</td><td>—</td>';
      reasonCell = `<td>${GAP_REASON_TEXT.parallel}</td>`;
    } else if (r.status === 'back') {
      statusCell = '<td class="st-none">背面来光</td>';
      sCell = '<td>—</td>'; xyCell = '<td>—</td><td>—</td>';
      reasonCell = `<td>${GAP_REASON_TEXT.back}</td>`;
    } else if (r.inside) {
      statusCell = '<td class="st-inside">盘内</td>';
      sCell = `<td>${r.s.toFixed(3)}</td>`;
      xyCell = `<td>${r.point.x.toFixed(3)}</td><td>${r.point.y.toFixed(3)}</td>`;
      reasonCell = '<td></td>';
    } else {
      statusCell = '<td class="st-outside">越界</td>';
      sCell = `<td>${r.s.toFixed(3)}（理论值）</td>`;
      xyCell = `<td>${r.point.x.toFixed(3)}</td><td>${r.point.y.toFixed(3)}</td>`;
      reasonCell = `<td>${GAP_REASON_TEXT[gapReason(r)]}</td>`;
    }
    tr.innerHTML =
      `<td>${smp.t.toFixed(2)}${kfTimes.has(Number(smp.t.toFixed(2))) ? ' ★' : ''}</td>` +
      statusCell + sCell + xyCell +
      `<td>${smp.d.x.toFixed(3)}</td><td>${smp.d.y.toFixed(3)}</td>` + reasonCell;
    tr.addEventListener('click', () => {
      state.t = smp.t;
      document.getElementById('timeSlider').value = state.t;
      renderAll();
    });
    tbody.appendChild(tr);
  }
}

// ---------- 时间控制 ----------
function renderKeyframeButtons() {
  const box = document.getElementById('kfBtns');
  box.innerHTML = '';
  state.keyframes.forEach((k) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `给定 t=${k.t}`;
    btn.classList.toggle('active', Math.abs(state.t - k.t) < T_STEP / 2);
    btn.title = `来光 d=(${k.x.toFixed(3)}, ${k.y.toFixed(3)})`;
    btn.addEventListener('click', () => setTime(k.t));
    box.appendChild(btn);
  });
}

function renderLightReadout() {
  const d = lightAt(state.keyframes, state.t);
  const kf = state.keyframes.find((k) => Math.abs(k.t - state.t) < T_STEP / 2);
  const kind = kf ? '给定的来光方向（关键帧）' : '相邻关键帧之间的插值方向（中间时刻）';
  document.getElementById('lightReadout').innerHTML =
    `d = (${d.x.toFixed(3)}, ${d.y.toFixed(3)})，方位角 ${angleDeg(d).toFixed(1)}°（房间系，0° 朝右、逆时针为正）—— ${kind}`;
  document.getElementById('timeVal').textContent = `t = ${state.t.toFixed(2)}`;
}

function setTime(t) {
  state.t = Math.min(T_MAX, Math.max(T_MIN, Number(t.toFixed(2))));
  document.getElementById('timeSlider').value = state.t;
  renderAll();
}

function togglePlay() {
  const btn = document.getElementById('playBtn');
  if (state.playing) {
    clearInterval(state.playTimer);
    state.playing = false;
    btn.textContent = '▶ 播放';
  } else {
    state.playing = true;
    btn.textContent = '⏸ 暂停';
    state.playTimer = setInterval(() => {
      let next = state.t + T_STEP;
      if (next > T_MAX + 1e-9) next = T_MIN;
      setTime(next);
    }, 120);
  }
}

// ---------- 自带试样（题 5） ----------
function sampleChecksHtml() {
  const cfg = state.cfgs[0];
  const d = lightAt(state.keyframes, state.t);
  const r = raycast(cfg, d);
  const rows = [];

  // 条件一：边界足够宽时，影在根右边 2 格且在盘内
  if (cfg.halfW >= 2) {
    const ok = r.status === 'intersect' && r.inside && Math.abs(r.s - 2) < 1e-6;
    rows.push(`<div class="sample-check"><span class="${ok ? 'pass' : 'fail'}">${ok ? '✔ 通过' : '✘ 未通过'}</span>
      <span>针头影子落在针根右边 <b>2 格</b>（实测 s=${r.status === 'intersect' ? r.s.toFixed(3) : '无落点'}，半宽 h=${cfg.halfW}）</span></div>`);
  } else {
    rows.push(`<div class="sample-check"><span class="note">— 不适用</span>
      <span>当前半宽 h=${cfg.halfW} 小于 2 格，无法容纳 2 格影子，请先加载宽盘试样。</span></div>`);
  }

  // 条件二：右边界收到 1 格后标成越界
  const narrowOk = cfg.halfW === 1 && r.status === 'intersect' && !r.inside && r.edge === 'right';
  if (cfg.halfW <= 1.5) {
    rows.push(`<div class="sample-check"><span class="${narrowOk ? 'pass' : 'fail'}">${narrowOk ? '✔ 通过' : '✘ 未通过'}</span>
      <span>右边界收在 1 格后影子应标为<b>越界</b>（实测：${r.status === 'intersect'
        ? `${r.inside ? '仍在盘内' : `越出${edgeLabel(r.edge)}`}，理论 s=${r.s.toFixed(3)}`
        : r.status}）</span></div>`);
  }
  return rows.join('');
}

function enterSample(narrow) {
  state.sampleMode = true;
  state.keyframes = SAMPLE_KEYFRAMES;
  state.t = 0;
  state.cfgs[0] = {
    id: 'A', origin: { x: -2, y: 0 }, alphaDeg: 0, betaDeg: 0, needleL: 2,
    halfW: narrow ? 1 : 3, _idx: 0,
  };
  document.getElementById('exitSample').hidden = false;
  document.getElementById('timeSlider').value = 0;
  renderAll();
}

function exitSample() {
  state.sampleMode = false;
  state.keyframes = DEFAULT_KEYFRAMES;
  state.cfgs[0] = { id: 'A', origin: { x: -2, y: 0 }, alphaDeg: 0, betaDeg: 0, needleL: 2, halfW: 3, _idx: 0 };
  state.cfgs[1] = { id: 'B', origin: { x: 2, y: 0 }, alphaDeg: 90, betaDeg: 0, needleL: 2, halfW: 3, _idx: 1 };
  document.getElementById('exitSample').hidden = true;
  renderAll();
}

// ---------- CSV 导出 ----------
function exportCsv() {
  const idx = document.getElementById('tableCfg').value === 'A' ? 0 : 1;
  const cfg = state.cfgs[idx];
  const track = buildTrack(cfg, state.keyframes, T_STEP);
  const header = 't,status,s,x,y,dx,dy,note';
  const lines = track.samples.map((smp) => {
    const r = smp.result;
    const base = [smp.t.toFixed(2), r.status,
      r.status === 'intersect' ? r.s.toFixed(4) : '',
      r.status === 'intersect' ? r.point.x.toFixed(4) : '',
      r.status === 'intersect' ? r.point.y.toFixed(4) : '',
      smp.d.x.toFixed(4), smp.d.y.toFixed(4)];
    let note = '';
    if (r.status === 'parallel' || r.status === 'back') note = GAP_REASON_TEXT[gapReason(r)];
    else if (!r.inside) note = GAP_REASON_TEXT[gapReason(r)];
    return [...base, note].join(',');
  });
  const blob = new Blob(['﻿' + [header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `影针测量_配置${cfg.id}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- 总渲染 ----------
function renderAll() {
  state.cfgs.forEach(renderScene);
  renderOverlay();
  renderTable();
  renderKeyframeButtons();
  renderLightReadout();
  if (state.sampleMode) {
    document.getElementById('sampleChecks').innerHTML = sampleChecksHtml();
  } else {
    document.getElementById('sampleChecks').innerHTML =
      '<span class="note">点击上方按钮加载试样，页面会实时显示两条验收结论。</span>';
  }
}

// ---------- 主题 ----------
function setTheme(mode) {
  document.documentElement.dataset.theme = mode;
  const btn = document.getElementById('themeBtn');
  btn.textContent = mode === 'dark' ? '☀️ 浅色' : '🌙 深色';
  try { localStorage.setItem('gnomon-theme', mode); } catch { /* 无存储权限时忽略 */ }
}

// ---------- URL 参数（课堂分享状态，也用于自动化验收） ----------
function applyUrlParams() {
  const q = new URLSearchParams(location.search);
  const num = (k) => (q.has(k) ? Number(q.get(k)) : NaN);
  if (q.get('sample') === '1') {
    enterSample(q.get('narrow') === '1');
  }
  const keys = ['alphaDeg', 'betaDeg', 'needleL', 'halfW'];
  for (const [idx, prefix] of [[0, 'A_'], [1, 'B_']]) {
    for (const k of keys) {
      const v = num(prefix + k);
      if (Number.isFinite(v)) state.cfgs[idx][k] = v;
    }
  }
  const t = num('t');
  if (Number.isFinite(t)) state.t = Math.min(T_MAX, Math.max(T_MIN, t));
  document.getElementById('timeSlider').value = state.t;
  if (q.get('overlay') === '0') {
    state.overlay = false;
    document.getElementById('overlayToggle').checked = false;
  }
  if (q.get('theme') === 'dark' || q.get('theme') === 'light') setTheme(q.get('theme'));
  if (q.get('table') === 'A' || q.get('table') === 'B') {
    document.getElementById('tableCfg').value = q.get('table');
  }
}

// ---------- 初始化 ----------
function init() {
  buildConfigCards();

  // 主题：URL 参数 > 本地记忆 > 系统偏好
  let theme = null;
  try { theme = localStorage.getItem('gnomon-theme'); } catch { /* 忽略 */ }
  if (!theme) {
    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  setTheme(theme);
  document.getElementById('themeBtn').addEventListener('click', () => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  applyUrlParams();

  const slider = document.getElementById('timeSlider');
  slider.addEventListener('input', () => setTime(parseFloat(slider.value)));
  document.getElementById('playBtn').addEventListener('click', togglePlay);
  document.getElementById('tableCfg').addEventListener('change', renderTable);
  document.getElementById('exportCsv').addEventListener('click', exportCsv);
  document.getElementById('overlayToggle').addEventListener('change', (e) => {
    state.overlay = e.target.checked;
    renderOverlay();
  });
  document.getElementById('loadSample').addEventListener('click', () => enterSample(false));
  document.getElementById('loadSampleNarrow').addEventListener('click', () => enterSample(true));
  document.getElementById('exitSample').addEventListener('click', exitSample);

  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type === 'range') return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      if (e.shiftKey) {
        const times = state.keyframes.map((k) => k.t);
        const cur = state.t;
        const next = e.key === 'ArrowRight'
          ? times.find((x) => x > cur + 1e-9) ?? cur
          : [...times].reverse().find((x) => x < cur - 1e-9) ?? cur;
        setTime(next);
      } else {
        setTime(state.t + (e.key === 'ArrowRight' ? T_STEP : -T_STEP));
      }
    }
  });

  renderAll();
}

init();
