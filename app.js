/* ============================================================
 * 年轮对照片 · 前端控制器（原生 JS + SVG，无构建依赖）
 * 依赖 engine.js 暴露的 window.RingEngine
 * ============================================================ */
'use strict';
(function () {
  const E = window.RingEngine;
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const STORAGE_KEY = 'tree-ring-compare-v1';
  const THEME_KEY = 'tree-ring-theme';

  /* ---------------- 运行态 UI 状态（不入库） ---------------- */
  const ui = {
    view: 'circle',          // circle | strip
    tab: 'data',             // data | links | check | diff | demo
    theme: 'light',
    selectedReadingId: null,
    selectedLinkId: null,
    selectedLineId: null,
    connectMode: false,
    connectFirstId: null,
    addArmId: null,
    advisorReadingId: null,
    advisorArmId: null,
    addForm: { lineId: null, side: 1, kind: 'ring', r: '18', r0: '36', r1: '42', note: '' },
    tourStep: -1,            // 演练进度：已执行到第几步
    tourMsg: '',
    gesture: { mode: null, moved: false, justDragged: false, lineId: null, sx: 0, sy: 0 },
    tooltipTimer: null
  };

  /* ---------------- 项目数据 ---------------- */
  let state = loadStored() || E.createSample();
  let undoStack = [];
  let redoStack = [];
  let saveTimer = null;
  let toastTimer = null;

  /* ---------------- 小工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function nowTime() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  }
  function toast(msg, isError) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('error', !!isError);
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
  }
  function currentTheme() { return ui.theme; }
  function ringColor(no) { return E.ringColor(no, ui.theme); }

  function loadStored() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return E.normalizeState(data);
    } catch (err) {
      console.warn('本机存档读取失败：', err);
      return null;
    }
  }
  function setSaveStatus(mode, text) {
    const el = $('#saveStatus');
    el.classList.toggle('saving', mode === 'saving');
    el.classList.toggle('error', mode === 'error');
    $('#saveStatusText').textContent = text;
  }
  function scheduleSave() {
    setSaveStatus('saving', '保存中…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }
  function saveNow() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      setSaveStatus('saved', '已自动保存 ' + nowTime());
      return true;
    } catch (err) {
      console.warn(err);
      setSaveStatus('error', '保存失败（可导出存档）');
      return false;
    }
  }

  /* ---------------- 历史（撤销/重做） ---------------- */
  function pushUndo() {
    undoStack.push(E.clone(state));
    if (undoStack.length > 80) undoStack.shift();
    redoStack = [];
  }
  function mutate(fn) {
    pushUndo();
    fn(state);
    renderAll();
    scheduleSave();
  }
  function undo() {
    if (!undoStack.length) { toast('没有可撤销的操作'); return; }
    redoStack.push(E.clone(state));
    state = undoStack.pop();
    pruneSelection();
    renderAll();
    saveNow();
    toast('已撤销上一步');
  }
  function redo() {
    if (!redoStack.length) { toast('没有可重做的操作'); return; }
    undoStack.push(E.clone(state));
    state = redoStack.pop();
    pruneSelection();
    renderAll();
    saveNow();
    toast('已重做');
  }
  function pruneSelection() {
    if (ui.selectedReadingId && !E.getReading(state, ui.selectedReadingId)) ui.selectedReadingId = null;
    if (ui.selectedLinkId && !E.getLink(state, ui.selectedLinkId)) ui.selectedLinkId = null;
    if (ui.selectedLineId && !E.getLine(state, ui.selectedLineId)) ui.selectedLineId = null;
    if (ui.advisorReadingId && !E.getReading(state, ui.advisorReadingId)) ui.advisorReadingId = null;
    if (ui.addArmId && !E.getArm(state, ui.addArmId)) ui.addArmId = null;
  }

  /* ---------------- 选择派生 ---------------- */
  function ringMap() { return E.computeRingMap(state); }
  function activeRingNo() {
    const rm = ringMap();
    if (ui.selectedReadingId && rm[ui.selectedReadingId]) return rm[ui.selectedReadingId].ringNo;
    if (ui.selectedLinkId) {
      const l = E.getLink(state, ui.selectedLinkId);
      if (l) return (rm[l.a] && rm[l.a].ringNo) || (rm[l.b] && rm[l.b].ringNo) || null;
    }
    return null;
  }
  function selectReading(id) {
    ui.selectedReadingId = id;
    ui.selectedLinkId = null;
    const r = E.getReading(state, id);
    if (r) {
      ui.selectedLineId = r.lineId;
      if (!ui.advisorReadingId || !E.getReading(state, ui.advisorReadingId)) ui.advisorReadingId = id;
    }
    renderAll();
  }
  function selectLink(id) {
    ui.selectedLinkId = id;
    ui.selectedReadingId = null;
    const l = E.getLink(state, id);
    if (l) { const r = E.getReading(state, l.a); if (r) ui.selectedLineId = r.lineId; }
    renderAll();
  }
  function selectLine(id) {
    ui.selectedLineId = id;
    renderAll();
  }
  function clearSelection() {
    ui.selectedReadingId = null;
    ui.selectedLinkId = null;
    renderAll();
  }

  /* ============================================================
   * 圆图渲染
   * ============================================================ */
  /** 跨读数连线：轻微弯曲的弦（避免“沿圈弧”扫过其他量线上同半径的标记） */
  function linkChord(r1, r2, bowRatio) {
    const p1 = E.readingXY(state, r1), p2 = E.readingXY(state, r2);
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const b = (bowRatio == null ? 0.09 : bowRatio) * len;
    const cx = (p1.x + p2.x) / 2 + nx * b;
    const cy = (p1.y + p2.y) / 2 + ny * b;
    // 二次贝塞尔 t=0.5 处的点（徽章位置）
    const mx = 0.25 * p1.x + 0.5 * cx + 0.25 * p2.x;
    const my = 0.25 * p1.y + 0.5 * cy + 0.25 * p2.y;
    return { d: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
      mid: { x: mx, y: my } };
  }

  function linkColor(l, rm, conflictIds) {
    if (conflictIds.has(l.id)) return E.CONFLICT_COLOR;
    const rn = (rm[l.a] && rm[l.a].ringNo) || (rm[l.b] && rm[l.b].ringNo);
    return rn ? ringColor(rn) : E.CANDIDATE_AMBER;
  }

  function renderCircle() {
    const host = $('#circleView');
    const W = state.canvas.width, H = state.canvas.height;
    const rm = ringMap();
    const conflicts = E.allConflicts(state);
    const conflictIds = new Set();
    conflicts.forEach(c => c.linkIds.forEach(id => conflictIds.add(id)));
    const activeRn = activeRingNo();
    const outlinePts = E.sampleOutlinePoints(state);
    const outlineD = E.smoothClosedPath(outlinePts);
    const Rpx = state.sample.radiusMm * state.sample.pxPerMm;
    const dark = ui.theme === 'dark';
    const diskC1 = dark ? '#352d1f' : '#f6ecd7';
    const diskC2 = dark ? '#241e14' : '#e6d3ad';

    let h = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="年轮圆图">
<defs>
  <clipPath id="diskClip"><path d="${outlineD}"/></clipPath>
  <radialGradient id="diskGrad" cx="48%" cy="44%" r="62%">
    <stop offset="0%" stop-color="${diskC1}"/><stop offset="100%" stop-color="${diskC2}"/>
  </radialGradient>
</defs>
<rect class="svg-bg" x="0" y="0" width="${W}" height="${H}" data-bg="circle"/>
<path d="${outlineD}" fill="url(#diskGrad)"/>
<g clip-path="url(#diskClip)">`;

    // 量线（穿过中心的完整弦）
    state.lines.forEach(line => {
      const arm = E.getArm(state, E.armId(line.id, 1));
      const dx = arm.dir.x * Rpx, dy = arm.dir.y * Rpx;
      const sel = ui.selectedLineId === line.id;
      h += `<line x1="${(state.center.x - dx).toFixed(1)}" y1="${(state.center.y - dy).toFixed(1)}"
        x2="${(state.center.x + dx).toFixed(1)}" y2="${(state.center.y + dy).toFixed(1)}"
        class="transect-line ${sel ? 'selected' : ''}"/>`;
      h += `<line x1="${(state.center.x - dx).toFixed(1)}" y1="${(state.center.y - dy).toFixed(1)}"
        x2="${(state.center.x + dx).toFixed(1)}" y2="${(state.center.y + dy).toFixed(1)}"
        class="transect-hit" data-line-id="${line.id}" data-tip="量线「${esc(line.name)}」：角度 ${Math.round(arm.angle)}°，点击选中，端部圆点可拖动旋转"/>`;
    });
    h += `</g><path d="${outlineD}" class="disk-edge"/>`;

    // 量线名称 / 角度标签 + 旋转手柄（在样片外）
    state.lines.forEach(line => {
      const arm = E.getArm(state, E.armId(line.id, 1));
      const lx = state.center.x + arm.dir.x * (Rpx + 30);
      const ly = state.center.y + arm.dir.y * (Rpx + 30);
      const anchor = arm.dir.x > 0.3 ? 'start' : arm.dir.x < -0.3 ? 'end' : 'middle';
      const hx = state.center.x + arm.dir.x * (Rpx + 12);
      const hy = state.center.y + arm.dir.y * (Rpx + 12);
      h += `<g data-line-id="${line.id}">
        <text class="transect-label" x="${lx.toFixed(1)}" y="${(ly - 6).toFixed(1)}" text-anchor="${anchor}">${esc(line.name)}</text>
        <text class="transect-angle" x="${lx.toFixed(1)}" y="${(ly + 12).toFixed(1)}" text-anchor="${anchor}">正向 ${Math.round(arm.angle)}° · 反向 ${Math.round((arm.angle + 180) % 360)}°</text>
      </g>
      <g class="angle-handle" data-drag="angle" data-line-id="${line.id}" transform="translate(${hx.toFixed(1)},${hy.toFixed(1)})" data-tip="拖动旋转量线「${esc(line.name)}」">
        <circle class="handle-hit" r="17"/><circle r="7"/>
      </g>`;
    });

    // 跨线配对连线
    state.links.forEach(l => {
      const a = E.getReading(state, l.a), b = E.getReading(state, l.b);
      if (!a || !b) return;
      const chord = linkChord(a, b);
      const d = chord.d;
      const conflict = conflictIds.has(l.id);
      const color = linkColor(l, rm, conflictIds);
      const rn = (rm[l.a] && rm[l.a].ringNo) || (rm[l.b] && rm[l.b].ringNo);
      const mid = chord.mid;
      const cls = ['link-path', l.status === 'candidate' ? 'candidate' : '', conflict ? 'conflict' : '']
        .filter(Boolean).join(' ');
      const groupCls = ['link-group', ui.selectedLinkId === l.id ? 'selected' : '',
        activeRn && rn === activeRn ? 'ring-active' : ''].filter(Boolean).join(' ');
      const icon = conflict ? '!' : l.status === 'confirmed' ? '✓' : '?';
      const badgeCls = conflict ? 'badge-x' : l.status === 'confirmed' ? 'badge-ok' : 'badge-q';
      const tip = `配对：${E.readingShort(state, a)} ↔ ${E.readingShort(state, b)}｜${l.status === 'confirmed' ? '已确认（硬锚点）' : '候选·未判定'}${conflict ? '｜圈序冲突' : ''}${l.note ? '\n' + l.note : ''}`;
      // 密集区默认不画状态徽章（线型/颜色已表达）；选中或冲突时显示
      const showBadge = conflict || ui.selectedLinkId === l.id;
      const badge = showBadge ? `<g class="link-badge" data-link-id="${l.id}" transform="translate(${mid.x.toFixed(1)},${mid.y.toFixed(1)})">
          <circle r="9.5" class="${badgeCls}"/><text y="0.5" style="font-size:11px">${icon}</text>
        </g>` : '';
      h += `<g class="${groupCls}" data-link-id="${l.id}" data-tip="${esc(tip)}">
        <path d="${d}" class="${cls}" style="stroke:${color}"/>
        <path d="${d}" class="link-hit" data-link-id="${l.id}"/>
        ${badge}
      </g>`;
    });

    // 读数标记
    state.readings.forEach(r => { h += circleReadingMarker(r, rm, activeRn); });

    // 中心髓心
    h += `<g class="center-group" data-drag="center" data-tip="中心点（髓心）：拖动可移动，所有距离按此点计算">
      <circle class="center-hit" cx="${state.center.x}" cy="${state.center.y}" r="22"/>
      <line class="center-cross" x1="${state.center.x - 15}" y1="${state.center.y}" x2="${state.center.x + 15}" y2="${state.center.y}"/>
      <line class="center-cross" x1="${state.center.x}" y1="${state.center.y - 15}" x2="${state.center.x}" y2="${state.center.y + 15}"/>
      <circle class="center-dot" cx="${state.center.x}" cy="${state.center.y}" r="5.5"/>
      <text class="center-label" x="${state.center.x + 18}" y="${state.center.y - 14}">髓心</text>
    </g>`;

    // 比例尺（右下角，避开左下圈例）
    const barLen = 10 * state.sample.pxPerMm;
    h += `<g class="scale-bar" transform="translate(${W - 28 - barLen},${H - 28})">
      <line x1="0" y1="0" x2="${barLen}" y2="0" style="stroke:var(--ink-3)" stroke-width="2"/>
      <line x1="0" y1="-5" x2="0" y2="5" style="stroke:var(--ink-3)" stroke-width="2"/>
      <line x1="${barLen}" y1="-5" x2="${barLen}" y2="5" style="stroke:var(--ink-3)" stroke-width="2"/>
      <text class="scale-bar-text" x="${barLen / 2}" y="18" text-anchor="middle">10 mm</text>
    </g>`;

    // 加点模式幽灵标记
    h += `<g id="addGhost" class="add-ghost" style="display:none">
      <circle r="10"/><text y="-18" id="addGhostText">点击放置</text></g>`;

    h += `</svg>`;
    host.innerHTML = h;
  }

  function circleReadingMarker(r, rm, activeRn) {
    const xy = E.readingXY(state, r);
    const arm = E.getArm(state, E.armIdOfReading(r));
    const info = rm[r.id];
    const rn = info ? info.ringNo : (r.kind === 'missing' ? Number(r.expectRing) || null : null);
    const color = rn ? ringColor(rn) : (r.kind === 'missing' ? E.CANDIDATE_AMBER : E.UNASSIGNED_GRAY);
    const selected = ui.selectedReadingId === r.id;
    const peer = !selected && activeRn && rn === activeRn;
    const connectFirst = ui.connectFirstId === r.id;
    const cls = ['reading-marker', selected ? 'selected' : '', peer ? 'ring-peer' : '',
      connectFirst ? 'connect-first' : ''].filter(Boolean).join(' ');
    const tip = E.readingLabel(state, r) + (r.note ? '\n备注：' + r.note : '');
    const nx = -arm.dir.y, ny = arm.dir.x; // 垂直于量线的法向

    let inner = `<circle class="hit" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="18"/>`;

    if (r.kind === 'range') {
      const p0 = E.radiusXY(state, E.armIdOfReading(r), r.r0);
      const p1 = E.radiusXY(state, E.armIdOfReading(r), r.r1);
      const tx = arm.dir.x * 7, ty = arm.dir.y * 7;
      inner += `<line class="range-band" x1="${p0.x.toFixed(1)}" y1="${p0.y.toFixed(1)}" x2="${p1.x.toFixed(1)}" y2="${p1.y.toFixed(1)}" style="stroke:${color}"/>`;
      inner += `<line class="range-edge" x1="${(p0.x - tx).toFixed(1)}" y1="${(p0.y - ty).toFixed(1)}" x2="${(p0.x + tx).toFixed(1)}" y2="${(p0.y + ty).toFixed(1)}" style="stroke:${color}"/>`;
      inner += `<line class="range-edge" x1="${(p1.x - tx).toFixed(1)}" y1="${(p1.y - ty).toFixed(1)}" x2="${(p1.x + tx).toFixed(1)}" y2="${(p1.y + ty).toFixed(1)}" style="stroke:${color}"/>`;
      inner += `<circle class="halo" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="12" style="stroke:${color}"/>`;
      inner += `<circle cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="3" fill="${color}"/>`;
      inner += ringBadgeSVG(rn, color, xy.x + nx * 20, xy.y + ny * 20, 9.5);
    } else if (r.kind === 'missing') {
      inner += `<circle class="halo" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="12" style="stroke:${E.CANDIDATE_AMBER}"/>`;
      inner += `<path class="miss-diamond" d="M ${xy.x} ${xy.y - 9} L ${xy.x + 9} ${xy.y} L ${xy.x} ${xy.y + 9} L ${xy.x - 9} ${xy.y} Z"/>`;
      inner += `<text class="miss-label" x="${(xy.x + nx * 17).toFixed(1)}" y="${(xy.y + ny * 17 + 4).toFixed(1)}" text-anchor="middle">缺${r.expectRing || '?'}</text>`;
    } else if (rn) {
      inner += `<circle class="halo" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="12" style="stroke:${color}"/>`;
      inner += `<circle class="dot-ring" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="9.5" style="fill:${color};stroke:var(--surface)"/>`;
      inner += `<text class="ring-label" x="${xy.x.toFixed(1)}" y="${(xy.y + 0.5).toFixed(1)}" fill="#fff" style="font-size:11.5px">${rn}</text>`;
    } else {
      inner += `<circle class="halo" cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="12" style="stroke:${E.CANDIDATE_AMBER}"/>`;
      inner += `<circle cx="${xy.x.toFixed(1)}" cy="${xy.y.toFixed(1)}" r="9.5" style="fill:var(--surface);stroke:${E.CANDIDATE_AMBER};stroke-width:2.2;stroke-dasharray:3 2"/>`;
      inner += `<text class="ring-label unassigned-q" x="${xy.x.toFixed(1)}" y="${(xy.y + 0.5).toFixed(1)}" style="font-size:12px">?</text>`;
    }
    return `<g class="${cls}" data-reading-id="${r.id}" data-tip="${esc(tip)}">${inner}</g>`;
  }

  function ringBadgeSVG(no, color, x, y, rr) {
    if (no) {
      return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        <circle class="ring-label-bg" r="${rr}" style="fill:${color}"/>
        <text class="ring-label" y="0.5" fill="#fff" style="font-size:${rr * 1.15}px">${no}</text></g>`;
    }
    return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
      <circle r="${rr - 1}" style="fill:var(--surface);stroke:${E.CANDIDATE_AMBER};stroke-width:1.8;stroke-dasharray:3 2"/>
      <text class="ring-label unassigned-q" y="0.5" style="font-size:${rr + 2}px">?</text></g>`;
  }

  /* ============================================================
   * 横排对照图渲染
   * ============================================================ */
  function renderStrip() {
    const host = $('#stripView');
    const arms = E.allArms(state);
    const rm = ringMap();
    const conflicts = E.allConflicts(state);
    const conflictIds = new Set();
    conflicts.forEach(c => c.linkIds.forEach(id => conflictIds.add(id)));
    const activeRn = activeRingNo();

    const W = 1040, X0 = 190, X1 = 1006, ROW_H = 106, TOP = 72;
    let maxR = state.sample.radiusMm;
    state.readings.forEach(r => { maxR = Math.max(maxR, E.outerR(r) + 3); });
    const domain = Math.ceil(maxR / 5) * 5;
    const xOf = r => X0 + (r / domain) * (X1 - X0);
    const yOfRow = i => TOP + i * ROW_H + 46;
    const armRow = {};
    arms.forEach((a, i) => { armRow[a.id] = i; });
    const H = TOP + arms.length * ROW_H + 22;

    let h = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="各量线横排对照图">
<rect class="svg-bg" x="0" y="0" width="${W}" height="${H}"/>
<text x="22" y="20" class="strip-row-sublabel" style="font-size:12px">横轴：距髓心距离（mm）· 各臂共用同一刻度 · 反向臂也按自中心向外排列，半径方向一一对应</text>`;

    // 网格与刻度
    for (let v = 0; v <= domain; v += 5) {
      const x = xOf(v);
      h += `<line class="strip-grid ${v % 10 === 0 ? 'major' : ''}" x1="${x.toFixed(1)}" y1="54" x2="${x.toFixed(1)}" y2="${H - 12}"/>`;
      h += `<text class="strip-tick-label" x="${x.toFixed(1)}" y="46" text-anchor="middle">${v}</text>`;
    }

    // 行背景、轴、标签
    arms.forEach((arm, i) => {
      const cy = yOfRow(i);
      const yTop = TOP + i * ROW_H;
      const line = arm.line;
      const selLine = ui.selectedLineId === line.id;
      h += `<rect class="strip-row-bg ${selLine ? 'selected-line' : ''}" x="10" y="${yTop + 4}" width="${W - 20}" height="${ROW_H - 10}" rx="10" data-line-id="${line.id}"/>`;
      h += `<line class="strip-axis" x1="${X0}" y1="${cy}" x2="${X1}" y2="${cy}"/>`;
      for (let v = 0; v <= domain; v += 5) {
        const x = xOf(v);
        h += `<line class="strip-tick" x1="${x.toFixed(1)}" y1="${cy - 4}" x2="${x.toFixed(1)}" y2="${cy + 4}"/>`;
      }
      const refTag = state.referenceArmId === arm.id ? ' · 基准圈序' : '';
      h += `<text class="strip-row-label" x="22" y="${cy - 8}" data-line-id="${line.id}">${esc(line.name)}${arm.side < 0 ? '（反）' : '（正）'}</text>`;
      h += `<text class="strip-row-sublabel" x="22" y="${cy + 12}" data-line-id="${line.id}">${arm.side > 0 ? '正向臂' : '反向臂'} ${Math.round(arm.angle)}°${refTag}</text>`;
    });

    // 跨线连线（横排曲线）
    state.links.forEach(l => {
      const a = E.getReading(state, l.a), b = E.getReading(state, l.b);
      if (!a || !b) return;
      const ia = armRow[E.armIdOfReading(a)], ib = armRow[E.armIdOfReading(b)];
      if (ia == null || ib == null) return;
      const x1 = xOf(E.midR(a)), y1 = yOfRow(ia);
      const x2 = xOf(E.midR(b)), y2 = yOfRow(ib);
      const my = (y1 + y2) / 2;
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      const conflict = conflictIds.has(l.id);
      const color = linkColor(l, rm, conflictIds);
      const rn = (rm[l.a] && rm[l.a].ringNo) || (rm[l.b] && rm[l.b].ringNo);
      const cls = ['strip-connector', l.status === 'candidate' ? 'candidate' : '', conflict ? 'conflict' : '']
        .filter(Boolean).join(' ');
      const icon = conflict ? '!' : l.status === 'confirmed' ? '✓' : '?';
      const badgeCls = conflict ? 'badge-x' : l.status === 'confirmed' ? 'badge-ok' : 'badge-q';
      const tip = `配对：${E.readingShort(state, a)} ↔ ${E.readingShort(state, b)}｜${l.status === 'confirmed' ? '已确认' : '候选未判定'}${conflict ? '｜圈序冲突' : ''}`;
      // 横排图行密集：常态不画中点徽章（状态由线型/颜色表达）；选中或冲突时显示
      const showBadge = conflict || ui.selectedLinkId === l.id;
      const badge = showBadge ? `<g class="link-badge" data-link-id="${l.id}" transform="translate(${((x1 + x2) / 2).toFixed(1)},${my.toFixed(1)})">
          <circle r="9" class="${badgeCls}"/><text y="0.5" style="font-size:11px">${icon}</text>
        </g>` : '';
      h += `<g data-link-id="${l.id}" data-tip="${esc(tip)}" class="${ui.selectedLinkId === l.id ? 'selected' : ''} ${activeRn && rn === activeRn ? 'ring-active' : ''}">
        <path d="${d}" class="${cls}" style="stroke:${color}"/>
        <path d="${d}" class="strip-connector-hit" data-link-id="${l.id}"/>
        ${badge}</g>`;
    });

    // 读数标记
    arms.forEach((arm, i) => {
      const cy = yOfRow(i);
      E.readingsOnArm(state, arm.id).forEach(r => { h += stripReadingMarker(r, xOf, cy, rm, activeRn); });
    });

    h += `</svg>`;
    host.innerHTML = h;
  }

  function stripReadingMarker(r, xOf, cy, rm, activeRn) {
    const x = xOf(E.midR(r));
    const info = rm[r.id];
    const rn = info ? info.ringNo : (r.kind === 'missing' ? Number(r.expectRing) || null : null);
    const color = rn ? ringColor(rn) : (r.kind === 'missing' ? E.CANDIDATE_AMBER : E.UNASSIGNED_GRAY);
    const selected = ui.selectedReadingId === r.id;
    const peer = !selected && activeRn && rn === activeRn;
    const cls = ['reading-marker', selected ? 'selected' : '', peer ? 'ring-peer' : '',
      ui.connectFirstId === r.id ? 'connect-first' : ''].filter(Boolean).join(' ');
    const tip = E.readingLabel(state, r) + (r.note ? '\n备注：' + r.note : '');
    const distText = r.kind === 'range' ? `${r.r0}–${r.r1}` : String(r.r);

    let inner = `<circle class="hit" cx="${x.toFixed(1)}" cy="${cy}" r="15"/>`;
    if (r.kind === 'range') {
      const x0 = xOf(r.r0), x1 = xOf(r.r1);
      inner += `<line class="range-band" x1="${x0.toFixed(1)}" y1="${cy}" x2="${x1.toFixed(1)}" y2="${cy}" style="stroke:${color}"/>`;
      inner += `<line class="range-edge" x1="${x0.toFixed(1)}" y1="${cy - 7}" x2="${x0.toFixed(1)}" y2="${cy + 7}" style="stroke:${color}"/>`;
      inner += `<line class="range-edge" x1="${x1.toFixed(1)}" y1="${cy - 7}" x2="${x1.toFixed(1)}" y2="${cy + 7}" style="stroke:${color}"/>`;
      inner += `<circle class="halo" cx="${x.toFixed(1)}" cy="${cy}" r="11" style="stroke:${color}"/>`;
      inner += ringBadgeSVG(rn, color, x, cy - 20, 8.5);
    } else if (r.kind === 'missing') {
      inner += `<circle class="halo" cx="${x.toFixed(1)}" cy="${cy}" r="11" style="stroke:${E.CANDIDATE_AMBER}"/>`;
      inner += `<path class="miss-diamond" d="M ${x} ${cy - 8} L ${x + 8} ${cy} L ${x} ${cy + 8} L ${x - 8} ${cy} Z"/>`;
      inner += `<text class="miss-label" x="${x.toFixed(1)}" y="${cy - 15}" text-anchor="middle">缺${r.expectRing || '?'}</text>`;
    } else if (rn) {
      inner += `<circle class="halo" cx="${x.toFixed(1)}" cy="${cy}" r="11" style="stroke:${color}"/>`;
      inner += `<circle class="dot-ring" cx="${x.toFixed(1)}" cy="${cy}" r="8.5" style="fill:${color};stroke:var(--surface)"/>`;
      inner += `<text class="ring-label" x="${x.toFixed(1)}" y="${(cy + 0.5).toFixed(1)}" fill="#fff" style="font-size:10.5px">${rn}</text>`;
    } else {
      inner += `<circle class="halo" cx="${x.toFixed(1)}" cy="${cy}" r="11" style="stroke:${E.CANDIDATE_AMBER}"/>`;
      inner += `<circle cx="${x.toFixed(1)}" cy="${cy}" r="8.5" style="fill:var(--surface);stroke:${E.CANDIDATE_AMBER};stroke-width:2;stroke-dasharray:3 2"/>`;
      inner += `<text class="ring-label unassigned-q" x="${x.toFixed(1)}" y="${(cy + 0.5).toFixed(1)}" style="font-size:11px">?</text>`;
    }
    inner += `<text class="dist-label" x="${x.toFixed(1)}" y="${cy + 22}" text-anchor="middle">${esc(distText)}</text>`;
    return `<g class="${cls}" data-reading-id="${r.id}" data-tip="${esc(tip)}">${inner}</g>`;
  }

  /* ============================================================
   * 圈例浮层
   * ============================================================ */
  function renderLegend() {
    const el = $('#ringLegend');
    const slots = E.refSlots(state);
    const activeRn = activeRingNo();
    const refArm = E.referenceArm(state);
    const ringChips = slots.map(s => {
      const c = ringColor(s.ringNo);
      return `<button class="lg-ring ${activeRn === s.ringNo ? 'active' : ''}" data-action="legend-ring" data-ring="${s.ringNo}" title="在两图中选中第 ${s.ringNo} 圈">
        <span class="ring-chip" style="background:${c}">${s.ringNo}</span>第${s.ringNo}圈</button>`;
    }).join('');
    el.innerHTML = `<div class="lg-title">年轮圈例（按髓心向外编号）</div>
      <div class="lg-rings">${ringChips || '<span class="small muted">暂无圈槽</span>'}</div>
      <div class="lg-enc">
        <span class="sw solid"></span><span>已确认配对（实线，选中显示 ✓）</span>
        <span class="sw dash"></span><span>候选 / 未判定连线（虚线，选中显示 ?）</span>
        <span class="sw conf"></span><span>圈序冲突（红色闪烁 + !，标记保留）</span>
        <span class="sw diamond"></span><span>缺线标记　<span style="color:var(--ink-3)">▬ 范围读数</span></span>
      </div>
      <div class="lg-note">连线颜色 = 所属圈色；点击圈号或读数可在圆图 / 横排图联动选中同一圈${refArm ? '；圈号以基准线（' + esc(refArm.line.name) + '）槽位为准' : ''}。</div>`;
  }

  /* ============================================================
   * 右侧面板
   * ============================================================ */
  function renderPanel() {
    const body = $('#panelBody');
    if (ui.tab === 'data') body.innerHTML = panelData();
    else if (ui.tab === 'links') body.innerHTML = panelLinks();
    else if (ui.tab === 'check') body.innerHTML = panelCheckShell();
    else if (ui.tab === 'diff') body.innerHTML = panelDiff();
    else body.innerHTML = panelDemo();
    if (ui.tab === 'check') renderCheckResults();
    syncPanelTabs();
    updateBadges();
  }

  function kindName(k) { return k === 'ring' ? '圈读数' : k === 'missing' ? '缺线' : '范围'; }

  function ringBadgeHTML(r, rm) {
    const info = rm[r.id];
    const rn = info ? info.ringNo : (r.kind === 'missing' ? Number(r.expectRing) || null : null);
    if (rn) return `<span class="ring-chip" style="background:${ringColor(rn)}">${r.kind === 'missing' ? '缺' + rn : rn}</span>`;
    return `<span class="ring-chip muted">?</span>`;
  }

  function panelData() {
    const f = ui.addForm;
    if (!f.lineId || !E.getLine(state, f.lineId)) f.lineId = state.lines[0] ? state.lines[0].id : null;
    const lineOpts = state.lines.map(l =>
      `<option value="${l.id}" ${f.lineId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
    let h = `<div class="card accent">
      <h3>＋ 录入读数</h3>
      <div class="form-row">
        <label class="field"><span>量线</span><select data-form="lineId">${lineOpts}</select></label>
        <label class="field"><span>方向臂（半径方向）</span>
          <select data-form="side">
            <option value="1" ${Number(f.side) === 1 ? 'selected' : ''}>正向臂（量线角度）</option>
            <option value="-1" ${Number(f.side) === -1 ? 'selected' : ''}>反向臂（对侧 180°）</option>
          </select></label>
      </div>
      <label class="field"><span>读数类型</span>
        <select data-form="kind">
          <option value="ring" ${f.kind === 'ring' ? 'selected' : ''}>圈读数（一道笔画 + 距离）</option>
          <option value="missing" ${f.kind === 'missing' ? 'selected' : ''}>缺线 / 缺圈标记（本线无读数）</option>
          <option value="range" ${f.kind === 'range' ? 'selected' : ''}>范围（模糊带，填起止）</option>
        </select></label>`;
    if (f.kind === 'range') {
      h += `<div class="form-row">
        <label class="field"><span>内端距离 r₀ (mm)</span><input type="number" step="0.5" data-form="r0" value="${esc(f.r0)}"></label>
        <label class="field"><span>外端距离 r₁ (mm)</span><input type="number" step="0.5" data-form="r1" value="${esc(f.r1)}"></label></div>`;
    } else {
      h += `<label class="field"><span>${f.kind === 'missing' ? '缺圈的估计位置距离 r (mm，可留空后改)' : '从中心向外的距离 r (mm)'}</span>
        <input type="number" step="0.5" min="0" data-form="r" value="${esc(f.r)}"></label>`;
      if (f.kind === 'missing') {
        h += `<label class="field"><span>对应圈号（人工编号，如 1）</span><input type="number" step="1" min="1" data-form="expectRing" value="${esc(f.expectRing || '')}" placeholder="例如 1"></label>`;
      }
    }
    h += `<label class="field"><span>备注</span><input type="text" data-form="note" value="${esc(f.note)}" placeholder="例如：靠里细笔，可能属 1 或 2"></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn primary sm" data-action="add-reading-form">添加读数</button>
        <button class="btn sm" data-action="start-add-point">在圆图上点选位置</button>
      </div>
      <p class="card-sub" style="margin:8px 0 0">距离从髓心沿臂向外计数；反向臂在横排图中仍按同一径向轴排列，编号不会因方向翻转。</p>
    </div>`;

    h += `<div class="card"><h3>样片与核查参数</h3>
      <div class="form-row three">
        <label class="field"><span>样片半径 mm</span><input type="number" step="1" min="20" data-setting="radiusMm" value="${state.sample.radiusMm}"></label>
        <label class="field"><span>圆图比例 px/mm</span><input type="number" step="0.5" min="2" data-setting="pxPerMm" value="${state.sample.pxPerMm}"></label>
        <label class="field"><span>合理容差 mm</span><input type="number" step="0.5" min="1" data-setting="tolMm" value="${state.settings.tolMm}"></label>
      </div>
      <button class="btn ghost sm" data-action="reset-center">髓心复位到 (450, 360)</button>
    </div>`;

    h += `<div class="section-title">量线（${state.lines.length}）</div>`;
    state.lines.forEach(l => {
      const arms = E.armsOfLine(state, l.id);
      const pills = arms.map(a => {
        const rs = E.readingsOnArm(state, a.id);
        const nr = rs.filter(r => r.kind !== 'missing').length;
        const nm = rs.filter(r => r.kind === 'missing').length;
        return `<span class="arm-pill">${a.side > 0 ? '正向' : '反向'} ${Math.round(a.angle)}°：${nr} 笔${nm ? ` · ${nm} 缺` : ''}</span>`;
      }).join('');
      h += `<div class="line-card ${ui.selectedLineId === l.id ? 'selected' : ''}">
        <div class="line-head">
          <span class="line-swatch"></span>
          <input class="line-name-input" value="${esc(l.name)}" data-line-id="${l.id}" data-field="line-name" aria-label="量线名称">
          <div class="line-angle-wrap">角度
            <input type="number" min="0" max="360" step="1" value="${l.angle}" data-line-id="${l.id}" data-field="line-angle" aria-label="量线角度">°
          </div>
        </div>
        <div class="arm-counts">${pills}</div>
        <div class="line-actions">
          <button class="btn sm" data-action="select-line" data-line-id="${l.id}">圆图定位</button>
          <button class="btn sm" data-action="add-point-for-line" data-line-id="${l.id}">图上加点</button>
          <button class="btn sm danger" data-action="delete-line" data-line-id="${l.id}">删除量线</button>
        </div>
      </div>`;
    });

    const rm = ringMap();
    h += `<div class="section-title">读数清单（${state.readings.length}，点行选中，距离可直接改）</div>`;
    state.lines.forEach(l => {
      E.armsOfLine(state, l.id).forEach(a => {
        const rs = E.readingsOnArm(state, a.id);
        h += `<div class="card" style="padding:8px 10px;margin-bottom:10px">
          <h3 style="margin-bottom:4px">${esc(l.name)} · ${a.side > 0 ? '正向臂' : '反向臂'} <span class="muted small mono">${Math.round(a.angle)}°</span>
            ${state.referenceArmId === a.id ? '<span class="status-pill st-confirmed">基准圈序</span>' : ''}</h3>`;
        if (!rs.length) h += `<p class="small muted" style="margin:4px 0">该臂暂无读数。</p>`;
        rs.forEach(r => {
          const sel = ui.selectedReadingId === r.id;
          const dotColor = rm[r.id] ? ringColor(rm[r.id].ringNo) : (r.kind === 'missing' ? E.CANDIDATE_AMBER : E.UNASSIGNED_GRAY);
          let rInput;
          if (r.kind === 'range') {
            rInput = `<input class="rr-r" type="number" step="0.5" value="${r.r0}" data-reading-id="${r.id}" data-field="r0" title="内端">
              <span class="muted">–</span>
              <input class="rr-r" type="number" step="0.5" value="${r.r1}" data-reading-id="${r.id}" data-field="r1" title="外端">`;
          } else {
            rInput = `<input class="rr-r" type="number" step="0.5" min="0" value="${r.r}" data-reading-id="${r.id}" data-field="r" aria-label="距离毫米">`;
          }
          h += `<div class="reading-row ${sel ? 'selected' : ''}" data-action="select-reading" data-reading-id="${r.id}">
            <span class="ring-dot" style="background:${dotColor}"></span>
            <div class="rr-main">
              <div class="rr-title">${ringBadgeHTML(r, rm)}<span class="rr-kind rk-${r.kind}">${kindName(r.kind)}</span>
                <span class="muted small">${esc(E.armLabel(state, a.id).split('·').slice(1).join('·').trim())}</span></div>
              ${r.note ? `<div class="rr-note">${esc(r.note)}</div>` : ''}
            </div>
            <span style="display:inline-flex;align-items:center;gap:4px">${rInput}
              <button class="btn tiny danger" data-action="delete-reading" data-reading-id="${r.id}" title="删除该读数">删</button>
            </span>
          </div>`;
        });
        h += `</div>`;
      });
    });
    return h;
  }

  function panelLinks() {
    const conflicts = E.allConflicts(state);
    const rm = ringMap();
    let h = `<div class="card accent">
      <h3>⌒ 跨线配对</h3>
      <p class="card-sub">点「连线模式」后，在圆图或横排图里依次点两个不同臂上的读数即可连线。新连线默认是<b>候选（虚线 ?）</b>；确有把握的可标为<b>已确认（实线 ✓）</b>，作为合理推算的硬锚点。</p>
      <button class="btn primary sm" data-action="toggle-connect">${ui.connectMode ? '退出连线模式' : '进入连线模式'}</button>
    </div>`;

    if (conflicts.length) {
      h += `<div class="card conflict"><h3>⚠ 圈序不可能同时正确的配对（${conflicts.length}）</h3>`;
      conflicts.forEach(c => {
        h += `<div class="check-item fail"><span class="check-icon">!</span><div class="check-body">
          <div class="check-label">${esc(c.reason)}</div>
          <div class="check-detail">涉及：${c.linkIds.map(id => esc(E.linkLabel(state, id))).join('；')}</div>
          <div class="option-actions" style="margin-top:6px">
            ${c.linkIds.map(id => `<button class="btn tiny" data-action="select-link" data-link-id="${id}">定位 ${esc(E.readingShort(state, E.getLink(state, id) && E.getReading(state, E.getLink(state, id).a)))}</button>`).join('')}
          </div></div></div>`;
      });
      h += `<p class="small" style="margin:8px 0 0">两条人工标记都保留在图上（红色闪烁）。请核查后把错误的一条转为候选或删除，系统不会自动改动人工标记。</p></div>`;
    } else {
      h += `<div class="card good"><h3>✓ 当前圈序无冲突</h3><p class="card-sub" style="margin:0">所有配对在各臂上的内→外顺序兼容。</p></div>`;
    }

    const confirmed = state.links.filter(l => l.status === 'confirmed');
    h += `<div class="card"><h3>已确认锚点（${confirmed.length}）</h3>`;
    if (!confirmed.length) h += `<p class="small muted">还没有已确认配对。</p>`;
    else h += `<ul class="anchor-list">${confirmed.map(l =>
      `<li>🔒 ${esc(E.linkLabel(state, l.id))}</li>`).join('')}</ul>`;
    h += `</div>`;

    h += `<div class="section-title">全部配对（${state.links.length}）</div>`;
    if (!state.links.length) h += `<div class="card"><p class="small muted" style="margin:0">暂无配对。</p></div>`;
    state.links.forEach(l => {
      const a = E.getReading(state, l.a), b = E.getReading(state, l.b);
      const conflict = E.isLinkConflicted(state, l.id, conflicts);
      const rn = (rm[l.a] && rm[l.a].ringNo) || (rm[l.b] && rm[l.b].ringNo);
      const color = conflict ? E.CONFLICT_COLOR : rn ? ringColor(rn) : E.CANDIDATE_AMBER;
      h += `<div class="link-row ${ui.selectedLinkId === l.id ? 'selected' : ''} ${conflict ? 'conflict' : ''}" data-action="select-link" data-link-id="${l.id}">
        <span class="ring-dot" style="background:${color}"></span>
        <div class="link-main">
          <div class="link-flow">
            <span>${esc(E.readingShort(state, a))}</span><span class="arrow">↔</span><span>${esc(E.readingShort(state, b))}</span>
            <span class="status-pill st-${l.status}">${l.status === 'confirmed' ? '已确认' : '候选未判定'}</span>
            ${conflict ? '<span class="status-pill st-conflict">冲突</span>' : ''}
          </div>
          ${l.note ? `<div class="link-note">${esc(l.note)}</div>` : ''}
        </div>
        <span style="display:flex;flex-direction:column;gap:5px">
          <button class="btn tiny ${l.status === 'confirmed' ? '' : 'primary'}" data-action="toggle-link" data-link-id="${l.id}">${l.status === 'confirmed' ? '转为候选' : '确认配对'}</button>
          <button class="btn tiny danger" data-action="delete-link" data-link-id="${l.id}">删除</button>
        </span>
      </div>`;
    });
    return h;
  }

  /* ---------------- 核查推算 ---------------- */
  function effectiveAdvisor() {
    const ringReadings = state.readings.filter(r => r.kind !== 'missing');
    let advId = ui.advisorReadingId;
    if (!advId || !E.getReading(state, advId) || E.getReading(state, advId).kind === 'missing') {
      advId = ui.selectedReadingId && E.getReading(state, ui.selectedReadingId) &&
        E.getReading(state, ui.selectedReadingId).kind !== 'missing' ? ui.selectedReadingId : null;
    }
    if (!advId) {
      const unlinked = ringReadings.find(r => !state.links.some(l => l.a === r.id || l.b === r.id));
      advId = (unlinked || ringReadings[0] || {}).id || null;
    }
    ui.advisorReadingId = advId;
    if (!ui.advisorArmId || !E.getArm(state, ui.advisorArmId)) ui.advisorArmId = state.referenceArmId;
    const x = advId ? E.getReading(state, advId) : null;
    if (x && ui.advisorArmId === E.armIdOfReading(x)) {
      const ref = state.referenceArmId && state.referenceArmId !== E.armIdOfReading(x)
        ? state.referenceArmId : E.allArms(state).find(a => a.id !== E.armIdOfReading(x)).id;
      ui.advisorArmId = ref;
    }
    return { advId, targetArm: ui.advisorArmId };
  }

  function panelCheckShell() {
    const { advId, targetArm } = effectiveAdvisor();
    const ringReadings = state.readings.filter(r => r.kind !== 'missing');
    const readingOpts = ringReadings.map(r =>
      `<option value="${r.id}" ${r.id === advId ? 'selected' : ''}>${esc(E.readingShort(state, r))} · ${r.kind === 'range' ? r.r0 + '–' + r.r1 : r.r}mm · ${esc(E.armLabel(state, E.armIdOfReading(r)))}</option>`).join('');
    const armOpts = E.allArms(state).map(a =>
      `<option value="${a.id}" ${a.id === targetArm ? 'selected' : ''}>${esc(E.armLabel(state, a.id))}${state.referenceArmId === a.id ? '（基准）' : ''}</option>`).join('');
    return `<div class="card accent">
      <h3>🔍 合理对应推算</h3>
      <p class="card-sub">指定<b>已确认配对</b>为硬锚点，在保持内→外圈序、且半径差在容差内的前提下，统计待判定读数还能对应到基准线的哪几圈。候选连线不作为硬约束。</p>
      <label class="field"><span>待判定读数</span>
        <select data-advisor-reading>${readingOpts}</select></label>
      <label class="field"><span>对照量线 / 臂</span>
        <select data-advisor-arm>${armOpts}</select></label>
      <label class="field"><span>半径容差 <b id="tolValue" class="mono">${state.settings.tolMm} mm</b>
        <input type="range" min="3" max="16" step="0.5" value="${state.settings.tolMm}" data-live-setting="tolMm"></label>
    </div>
    <div id="checkResults"></div>`;
  }

  function renderCheckResults() {
    const host = $('#checkResults');
    if (!host) return;
    const { advId, targetArm } = effectiveAdvisor();
    if (!advId) { host.innerHTML = `<div class="card"><p class="small muted">没有可推算的读数，请先在“数据”页添加。</p></div>`; return; }
    const res = E.enumerateOptions(state, advId, targetArm, state.settings.tolMm);
    const x = res.x;
    let h = `<div class="card">
      <div class="count-hero"><span class="n ${res.feasible.length === 0 ? 'zero' : ''}">${res.feasible.length}</span>
        <span>个合理对应<br><span class="small muted">${esc(E.readingShort(state, x))} → ${esc(E.armLabel(state, targetArm))}</span></span></div>
      <p class="small muted" style="margin:6px 0 0">判定：与 ${res.forced.length} 个已确认锚点的圈序不交叉，且 |半径差| ≤ ${res.tolMm}mm。</p>`;
    if (res.forced.length) {
      h += `<ul class="anchor-list">${res.forced.map(f => `<li>🔒 锚点 ${esc(E.linkLabel(state, f.linkId))}</li>`).join('')}</ul>`;
    }
    h += `</div>`;

    if (res.feasible.length) {
      h += `<div class="section-title">可采纳的对应（按半径差排序）</div>`;
      res.feasible.slice().sort((a, b) => a.delta - b.delta).forEach(o => {
        const c = ringColor(o.ringNo);
        const warn = o.existingLinks.length ?
          `<p class="tiny-text" style="color:var(--warning);margin:0 0 7px">目标圈已有 ${o.existingLinks.length} 条人工连线（${o.existingLinks.map(l => esc(E.readingShort(state, E.getReading(state, l.a === o.target.id ? l.b : l.a)))).join('、')}）；采纳后需人工裁定，原标记保留。</p>` : '';
        h += `<div class="option-card">
          <div class="option-head"><span class="ring-chip" style="background:${c}">${o.ringNo || '?'}</span>
            <b>对应 第${o.ringNo || '?'}圈 · ${esc(E.readingShort(state, o.target))}</b></div>
          <div class="option-stats">
            <span>目标距离 <b class="mono">${o.target.kind === 'range' ? o.target.r0 + '–' + o.target.r1 : o.target.r} mm</b></span>
            <span>半径差 <b class="mono">Δ${o.delta} mm</b></span>
            <span style="color:var(--good)">圈序兼容 ✓</span></div>
          ${warn}
          <div class="option-actions">
            <button class="btn primary sm" data-action="adopt-option" data-reading="${advId}" data-target="${o.target.id}" data-status="candidate">采纳 · 建候选连线</button>
            <button class="btn sm" data-action="adopt-option" data-reading="${advId}" data-target="${o.target.id}" data-status="confirmed">采纳并确认</button>
          </div></div>`;
      });
    } else {
      h += `<div class="card warn"><h3>没有合理对应</h3><p class="small" style="margin:0">该读数已被确认锚点锁定，或在当前容差 / 圈序下没有兼容目标。可放宽容差、修正距离，或检查锚点是否误判。</p></div>`;
    }

    // 排除项透明展示
    const excluded = res.options.filter(o => !o.feasible);
    if (excluded.length) {
      h += `<details class="card" style="padding:10px 12px"><summary class="small" style="cursor:pointer;font-weight:700">查看已排除目标（${excluded.length}）与原因</summary>
        <div style="margin-top:8px">${excluded.map(o => {
          const reasons = [];
          if (o.forcedToThis) reasons.push('已被确认锚点占用');
          if (!o.radiusOk) reasons.push(`半径差 ${o.delta}mm 超容差`);
          if (!o.orderOk) reasons.push('圈序交叉：' + o.orderReasons.join('；'));
          return `<div class="small" style="padding:3px 0;border-top:1px dashed var(--line)">${esc(E.readingShort(state, o.target))} → 第${o.ringNo || '?'}圈：<span style="color:var(--critical)">${esc(reasons.join('；') || '不满足条件')}</span></div>`;
        }).join('')}</div></details>`;
    }

    // DP 最优排布
    const al = E.bestAlignment(state, res.xArm, targetArm);
    const xMap = al.mapping[x.id];
    h += `<div class="card"><h3>当前最优单调排布</h3>
      <p class="card-sub">用半径差 + 留空代价做顺序对齐，已确认配对强制保留；它给出单一最优解释，上面的“合理对应”是容差内所有可行解释。</p>`;
    E.ringReadingsOnArm(state, res.xArm).forEach(r => {
      const m = al.mapping[r.id];
      const isX = r.id === x.id;
      h += `<div class="diff-arm" style="${isX ? 'background:var(--accent-soft);border-radius:7px;padding:5px 8px' : ''}">
        ${esc(E.readingShort(state, r))} <span class="muted mono">${r.kind === 'range' ? r.r0 + '–' + r.r1 : r.r}mm</span>
        → ${m ? `<span class="diff-new">第 ${m.ringNo} 圈${m.forced ? ' 🔒' : '（最优对齐）'}</span>` : '<span class="diff-old">留空 / 额外笔</span>'}
        ${isX && xMap ? ` <span class="status-pill st-${xMap.forced ? 'confirmed' : 'candidate'}">本读数最优：第${xMap.ringNo}圈</span>` : ''}
      </div>`;
    });
    const blanks = Object.keys(al.slotFilled).filter(n => !al.slotFilled[n]);
    if (blanks.length) h += `<p class="small muted" style="margin:8px 0 0">对照槽位在该臂留空（缺圈）：第 ${blanks.join('、')} 圈——外圈编号不随缺圈移动。</p>`;
    h += `</div>`;
    host.innerHTML = h;
  }

  /* ---------------- 变化比对 ---------------- */
  function endpointText(snapshot, cell) {
    if (!cell) return '<span class="muted">空（该臂此圈无读数）</span>';
    return cell.map(e => {
      const r = E.getReading(snapshot, e.id);
      const label = r ? E.readingShort(snapshot, r) : `${e.kind}@${e.r}mm`;
      return `<span class="${e.kind === 'missing' ? '' : ''}">${esc(label)} <span class="muted mono">${e.kind === 'range' ? '' : e.r}mm</span></span>`;
    }).join('；');
  }

  function panelDiff() {
    const base = state.baseline || state;
    const d = E.diffStates(base, state);
    const ringChanged = d.ringChanges.filter(c => c.type === 'ring-changed').length;
    const linkChanged = d.linkChanges.length;
    const readingChanged = d.readingChanges.length;
    let h = `<div class="card">
      <h3>↔ 修正后的对应变化</h3>
      <p class="card-sub">基线：${state.baselineAt ? new Date(state.baselineAt).toLocaleString('zh-CN') : '当前状态（未单独设基线）'}。修改量线读数 / 连线后，这里逐圈比对跨线对应；人工标记不会被自动删除。</p>
      <div class="diff-summary">
        <div class="diff-stat ${ringChanged ? 'warn' : 'good'}"><b>${ringChanged}</b><span>圈对应变化</span></div>
        <div class="diff-stat ${linkChanged ? 'warn' : ''}"><b>${linkChanged}</b><span>连线变化</span></div>
        <div class="diff-stat"><b>${readingChanged}</b><span>读数增改</span></div>
      </div>
      <div style="display:flex;gap:7px;flex-wrap:wrap">
        <button class="btn sm primary" data-action="set-baseline">将当前设为基线</button>
        <button class="btn sm" data-action="undo">↶ 撤销</button>
        <button class="btn sm" data-action="redo">重做</button>
        <button class="btn sm" data-action="demo-correction">应用示例修正（候选→第1圈）</button>
      </div>
    </div>`;

    if (!d.ringChanges.length && !d.linkChanges.length && !d.readingChanges.length) {
      h += `<div class="card good"><h3>与基线一致</h3><p class="card-sub" style="margin:0">还没有可比的变化。试试在“数据”页改一笔距离，或在“核查推算”页采纳一个对应。</p></div>`;
    }

    d.ringChanges.forEach(c => {
      const cls = c.type === 'ring-changed' ? 'changed' : c.type === 'ring-added' ? 'added' : 'removed';
      const title = c.type === 'ring-changed' ? `第 ${c.ringNo} 圈 · 跨线对应改变`
        : c.type === 'ring-added' ? `第 ${c.ringNo} 圈 · 基线后新增圈槽` : `第 ${c.ringNo} 圈 · 圈槽消失`;
      h += `<div class="diff-ring ${cls}"><div class="option-head"><span class="ring-chip" style="background:${ringColor(c.ringNo)}">${c.ringNo}</span><b>${title}</b></div>`;
      if (c.type === 'ring-changed') {
        c.armChanges.forEach(ac => {
          h += `<div class="diff-arm"><b>${esc(E.armLabel(state, ac.armId))}</b><br>
            <span class="diff-old">${endpointText(base, ac.before)}</span><span class="diff-arrow">→</span>
            <span class="diff-new">${endpointText(state, ac.after)}</span></div>`;
        });
      }
      h += `</div>`;
    });

    if (d.linkChanges.length) {
      h += `<div class="section-title">连线变化（${d.linkChanges.length}）</div><div class="card" style="padding:8px 11px">`;
      d.linkChanges.forEach(c => {
        let txt = '';
        if (c.type === 'link-added') txt = `新增配对：${esc(E.linkLabel(state, c.link.id))}（${c.link.status === 'confirmed' ? '已确认' : '候选'}）`;
        else if (c.type === 'link-removed') txt = `删除配对：${esc(E.linkLabel(base, c.link.id))}`;
        else if (c.type === 'link-status') txt = `配对状态：${esc(E.linkLabel(state, c.id))}：${c.before === 'confirmed' ? '已确认' : '候选'} → ${c.after === 'confirmed' ? '已确认' : '候选'}`;
        else txt = `配对改连：${esc(E.linkLabel(base, c.id))} → ${esc(E.linkLabel(state, c.id))}`;
        h += `<div class="small" style="padding:4px 0;border-top:1px dashed var(--line)">${txt}</div>`;
      });
      h += `</div>`;
    }

    if (d.readingChanges.length) {
      h += `<details class="card" style="padding:10px 12px"><summary class="small" style="cursor:pointer;font-weight:700">读数增改（${d.readingChanges.length}）</summary><div style="margin-top:6px">`;
      d.readingChanges.forEach(c => {
        if (c.type === 'reading-added') h += `<div class="small">＋ 新增 ${esc(E.readingLabel(state, c.reading))}</div>`;
        else if (c.type === 'reading-removed') h += `<div class="small">－ 删除 ${esc(E.readingLabel(base, c.reading))}</div>`;
        else h += `<div class="small">✎ ${esc(E.readingShort(state, E.getReading(state, c.id)))}：${c.before.r}mm → ${c.after.r}mm（${kindName(c.before.kind)}→${kindName(c.after.kind)}）</div>`;
      });
      h += `</div></details>`;
    }
    return h;
  }

  /* ---------------- 演示与验收 ---------------- */
  const TOUR_STEPS = [
    { title: '① 载入核查起点', detail: '甲线有第 1、2、3 三圈；乙线靠外两笔肉眼明确是 2、3（已画连线，第 3 圈已确认）；乙线靠里无读数，只给第 1 圈标缺。',
      run() { ui.view = 'circle'; ui.tab = 'demo'; ui.selectedLinkId = 'lk-y3'; ui.selectedReadingId = null; ui.connectMode = false; ui.addArmId = null; } },
    { title: '② 确认第 3 圈锚点', detail: 'lk-y3（甲第3圈 r41.5 ↔ 乙最外笔 r43）是 confirmed 硬锚点。后续无论怎么加候选、怎么对齐，这一圈都保持锁定、不挪编号。',
      run() { const l = E.getLink(state, 'lk-y3'); if (l) l.status = 'confirmed'; ui.selectedLinkId = 'lk-y3'; ui.selectedReadingId = null; ui.view = 'circle'; } },
    { title: '③ 加入中间候选笔', detail: '在乙线内段加入一笔 r=19.5mm（位于缺1估计位 13.5 与原“2号笔”29 之间）。它可能属于第 1 圈，也可能属于第 2 圈——这正是手画图难判定的那两小段。',
      run() { ensureCandidate(); ui.selectedReadingId = 'r-yc'; ui.selectedLinkId = null; ui.advisorReadingId = 'r-yc'; ui.advisorArmId = 'L-jia#1'; } },
    { title: '④ 看剩余合理对应', detail: '到「核查推算」页：候选对甲线有 2 个合理对应——→第1圈（Δ7.5mm）与 →第2圈（Δ7.0mm），都不违反第 3 圈锚点；第 3 圈目标被锚点占用而排除。',
      run() { ui.tab = 'check'; ui.advisorReadingId = 'r-yc'; ui.advisorArmId = 'L-jia#1'; } },
    { title: '⑤ 圆图 / 横排图切换，选中同一圈', detail: '选中乙最外笔（第 3 圈），切换到横排对照：两视图中第 3 圈都是绿色同编号高亮；反向臂共用同一径向轴。',
      run() { ui.selectedReadingId = 'r-y3'; ui.selectedLinkId = 'lk-y3'; ui.view = 'strip'; ui.tab = 'demo'; } },
    { title: '⑥ 存盘重开，未判定段可见', detail: '状态已自动写入本机浏览器存档；候选笔 r-yc 与虚线候选连线 lk-y2 在刷新重开后仍在（下方自检“序列化往返”通过）。也可用顶栏“导出存档”存成 JSON 文件。',
      run() { saveNow(); ui.tourMsg = '已写入本机存档。可点下方“保存并刷新验证”真实重开页面。'; } },
    { title: '⑦ 修正一条线，比出哪些圈对应变了', detail: '把中间候选采纳为第 1 圈（即补上乙线漏掉的第 1 圈），到「对应变化」页对比基线：只有第 1 圈的跨线对应改变，第 2、3 圈不动。',
      run() { applyDemoCorrection(true); ui.tab = 'diff'; ui.view = 'circle'; } }
  ];

  function ensureCandidate() {
    if (!E.getReading(state, 'r-yc')) {
      state.readings.push({ id: 'r-yc', lineId: 'L-yi', side: 1, kind: 'ring', r: 19.5,
        note: '核查漏量时新发现的中间细笔，可能属第 1 或第 2 圈' });
    }
  }

  function applyDemoCorrection(fromTour) {
    mutate(s => {
      if (!E.getReading(s, 'r-yc')) {
        s.readings.push({ id: 'r-yc', lineId: 'L-yi', side: 1, kind: 'ring', r: 19.5, note: '新发现的中间细笔' });
      }
      if (!s.links.some(l => (l.a === 'r-yc' && l.b === 'r-j1') || (l.a === 'r-j1' && l.b === 'r-yc'))) {
        s.links.push({ id: 'lk-yc1', a: 'r-yc', b: 'r-j1', status: 'confirmed',
          note: '示例修正：中间候选补连甲第1圈（乙线漏量补上；原“缺1”标记保留备查）' });
      }
      const ym1 = E.getReading(s, 'r-ym1');
      if (ym1) ym1.note = '原人工缺1标记保留；候选笔经核查确认为该圈实测';
    });
    ui.tab = 'diff';
    if (fromTour) ui.view = 'circle';
  }

  function panelDemo() {
    // 验收清单针对随附的内置示例数据集运行（不受当前编辑 / 演练进度影响），
    // 保证需求 5 的不变量始终可核查；当前数据的冲突与推算在对应面板实时反映。
    const checks = E.runAcceptanceChecks(E.createSample());
    const passed = checks.filter(c => c.pass).length;
    const step = ui.tourStep >= 0 && ui.tourStep < TOUR_STEPS.length ? TOUR_STEPS[ui.tourStep] : null;
    const done = ui.tourStep >= TOUR_STEPS.length;
    let dots = TOUR_STEPS.map((_, i) =>
      `<span class="tour-dot ${i < ui.tourStep ? 'done' : i === ui.tourStep ? 'current' : ''}"></span>`).join('');

    let h = `<div class="card accent story">
      <h3>📋 核查场景（需求 5 示例）</h3>
      <p>看木头样片时，同一圈纹理在一条切线露一小段、另一条切线又露一点，手画图难以判断是否同一圈。本页用人工年轮数据做对照片：</p>
      <ol>
        <li><b>甲线</b>：从中心向外数到第 1、2、3 三圈（r=12 / 26.5 / 41.5 mm）。</li>
        <li><b>乙线</b>：靠外两笔明确是 <b>2、3</b>（r=29 / 43），其中第 3 圈配对已确认；靠里无读数，只给 <b>第 1 圈标缺</b>（r≈13.5）。</li>
        <li>加入一个<b>中间候选</b>（r=19.5），它可能属于 1 或 2；推算给出 2 个合理对应，而<b>已确认的第 3 圈始终保持</b>。</li>
      </ol>
    </div>`;

    h += `<div class="card">
      <h3>🧭 引导演练</h3>
      <div class="tour-steps">${dots}</div>`;
    if (step) {
      h += `<div class="check-item pass" style="margin-bottom:8px"><span class="check-icon">▶</span><div class="check-body">
        <div class="check-label">${step.title}</div><div class="check-detail">${esc(step.detail)}</div></div></div>`;
    } else if (done) {
      h += `<div class="card good" style="margin:0 0 8px;padding:9px 11px"><b>演练完成 ✓</b><div class="small">你已经走过：候选歧义 → 锚点锁定 → 双视图同圈选中 → 存盘恢复 → 修正 diff。可回到「核查推算」亲自采纳对应。</div></div>`;
    } else {
      h += `<p class="small muted" style="margin:0 0 8px">共 7 步，每步会真实改动示例数据并反映到圆图 / 横排图 / 各面板。建议先点“从头演练”。</p>`;
    }
    h += `<div style="display:flex;gap:7px;flex-wrap:wrap">
      <button class="btn primary sm" data-action="tour-reset">${ui.tourStep >= 0 ? '从头演练' : '开始演练'}</button>
      <button class="btn sm" data-action="tour-next" ${done ? 'disabled' : ''}>下一步 →</button>
      <button class="btn ghost sm" data-action="tour-view-circle">看圆图</button>
      <button class="btn ghost sm" data-action="tour-view-strip">看横排图</button>
    </div>
    ${ui.tourMsg ? `<p class="small" style="margin:8px 0 0;color:var(--good)">${esc(ui.tourMsg)}</p>` : ''}
    </div>`;

    h += `<div class="card">
      <h3>✅ 验收自检（${passed}/${checks.length} 通过）</h3>
      <p class="card-sub">以下断言由引擎对当前数据实时计算；同样的不变量在 <code>test/engine.test.js</code> 中以 Node 测试固化。</p>
      ${checks.map(c => `<div class="check-item ${c.pass ? 'pass' : 'fail'}"><span class="check-icon">${c.pass ? '✓' : '✕'}</span>
        <div class="check-body"><div class="check-label">${esc(c.label)}</div><div class="check-detail">${esc(c.detail)}</div></div></div>`).join('')}
      <button class="btn sm" data-action="rerun-checks">重新自检</button>
    </div>`;

    h += `<div class="card warn">
      <h3>⚠ 冲突演示与存档</h3>
      <p class="card-sub">注入一对顺序相反的交叉配对，可立即看到冲突被指出、人工标记保留；也可验证存盘重开。</p>
      <div style="display:flex;gap:7px;flex-wrap:wrap">
        <button class="btn sm danger" data-action="inject-conflict">注入交叉配对</button>
        <button class="btn sm" data-action="clear-conflict">清除演示冲突</button>
        <button class="btn sm" data-action="reload-save">保存并刷新验证</button>
      </div>
      <p class="tiny-text muted" style="margin:8px 0 0">“导出存档”下载 JSON；“导入存档”可在另一台机器 / 重开后继续核查。本机自动存档使用浏览器 localStorage。</p>
    </div>`;
    return h;
  }

  /* ============================================================
   * 选中条 / 徽标 / 状态栏 / 模式横幅
   * ============================================================ */
  function renderSelectionBar() {
    const bar = $('#selectionBar');
    if (ui.connectMode) {
      const first = ui.connectFirstId ? E.getReading(state, ui.connectFirstId) : null;
      bar.innerHTML = `<span class="sel-title">⌒ 连线模式</span>
        <span class="sel-meta">${first ? '已选起点：' + esc(E.readingLabel(state, first)) + ' —— 请点击另一条量线 / 反向臂上的读数' : '请在圆图或横排图中点击第一个读数'}</span>
        <span class="sel-actions"><button class="btn sm ghost" data-action="cancel-mode">取消 (Esc)</button></span>`;
      return;
    }
    if (ui.addArmId) {
      bar.innerHTML = `<span class="sel-title">＋ 加点模式</span>
        <span class="sel-meta">目标臂：${esc(E.armLabel(state, ui.addArmId))} —— 在圆图中点击该量线附近，按投影距离添加圈读数</span>
        <span class="sel-actions"><button class="btn sm ghost" data-action="cancel-mode">取消 (Esc)</button></span>`;
      return;
    }
    const r = ui.selectedReadingId && E.getReading(state, ui.selectedReadingId);
    const l = ui.selectedLinkId && E.getLink(state, ui.selectedLinkId);
    const ln = ui.selectedLineId && E.getLine(state, ui.selectedLineId);
    if (r) {
      const rm = ringMap();
      const info = rm[r.id];
      const rn = info ? info.ringNo : (r.kind === 'missing' ? Number(r.expectRing) || null : null);
      const chip = rn ? `<span class="ring-chip" style="background:${ringColor(rn)}">${r.kind === 'missing' ? '缺' + rn : rn}</span>` : '<span class="ring-chip muted">未判定</span>';
      bar.innerHTML = `<span class="sel-title">${chip} ${esc(E.readingLabel(state, r))}</span>
        ${r.note ? `<span class="sel-meta">${esc(r.note)}</span>` : ''}
        <span class="sel-actions">
          <button class="btn sm primary" data-action="sel-check">设为核查对象</button>
          <button class="btn sm" data-action="sel-edit">在数据面板修改</button>
          <button class="btn sm danger" data-action="delete-reading" data-reading-id="${r.id}">删除</button>
        </span>`;
    } else if (l) {
      const a = E.getReading(state, l.a), b = E.getReading(state, l.b);
      const conflict = E.isLinkConflicted(state, l.id);
      bar.innerHTML = `<span class="sel-title">⌒ ${esc(E.readingShort(state, a))} ↔ ${esc(E.readingShort(state, b))}</span>
        <span class="status-pill st-${l.status}">${l.status === 'confirmed' ? '已确认' : '候选未判定'}</span>
        ${conflict ? '<span class="status-pill st-conflict">圈序冲突</span>' : ''}
        <span class="sel-actions">
          <button class="btn sm ${l.status === 'confirmed' ? '' : 'primary'}" data-action="toggle-link" data-link-id="${l.id}">${l.status === 'confirmed' ? '转为候选' : '确认配对'}</button>
          <button class="btn sm" data-action="locate-link" data-link-id="${l.id}">在圆图定位</button>
          <button class="btn sm danger" data-action="delete-link" data-link-id="${l.id}">删除</button>
        </span>`;
    } else if (ln) {
      const arm1 = E.getArm(state, E.armId(ln.id, 1));
      bar.innerHTML = `<span class="sel-title">◎ 量线「${esc(ln.name)}」</span>
        <span class="sel-meta">正向 ${Math.round(arm1.angle)}° / 反向 ${Math.round((arm1.angle + 180) % 360)}° · ${state.readings.filter(r => r.lineId === ln.id).length} 个读数标记</span>
        <span class="sel-actions">
          <button class="btn sm primary" data-action="add-point-for-line" data-line-id="${ln.id}">图上加点</button>
          <button class="btn sm" data-action="sel-edit">在数据面板编辑</button>
        </span>`;
    } else {
      bar.innerHTML = `<span class="sel-empty">未选中：在圆图 / 横排图点击读数可联动选中同一圈；点「连线模式」后依次点两笔即可建立跨线配对。</span>`;
    }
  }

  function updateBadges() {
    const conflicts = E.allConflicts(state);
    const badgeLinks = $('#badgeLinks');
    badgeLinks.textContent = conflicts.length;
    badgeLinks.classList.toggle('show', conflicts.length > 0);
    const rm = ringMap();
    const undecided = state.readings.filter(r => r.kind !== 'missing' && !rm[r.id]).length;
    const badgeCheck = $('#badgeCheck');
    badgeCheck.className = 'tab-badge tab-badge-warn' + (undecided > 0 ? ' show' : '');
    badgeCheck.textContent = undecided;
    const counts = $('#statusCounts');
    const nMiss = state.readings.filter(r => r.kind === 'missing').length;
    const nRange = state.readings.filter(r => r.kind === 'range').length;
    const nConf = state.links.filter(l => l.status === 'confirmed').length;
    counts.textContent = `量线 ${state.lines.length} · 读数 ${state.readings.length}（缺 ${nMiss} / 范围 ${nRange}）· 配对 ${state.links.length}（确认 ${nConf} / 候选 ${state.links.length - nConf}）· 冲突 ${conflicts.length}`;
  }

  function syncViewTabs() {
    $$('.seg-btn').forEach(b => {
      const on = b.dataset.view === ui.view;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#circleView').classList.toggle('active', ui.view === 'circle');
    $('#stripView').classList.toggle('active', ui.view === 'strip');
    $('#ringLegend').style.display = ui.view === 'circle' ? '' : 'none';
    $('#btnConnect').setAttribute('aria-pressed', ui.connectMode ? 'true' : 'false');
    $('#btnAddPoint').setAttribute('aria-pressed', ui.addArmId ? 'true' : 'false');
  }
  function syncPanelTabs() {
    $$('.panel-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
  }
  function updateModeBanner() {
    const banner = $('#modeBanner');
    if (ui.connectMode) {
      const first = ui.connectFirstId && E.getReading(state, ui.connectFirstId);
      banner.classList.remove('hidden');
      banner.innerHTML = `⌒ 连线模式：${first ? `已选「${esc(E.readingShort(state, first))}」，再点另一个臂上的读数` : '依次点击两个不同臂上的读数'}
        <button class="banner-cancel" data-action="cancel-mode">取消 Esc</button>`;
    } else if (ui.addArmId) {
      banner.classList.remove('hidden');
      banner.innerHTML = `＋ 加点模式：在圆图中点击「${esc(E.armLabel(state, ui.addArmId))}」附近，按投影距离放置读数
        <button class="banner-cancel" data-action="cancel-mode">取消 Esc</button>`;
    } else {
      banner.classList.add('hidden');
      banner.innerHTML = '';
    }
  }

  function renderAll() {
    pruneSelection();
    renderCircle();
    renderStrip();
    renderLegend();
    renderPanel();
    renderSelectionBar();
    syncViewTabs();
    updateModeBanner();
    updateBadges();
    syncHash();
  }

  function setView(v) {
    ui.view = v;
    syncViewTabs();
    syncHash();
  }
  function setTab(t) {
    ui.tab = t;
    renderPanel();
    syncHash();
  }
  function syncHash() {
    try { history.replaceState(null, '', `#view=${ui.view}&tab=${ui.tab}`); } catch (e) {}
  }

  /* ============================================================
   * 交互：画布点击 / 拖拽 / 提示
   * ============================================================ */
  function currentSvg() { return $(`#${ui.view === 'circle' ? 'circleView' : 'stripView'} svg`); }
  function clientToSvg(svg, e) {
    const pt = new DOMPoint(e.clientX, e.clientY);
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: e.clientX, y: e.clientY };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }

  function onCanvasClick(e) {
    if (ui.gesture.justDragged) { ui.gesture.justDragged = false; return; }
    if (e.target.closest('#modeBanner, #ringLegend, .tooltip')) return;

    const readingEl = e.target.closest('[data-reading-id]');
    const linkEl = e.target.closest('[data-link-id]');
    const lineEl = e.target.closest('[data-line-id]');

    if (ui.addArmId) {
      if (readingEl) { cancelModes(); selectReading(readingEl.dataset.readingId); return; }
      const svg = $('#circleView svg');
      if (svg && ui.view === 'circle') {
        const p = clientToSvg(svg, e);
        const proj = E.projectToArm(state, ui.addArmId, p.x, p.y);
        if (proj.tPx > 6) addReadingAtPoint(ui.addArmId, proj.rMm);
      }
      return;
    }
    if (ui.connectMode) {
      if (readingEl) handleConnectClick(readingEl.dataset.readingId);
      return;
    }
    if (readingEl) { selectReading(readingEl.dataset.readingId); return; }
    if (linkEl) { selectLink(linkEl.dataset.linkId); return; }
    if (lineEl) { selectLine(lineEl.dataset.lineId); return; }
    clearSelection();
  }

  function handleConnectClick(id) {
    if (!ui.connectFirstId) {
      ui.connectFirstId = id;
      ui.selectedReadingId = id;
      renderAll();
      return;
    }
    if (ui.connectFirstId === id) {
      ui.connectFirstId = null;
      renderAll();
      return;
    }
    const a = E.getReading(state, ui.connectFirstId);
    const b = E.getReading(state, id);
    if (!a || !b) return;
    if (E.armIdOfReading(a) === E.armIdOfReading(b)) {
      toast('两个读数在同一方向臂上，不能作为跨线配对', true);
      return;
    }
    const existing = state.links.find(l =>
      (l.a === a.id && l.b === b.id) || (l.a === b.id && l.b === a.id));
    let linkId;
    if (existing) {
      linkId = existing.id;
      toast('这两个读数之间已有配对，已选中');
    } else {
      mutate(s => { s.links.push({ id: E.uid('lk'), a: a.id, b: b.id, status: 'candidate', note: '图上连线' }); });
      linkId = state.links[state.links.length - 1].id;
    }
    ui.connectMode = false;
    ui.connectFirstId = null;
    ui.selectedLinkId = linkId;
    ui.selectedReadingId = null;
    renderAll();
    toast('已建立候选连线（虚线 ?），可在“配对”页确认');
  }

  function startAddPoint(armId) {
    ui.addArmId = armId;
    ui.connectMode = false;
    ui.connectFirstId = null;
    ui.view = 'circle';
    renderAll();
  }
  function cancelModes() {
    ui.connectMode = false;
    ui.connectFirstId = null;
    ui.addArmId = null;
    renderAll();
  }
  function addReadingAtPoint(armId, rMm) {
    const p = E.parseArmId(armId);
    const id = E.uid('r');
    const r = Math.round(clamp(rMm, 0.5, state.sample.radiusMm + 6) * 2) / 2;
    mutate(s => {
      s.readings.push({ id, lineId: p.lineId, side: p.side, kind: 'ring', r, note: '圆图点选添加' });
    });
    ui.addArmId = null;
    ui.selectedReadingId = id;
    ui.selectedLineId = p.lineId;
    ui.advisorReadingId = id;
    renderAll();
    toast(`已在 ${E.armLabel(state, armId)} 添加 r=${r}mm 圈读数`);
  }

  function onCanvasPointerDown(e) {
    const center = e.target.closest('[data-drag="center"]');
    const ang = e.target.closest('[data-drag="angle"]');
    if (!center && !ang) return;
    e.preventDefault();
    pushUndo();
    ui.gesture = { mode: center ? 'center' : 'angle', moved: false, justDragged: false,
      lineId: ang ? ang.dataset.lineId : null, sx: e.clientX, sy: e.clientY };
  }
  function onCanvasPointerMove(e) {
    moveTooltip(e);
    if (ui.addArmId && ui.view === 'circle') updateAddGhost(e);
  }
  function onGestureMove(e) {
    const g = ui.gesture;
    if (!g.mode) return;
    if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 5) g.moved = true;
    if (!g.moved) return;
    const svg = $('#circleView svg');
    if (!svg) return;
    const p = clientToSvg(svg, e);
    if (g.mode === 'center') {
      state.center.x = Math.round(p.x);
      state.center.y = Math.round(p.y);
      renderCircle();
    } else if (g.mode === 'angle') {
      const line = E.getLine(state, g.lineId);
      if (line) {
        const deg = Math.atan2(p.y - state.center.y, p.x - state.center.x) * 180 / Math.PI;
        line.angle = E.normAngle(deg);
        renderCircle();
      }
    }
  }
  function onGestureUp() {
    const g = ui.gesture;
    if (g.mode) {
      if (g.moved) { g.justDragged = true; renderAll(); scheduleSave(); }
      g.mode = null;
    }
  }
  function updateAddGhost(e) {
    const ghost = $('#addGhost');
    const svg = $('#circleView svg');
    if (!ghost || !svg) return;
    const p = clientToSvg(svg, e);
    const proj = E.projectToArm(state, ui.addArmId, p.x, p.y);
    const xy = E.radiusXY(state, ui.addArmId, proj.rMm);
    ghost.style.display = '';
    ghost.setAttribute('transform', `translate(${xy.x.toFixed(1)},${xy.y.toFixed(1)})`);
    const txt = $('#addGhostText');
    if (txt) txt.textContent = `${proj.rMm.toFixed(1)} mm · 点击放置`;
  }

  /* 提示条 */
  const tooltipEl = $('#tooltip');
  function onCanvasMouseOver(e) {
    const t = e.target.closest('[data-tip]');
    if (!t) { tooltipEl.classList.add('hidden'); return; }
    tooltipEl.textContent = t.dataset.tip;
    tooltipEl.classList.remove('hidden');
    positionTooltip(e);
  }
  function onCanvasMouseMove(e) {
    if (!tooltipEl.classList.contains('hidden')) positionTooltip(e);
  }
  function positionTooltip(e) {
    const w = tooltipEl.offsetWidth || 220;
    let x = e.clientX + 14, y = e.clientY + 16;
    if (x + w > window.innerWidth - 12) x = e.clientX - w - 12;
    if (y + tooltipEl.offsetHeight > window.innerHeight - 12) y = e.clientY - tooltipEl.offsetHeight - 12;
    tooltipEl.style.left = x + 'px';
    tooltipEl.style.top = y + 'px';
  }
  function moveTooltip(e) { onCanvasMouseMove(e); }
  function hideTooltip() { tooltipEl.classList.add('hidden'); }

  /* 键盘 */
  function onKey(e) {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName || '');
    if (e.key === 'Escape') {
      if (ui.connectMode || ui.addArmId || ui.connectFirstId) cancelModes();
      else hideTooltip();
      return;
    }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault(); redo();
    }
  }

  /* ============================================================
   * 面板事件
   * ============================================================ */
  function onPanelClick(e) {
    const el = e.target.closest('[data-action]');
    if (!el || !$('#panelBody').contains(el)) return;
    const action = el.dataset.action;
    const id = el.dataset.readingId || el.dataset.linkId || el.dataset.lineId || el.dataset.ring;

    switch (action) {
      case 'select-line': ui.selectedLineId = el.dataset.lineId; ui.view = 'circle'; renderAll(); break;
      case 'select-reading': selectReading(el.dataset.readingId); break;
      case 'select-link': selectLink(el.dataset.linkId); break;
      case 'delete-reading': deleteReading(el.dataset.readingId); break;
      case 'delete-line': deleteLine(el.dataset.lineId); break;
      case 'delete-link':
        mutate(s => { s.links = s.links.filter(l => l.id !== el.dataset.linkId); });
        if (ui.selectedLinkId === el.dataset.linkId) ui.selectedLinkId = null;
        renderAll(); toast('配对已删除（可撤销）'); break;
      case 'toggle-link': {
        const lid = el.dataset.linkId;
        mutate(s => { const l = E.getLink(s, lid); if (l) l.status = l.status === 'confirmed' ? 'candidate' : 'confirmed'; });
        break;
      }
      case 'toggle-connect':
        ui.connectMode = !ui.connectMode; ui.connectFirstId = null; ui.addArmId = null;
        renderAll(); break;
      case 'add-reading-form': addReadingFromForm(); break;
      case 'start-add-point': startAddPoint(E.armId(ui.addForm.lineId, Number(ui.addForm.side))); break;
      case 'add-point-for-line':
        ui.addForm.lineId = el.dataset.lineId; ui.addForm.side = 1;
        startAddPoint(E.armId(el.dataset.lineId, 1)); break;
      case 'reset-center':
        mutate(s => { s.center = { x: 450, y: 360 }; });
        toast('髓心已复位'); break;
      case 'adopt-option': adoptOption(el.dataset.reading, el.dataset.target, el.dataset.status); break;
      case 'set-baseline':
        state.baseline = E.clone(state);
        state.baselineAt = new Date().toISOString();
        renderAll(); saveNow(); toast('已将当前状态设为变化对比基线'); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'demo-correction': applyDemoCorrection(false); break;
      case 'tour-reset': tourReset(); break;
      case 'tour-next': tourNext(); break;
      case 'tour-view-circle': setView('circle'); break;
      case 'tour-view-strip': setView('strip'); break;
      case 'rerun-checks': renderPanel(); toast('自检已重新运行'); break;
      case 'inject-conflict': injectConflict(); break;
      case 'clear-conflict': clearConflictDemo(); break;
      case 'reload-save':
        saveNow();
        toast('存档已写入，正在刷新…');
        setTimeout(() => location.reload(), 400);
        break;
      case 'legend-ring': {
        const slot = E.refSlots(state).find(s => String(s.ringNo) === String(el.dataset.ring));
        if (slot) selectReading(slot.reading.id);
        break;
      }
      default: break;
    }
  }

  function onPanelInput(e) {
    const el = e.target;
    if (el.dataset.liveSetting === 'tolMm') {
      state.settings.tolMm = Number(el.value);
      const lab = $('#tolValue');
      if (lab) lab.textContent = el.value + ' mm';
      renderCheckResults();
      scheduleSave();
    }
  }

  function onPanelChange(e) {
    const el = e.target;
    if (el.dataset.form) {
      const key = el.dataset.form;
      ui.addForm[key] = key === 'side' ? Number(el.value) : el.value;
      if (key === 'kind') renderPanel();
      return;
    }
    if (el.dataset.advisorReading) {
      ui.advisorReadingId = el.value;
      ui.selectedReadingId = el.value;
      renderCheckResults();
      return;
    }
    if (el.dataset.advisorArm) {
      ui.advisorArmId = el.value;
      renderCheckResults();
      return;
    }
    if (el.dataset.liveSetting === 'tolMm') {
      state.settings.tolMm = Number(el.value);
      const lab = $('#tolValue');
      if (lab) lab.textContent = el.value + ' mm';
      renderCheckResults();
      scheduleSave();
      return;
    }
    if (el.dataset.setting) {
      const key = el.dataset.setting;
      const v = Number(el.value);
      if (key === 'radiusMm') mutate(s => { s.sample.radiusMm = Math.max(10, v); });
      else if (key === 'pxPerMm') mutate(s => { s.sample.pxPerMm = clamp(v, 2, 12); });
      else if (key === 'tolMm') mutate(s => { s.settings.tolMm = clamp(v, 1, 30); });
      return;
    }
    if (el.dataset.field) {
      const field = el.dataset.field;
      if (el.dataset.lineId && (field === 'line-name' || field === 'line-angle')) {
        const lid = el.dataset.lineId;
        if (field === 'line-name') mutate(s => { const l = E.getLine(s, lid); if (l) l.name = el.value.trim() || l.name; });
        else { const v = Number(el.value); if (!isNaN(v)) mutate(s => { const l = E.getLine(s, lid); if (l) l.angle = E.normAngle(v); }); }
        return;
      }
      if (el.dataset.readingId && ['r', 'r0', 'r1'].includes(field)) {
        const rid = el.dataset.readingId;
        const v = Number(el.value);
        if (isNaN(v) || v < 0) { toast('距离需为非负数字', true); renderPanel(); return; }
        mutate(s => {
          const r = E.getReading(s, rid);
          if (!r) return;
          r[field] = Math.round(v * 10) / 10;
          if (r.kind === 'range' && r.r0 >= r.r1) {
            if (field === 'r0') r.r1 = Math.round((r.r0 + 1) * 10) / 10;
            else r.r0 = Math.max(0, Math.round((r.r1 - 1) * 10) / 10);
          }
        });
        return;
      }
    }
  }

  /* ---------------- 数据动作 ---------------- */
  function addReadingFromForm() {
    const f = ui.addForm;
    if (!f.lineId) { toast('请先添加一条量线', true); return; }
    const kind = f.kind;
    const id = E.uid('r');
    const rec = { id, lineId: f.lineId, side: Number(f.side) === -1 ? -1 : 1, kind, note: f.note || '' };
    if (kind === 'range') {
      const r0 = Number(f.r0), r1 = Number(f.r1);
      if (!(r0 >= 0) || !(r1 > r0)) { toast('范围需要 0 ≤ 内端 < 外端', true); return; }
      rec.r0 = Math.round(r0 * 10) / 10; rec.r1 = Math.round(r1 * 10) / 10;
    } else {
      const r = Number(f.r);
      if (!(r > 0)) { toast('请输入有效的中心距离 r（mm）', true); return; }
      rec.r = Math.round(r * 10) / 10;
      if (kind === 'missing' && f.expectRing) rec.expectRing = Number(f.expectRing);
    }
    mutate(s => { s.readings.push(rec); });
    ui.selectedReadingId = id;
    ui.selectedLineId = rec.lineId;
    ui.advisorReadingId = id;
    renderAll();
    toast(kind === 'missing' ? '已添加缺线标记' : '已添加读数');
  }

  function deleteReading(id) {
    const r = E.getReading(state, id);
    if (!r) return;
    if (!window.confirm(`删除读数「${E.readingLabel(state, r)}」？相关配对会一并删除（可撤销）。`)) return;
    mutate(s => {
      s.readings = s.readings.filter(x => x.id !== id);
      s.links = s.links.filter(l => l.a !== id && l.b !== id);
    });
    if (ui.selectedReadingId === id) ui.selectedReadingId = null;
    if (ui.advisorReadingId === id) ui.advisorReadingId = null;
    renderAll();
    toast('读数已删除（可撤销）');
  }

  function deleteLine(id) {
    const l = E.getLine(state, id);
    if (!l) return;
    const n = state.readings.filter(r => r.lineId === id).length;
    if (!window.confirm(`删除量线「${l.name}」及其 ${n} 个读数和相关配对？（可撤销）`)) return;
    mutate(s => {
      const rids = new Set(s.readings.filter(r => r.lineId === id).map(r => r.id));
      s.readings = s.readings.filter(r => r.lineId !== id);
      s.links = s.links.filter(l => !rids.has(l.a) && !rids.has(l.b));
      s.lines = s.lines.filter(x => x.id !== id);
      if (s.referenceArmId && s.referenceArmId.indexOf(id + '#') === 0) {
        const ra = E.referenceArm(s);
        s.referenceArmId = ra ? ra.id : (s.lines[0] ? E.armId(s.lines[0].id, 1) : null);
      }
    });
    if (ui.selectedLineId === id) ui.selectedLineId = null;
    renderAll();
    toast('量线已删除（可撤销）');
  }

  function adoptOption(xId, tId, status) {
    const x = E.getReading(state, xId), t = E.getReading(state, tId);
    if (!x || !t) return;
    if (E.armIdOfReading(x) === E.armIdOfReading(t)) { toast('不能在同一臂内配对', true); return; }
    const existing = state.links.find(l =>
      (l.a === xId && l.b === tId) || (l.a === tId && l.b === xId));
    let linkId;
    if (existing) {
      mutate(s => { const l = E.getLink(s, existing.id); if (l) l.status = status; });
      linkId = existing.id;
    } else {
      mutate(s => { s.links.push({ id: E.uid('lk'), a: xId, b: tId, status, note: '核查推算采纳' }); });
      linkId = state.links[state.links.length - 1].id;
    }
    ui.selectedLinkId = linkId;
    ui.selectedReadingId = null;
    renderAll();
    toast(status === 'confirmed' ? '已采纳并确认为硬锚点' : '已采纳为候选连线（虚线，待确认）');
  }

  function injectConflict() {
    ensureCandidate();
    mutate(s => {
      if (!s.links.some(l => l.id === 't-x1'))
        s.links.push({ id: 't-x1', a: 'r-yc', b: 'r-j2', status: 'candidate', note: '演示用交叉配对 A' });
      if (!s.links.some(l => l.id === 't-x2'))
        s.links.push({ id: 't-x2', a: 'r-y2', b: 'r-j1', status: 'candidate', note: '演示用交叉配对 B' });
    });
    ui.tab = 'links';
    renderAll();
    toast('已注入一对交叉配对：红色标记即圈序冲突，人工标记保留');
  }
  function clearConflictDemo() {
    mutate(s => { s.links = s.links.filter(l => l.id !== 't-x1' && l.id !== 't-x2'); });
    toast('已清除演示冲突配对');
  }

  /* ---------------- 演练流程 ---------------- */
  function tourReset() {
    pushUndo();
    state = E.createDemoStart();
    state.baseline = E.clone(state);
    state.baselineAt = new Date().toISOString();
    undoStack = []; redoStack = [];
    ui.tourStep = 0;
    ui.tourMsg = '';
    ui.selectedReadingId = null; ui.selectedLinkId = null; ui.selectedLineId = null;
    ui.connectMode = false; ui.addArmId = null; ui.connectFirstId = null;
    ui.advisorReadingId = null; ui.advisorArmId = state.referenceArmId;
    ui.view = 'circle'; ui.tab = 'demo';
    renderAll();
    saveNow();
    toast('演练起点已载入：甲三圈 / 乙外两笔 / 缺1标记');
  }
  function tourNext() {
    if (ui.tourStep < 0) { tourReset(); return; }
    if (ui.tourStep >= TOUR_STEPS.length) return;
    pushUndo();
    const step = TOUR_STEPS[ui.tourStep];
    step.run();
    ui.tourStep += 1;
    renderAll();
    scheduleSave();
  }

  /* ---------------- 存档导入导出 / 主题 ---------------- */
  function exportArchive() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    a.href = url; a.download = `年轮对照片存档-${stamp}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('存档 JSON 已导出');
  }
  function onImportFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = E.normalizeState(JSON.parse(String(reader.result)));
        pushUndo();
        state = data;
        undoStack = []; redoStack = [];
        ui.selectedReadingId = ui.selectedLinkId = ui.selectedLineId = null;
        ui.connectMode = false; ui.addArmId = null;
        ui.advisorReadingId = null; ui.advisorArmId = state.referenceArmId;
        if (!state.baseline) { state.baseline = E.clone(state); state.baselineAt = new Date().toISOString(); }
        renderAll(); saveNow();
        toast('存档已导入：未判定段与人工标记均已恢复');
      } catch (err) {
        toast('导入失败：' + err.message, true);
      }
    };
    reader.readAsText(file);
  }
  function loadSample() {
    if (!window.confirm('载入内置示例将替换当前工作区（可先用“导出存档”备份；本次替换也可点撤销找回）。继续？')) return;
    pushUndo();
    state = E.createSample();
    ui.selectedReadingId = 'r-yc';
    ui.selectedLinkId = 'lk-y3';
    ui.selectedLineId = 'L-yi';
    ui.connectMode = false; ui.addArmId = null;
    ui.advisorReadingId = 'r-yc';
    ui.advisorArmId = 'L-jia#1';
    ui.tab = 'demo'; ui.view = 'circle'; ui.tourStep = -1; ui.tourMsg = '';
    renderAll(); saveNow();
    toast('已载入内置示例（含需求 5 的中间候选场景）');
  }
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    ui.theme = saved || (prefersDark ? 'dark' : 'light');
    document.documentElement.dataset.theme = ui.theme;
    $('#btnTheme').textContent = ui.theme === 'dark' ? '☀️' : '🌓';
  }
  function toggleTheme() {
    ui.theme = ui.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = ui.theme;
    localStorage.setItem(THEME_KEY, ui.theme);
    $('#btnTheme').textContent = ui.theme === 'dark' ? '☀️' : '🌓';
    renderAll();
  }

  /* ---------------- 选择条事件（独立容器委托） ---------------- */
  function onSelectionBarClick(e) {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    if (a === 'cancel-mode') cancelModes();
    else if (a === 'sel-check') { ui.advisorReadingId = ui.selectedReadingId; ui.tab = 'check'; renderPanel(); }
    else if (a === 'sel-edit') { ui.tab = 'data'; renderPanel(); }
    else if (a === 'delete-reading') deleteReading(el.dataset.readingId || ui.selectedReadingId);
    else if (a === 'delete-link') {
      const lid = el.dataset.linkId || ui.selectedLinkId;
      mutate(s => { s.links = s.links.filter(l => l.id !== lid); });
      ui.selectedLinkId = null; renderAll();
    } else if (a === 'toggle-link') {
      const lid = el.dataset.linkId || ui.selectedLinkId;
      mutate(s => { const l = E.getLink(s, lid); if (l) l.status = l.status === 'confirmed' ? 'candidate' : 'confirmed'; });
    } else if (a === 'locate-link') { ui.view = 'circle'; syncViewTabs(); }
    else if (a === 'add-point-for-line') {
      const lid = el.dataset.lineId || ui.selectedLineId;
      ui.addForm.lineId = lid; ui.addForm.side = 1;
      startAddPoint(E.armId(lid, 1));
    }
  }

  /* ---------------- 启动 ---------------- */
  function applyHash() {
    try {
      const p = new URLSearchParams(location.hash.replace(/^#/, ''));
      if (p.get('view') === 'strip' || p.get('view') === 'circle') ui.view = p.get('view');
      if (['data', 'links', 'check', 'diff', 'demo'].includes(p.get('tab'))) ui.tab = p.get('tab');
      if (p.get('reading') && E.getReading(state, p.get('reading'))) ui.selectedReadingId = p.get('reading');
      if (p.get('link') && E.getLink(state, p.get('link'))) ui.selectedLinkId = p.get('link');
    } catch (e) {}
  }

  function bindStatic() {
    $$('.seg-btn').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
    $('#panelTabs').addEventListener('click', e => {
      const b = e.target.closest('.panel-tab');
      if (b) setTab(b.dataset.tab);
    });
    $('#btnConnect').addEventListener('click', () => {
      ui.connectMode = !ui.connectMode; ui.connectFirstId = null; ui.addArmId = null;
      renderAll();
    });
    $('#btnAddPoint').addEventListener('click', () => {
      const arm = ui.addForm.lineId ? E.armId(ui.addForm.lineId, Number(ui.addForm.side))
        : (ui.selectedLineId ? E.armId(ui.selectedLineId, 1) : state.referenceArmId);
      startAddPoint(arm);
    });
    $('#btnUndoTop').addEventListener('click', undo);
    $('#btnSample').addEventListener('click', loadSample);
    $('#btnExport').addEventListener('click', exportArchive);
    $('#btnImport').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', onImportFile);
    $('#btnTheme').addEventListener('click', toggleTheme);
    $('#panelBody').addEventListener('click', onPanelClick);
    $('#panelBody').addEventListener('change', onPanelChange);
    $('#panelBody').addEventListener('input', onPanelInput);
    $('#ringLegend').addEventListener('click', e => {
      const b = e.target.closest('[data-action="legend-ring"]');
      if (!b) return;
      const slot = E.refSlots(state).find(s => String(s.ringNo) === String(b.dataset.ring));
      if (slot) selectReading(slot.reading.id);
    });
    $('#canvasWrap').addEventListener('click', onCanvasClick);
    $('#canvasWrap').addEventListener('pointerdown', onCanvasPointerDown);
    $('#canvasWrap').addEventListener('pointermove', onCanvasPointerMove);
    $('#canvasWrap').addEventListener('mouseover', onCanvasMouseOver);
    $('#canvasWrap').addEventListener('mousemove', onCanvasMouseMove);
    $('#canvasWrap').addEventListener('mouseout', e => { if (e.target.closest('[data-tip]')) hideTooltip(); });
    $('#modeBanner').addEventListener('click', e => {
      if (e.target.closest('[data-action="cancel-mode"]')) cancelModes();
    });
    $('#selectionBar').addEventListener('click', onSelectionBarClick);
    window.addEventListener('pointermove', onGestureMove);
    window.addEventListener('pointerup', onGestureUp);
    document.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', () => saveNow());
  }

  function init() {
    initTheme();
    if (!state.baseline) { state.baseline = E.clone(state); state.baselineAt = new Date().toISOString(); }
    if (!ui.addForm.lineId && state.lines[0]) ui.addForm.lineId = state.lines[0].id;
    ui.advisorReadingId = 'r-yc' && E.getReading(state, 'r-yc') ? 'r-yc'
      : (state.readings.find(r => r.kind !== 'missing' && !state.links.some(l => l.a === r.id || l.b === r.id)) || {}).id || null;
    ui.advisorArmId = state.referenceArmId;
    applyHash();
    bindStatic();
    renderAll();
    if (loadStored()) setSaveStatus('saved', '已恢复本机存档 · ' + nowTime());
    else setSaveStatus('saved', '内置示例 · 改动自动保存');
    // 暴露少量调试钩子，便于自动化核查
    window.__RING_APP__ = { state: () => state, ui, E, renderAll, tourNext, tourReset,
      runChecks: () => E.runAcceptanceChecks(state) };
  }

  document.readyState === 'loading'
    ? document.addEventListener('DOMContentLoaded', init)
    : init();
})();
