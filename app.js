/*
 * 水槽连通器演示 —— UI 状态、SVG 剖面图渲染与交互
 * 依赖 solver.js（window.TankSolver），无构建、无外部资源，可直接 file:// 打开。
 */
(function () {
  'use strict';

  var T = window.TankSolver;
  var stage = document.getElementById('tank-stage');
  if (!T || !stage) {
    stage.textContent = '规则引擎 solver.js 未能加载，请通过本地静态服务器或直接打开 index.html 访问。';
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  };

  /* ---------------- 状态与快照历史 ---------------- */

  var state = {
    cfg: T.defaultConfig(),
    vol: T.emptyVolumes(T.defaultConfig()),
    target: 0,        // 加水/取水的目标小室
    selectedEdge: 0,  // SVG / 隔板面板当前选中的隔板
    report: null      // 最近一笔操作的核对报告（视图模型）
  };
  var past = [];      // [{ snap:{cfg,vol}, label }]，每笔操作之前的快照
  var future = [];    // [{cfg,vol}]，重做栈
  var acceptance = null;
  var selfResult = T.selfCheck();

  function roomName(i) { return '第 ' + (i + 1) + ' 室'; }

  function snapshot() {
    return { cfg: T.cloneConfig(state.cfg), vol: state.vol.slice() };
  }
  function restore(snap) {
    state.cfg = T.cloneConfig(snap.cfg);
    state.vol = snap.vol.slice();
  }

  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { t.className = 'toast'; }, 2800);
  }
  function setFormMsg(msg, kind) {
    var el = $('form-msg');
    el.textContent = msg || '';
    el.className = 'form-msg' + (kind ? ' ' + kind : '');
  }

  // 每笔操作统一入口：先存快照（供撤回），再执行改动，最后整体渲染。
  function commit(label, fn) {
    past.push({ snap: snapshot(), label: label });
    future.length = 0;
    fn();
    renderAll();
  }

  function presentReport(label, op, ev, extra) {
    return {
      label: label,
      op: op,
      flows: ev.flows.map(function (f) {
        var ed = state.cfg.edges[f.edge] || { kind: 'wall' };
        return { edge: f.edge, dir: f.dir, amount: f.amount, kind: ed.kind, crest: ed.crest };
      }),
      overflowTotal: ev.overflowTotal,
      overflowByEdge: ev.overflowByEdge,
      topTotal: ev.topTotal,
      beforeTotal: ev.beforeTotal,
      sourceTotal: ev.sourceTotal,
      afterTotal: ev.afterTotal,
      conserved: ev.conserved,
      converged: ev.converged,
      notes: (extra && extra.notes) || []
    };
  }

  /* ---------------- 操作 ---------------- */

  function readAmount() {
    var n = parseFloat($('amount-input').value);
    return isFinite(n) && n >= 0 ? n : NaN;
  }

  function doAdd() {
    var amount = readAmount();
    if (!(amount > 0)) {
      setFormMsg('请输入大于 0 的体积。', 'error');
      toast('请输入大于 0 的体积', true);
      return;
    }
    var i = state.target;
    var label = '向 ' + roomName(i) + ' 加水 ' + T.fmt(amount) + ' 单位';
    commit(label, function () {
      var r = T.addWater(state.cfg, state.vol, i, amount);
      state.vol = r.vol;
      state.report = presentReport(label, { type: 'add', i: i, amount: amount }, r.report);
      setFormMsg('已向' + roomName(i) + '加入 ' + T.fmt(amount) + ' 单位，各室读数已重新平衡。', 'ok');
    });
  }

  function doRemove() {
    var amount = readAmount();
    if (!(amount > 0)) {
      setFormMsg('请输入大于 0 的取水量。', 'error');
      toast('请输入大于 0 的取水量', true);
      return;
    }
    var i = state.target;
    var label = '从 ' + roomName(i) + ' 取水 ' + T.fmt(amount) + ' 单位';
    commit(label, function () {
      var r = T.removeWater(state.cfg, state.vol, i, amount);
      state.vol = r.vol;
      var notes = [];
      if (r.requested > r.taken + 1e-9) {
        notes.push(roomName(i) + '当时只有 ' + T.fmt(r.taken) + ' 单位，已按现有水量取空（请求 ' +
          T.fmt(r.requested) + ' 单位）。');
      }
      state.report = presentReport(label, { type: 'remove', i: i, amount: amount }, r.report, { notes: notes });
      setFormMsg(notes[0] || ('已从' + roomName(i) + '取走 ' + T.fmt(r.taken) + ' 单位，装置已重新平衡。'),
        notes.length ? 'error' : 'ok');
    });
  }

  function applyEdgeKind(e, kind) {
    var ed = state.cfg.edges[e];
    if (!ed || (kind !== 'hole' && kind !== 'overflow' && kind !== 'wall')) return;
    var label = '将 隔板' + (e + 1) + ' 改为「' + T.KIND_LABELS[kind] + '」';
    commit(label, function () {
      ed.kind = kind;
      if (kind === 'overflow') {
        var maxC = Math.max(state.cfg.chambers[e].hmax, state.cfg.chambers[e + 1].hmax);
        var c = isFinite(ed.crest) ? ed.crest : Math.min(3, maxC);
        ed.crest = Math.min(Math.max(1, Math.round(c)), maxC);
      }
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.selectedEdge = e;
      state.report = presentReport(label, { type: 'edge', e: e, kind: kind }, r.report);
    });
    toast('隔板' + (e + 1) + '已设为' + T.KIND_LABELS[kind]);
  }

  function applyEdgeCrest(e, crest) {
    var ed = state.cfg.edges[e];
    if (!ed || ed.kind !== 'overflow') return;
    var maxC = Math.max(state.cfg.chambers[e].hmax, state.cfg.chambers[e + 1].hmax);
    var c = Math.round(crest);
    if (!isFinite(c) || c < 1) c = 1;
    c = Math.min(c, maxC);
    var label = '设定 隔板' + (e + 1) + ' 溢流线为 ' + c + ' 格';
    commit(label, function () {
      ed.crest = c;
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.selectedEdge = e;
      state.report = presentReport(label, { type: 'crest', e: e, crest: c }, r.report);
    });
  }

  function applyChamberPatch(i, patch) {
    var ch = state.cfg.chambers[i];
    if (!ch) return;
    var parts = [];
    if (patch.w != null) { ch.w = patch.w; parts.push('宽度 ' + ch.w); }
    if (patch.hmax != null) { ch.hmax = patch.hmax; parts.push('最高刻度 ' + ch.hmax + ' 格'); }
    if (!parts.length) return;
    var label = '修改 ' + roomName(i) + '：' + parts.join('、');
    commit(label, function () {
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.target = Math.min(state.target, state.cfg.chambers.length - 1);
      state.report = presentReport(label, { type: 'chamber', i: i }, r.report);
    });
  }

  function addChamber() {
    if (state.cfg.chambers.length >= 8) { toast('最多支持 8 个小室', true); return; }
    var label = '添加一个小室（宽 1、最高 8 格，以底孔接入）';
    commit(label, function () {
      state.cfg.chambers.push({ w: 1, hmax: 8 });
      state.cfg.edges.push({ kind: 'hole' });
      state.vol.push(0);
      state.target = state.cfg.chambers.length - 1;
      state.selectedEdge = state.cfg.edges.length - 1;
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.report = presentReport(label, { type: 'addChamber' }, r.report);
    });
    toast('已添加小室');
  }

  function removeChamber(i) {
    var n = state.cfg.chambers.length;
    if (n <= 2) { toast('至少保留 2 个小室', true); return; }
    var label = '删除 ' + roomName(i) + '（其水量一并移除，可撤回）';
    commit(label, function () {
      state.cfg.chambers.splice(i, 1);
      state.vol.splice(i, 1);
      // 删室时移除其右侧隔板；删除末室时移除最后一道（左侧）隔板。
      var edgeToRemove = Math.min(i, state.cfg.edges.length - 1);
      state.cfg.edges.splice(edgeToRemove, 1);
      state.target = Math.min(state.target, state.cfg.chambers.length - 1);
      state.selectedEdge = Math.min(state.selectedEdge, state.cfg.edges.length - 1);
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.report = presentReport(label, { type: 'removeChamber', i: i }, r.report);
    });
    toast('已删除' + roomName(i));
  }

  function undo() {
    var entry = past.pop();
    if (!entry) return;
    future.push(snapshot());
    restore(entry.snap);
    state.report = { info: '已撤回「' + entry.label + '」——各室读数与隔板配置已恢复到该笔操作之前。' };
    renderAll();
    toast('已撤回：' + entry.label);
  }

  function redo() {
    var snap = future.pop();
    if (!snap) return;
    past.push({ snap: snapshot(), label: '重做' });
    restore(snap);
    state.report = { info: '已重做上一笔操作，读数恢复到重做后的状态。' };
    renderAll();
  }

  function resetApp() {
    past.length = 0;
    future.length = 0;
    acceptance = null;
    state.cfg = T.defaultConfig();
    state.vol = T.emptyVolumes(state.cfg);
    state.target = 0;
    state.selectedEdge = 0;
    state.report = null;
    $('amount-input').value = '9';
    setFormMsg('', '');
    renderAll();
  }

  // 题 5 一键脚本：通过与按钮完全相同的 commit 路径执行三步，历史可逐笔撤回。
  function runAcceptance(shouldScroll) {
    past.length = 0;
    future.length = 0;
    acceptance = null;
    state.cfg = T.acceptanceConfig();
    state.vol = T.emptyVolumes(state.cfg);
    state.target = 0;
    state.selectedEdge = 0;
    $('amount-input').value = '9';

    var label1 = '题5① 向窄室（1室，宽1）加水 9';
    commit(label1, function () {
      var r = T.addWater(state.cfg, state.vol, 0, 9);
      state.vol = r.vol;
      state.report = presentReport(label1, { type: 'add', i: 0, amount: 9 }, r.report);
    });

    var label2 = '题5② 关闭隔板①的底孔（改为完全隔开）';
    commit(label2, function () {
      state.cfg.edges[0].kind = 'wall';
      var r = T.reconfigure(state.cfg, state.vol, state.cfg);
      state.vol = r.vol;
      state.report = presentReport(label2, { type: 'edge', e: 0, kind: 'wall' }, r.report);
    });

    var label3 = '题5③ 从窄室（1室）取水 1';
    commit(label3, function () {
      var r = T.removeWater(state.cfg, state.vol, 0, 1);
      state.vol = r.vol;
      state.report = presentReport(label3, { type: 'remove', i: 0, amount: 1 }, r.report);
    });

    acceptance = { result: T.acceptanceCheck() };
    renderAcceptance();
    renderSelfCheck();
    toast('题 5 流程完成：最终窄室 2 格、宽室 3 格');
    if (shouldScroll !== false) {
      $('verify-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // 截图/分享用的演示预设：默认教具 + 向 1 室加 10（底孔等高 3 格，溢流 1 到 3 室）。
  function runDemo() {
    past.length = 0;
    future.length = 0;
    acceptance = null;
    state.cfg = T.defaultConfig();
    state.vol = T.emptyVolumes(state.cfg);
    state.target = 0;
    state.selectedEdge = 1;
    $('amount-input').value = '10';
    var label = '演示：向 1 室加水 10 单位';
    commit(label, function () {
      var r = T.addWater(state.cfg, state.vol, 0, 10);
      state.vol = r.vol;
      state.report = presentReport(label, { type: 'add', i: 0, amount: 10 }, r.report);
    });
  }

  function runSelfCheck() {
    selfResult = T.selfCheck();
    renderSelfCheck();
    toast(selfResult.passed ? '规则自检全部通过（' + selfResult.passedCount + '/' + selfResult.total + ' 项）'
      : '自检存在失败项，请展开查看');
  }

  /* ---------------- SVG 剖面图 ---------------- */

  function tankGeometry(cfg) {
    var n = cfg.chambers.length;
    var sumW = cfg.chambers.reduce(function (s, c) { return s + c.w; }, 0);
    var maxH = Math.max.apply(null, cfg.chambers.map(function (c) { return c.hmax; }));
    var padL = 66, padR = 30, padT = 52, padB = 122;
    var unit = (1020 - padL - padR) / sumW;
    unit = Math.max(44, Math.min(116, unit));
    var W = Math.round(padL + padR + sumW * unit);
    var tick = Math.max(15, Math.min(34, 300 / maxH));
    var baseY = Math.round(padT + maxH * tick + 12);
    var H = baseY + padB;
    var xs = [];
    var x = padL;
    cfg.chambers.forEach(function (c) { xs.push(x); x += c.w * unit; });
    var bounds = xs.map(function (xi, i) { return xi + cfg.chambers[i].w * unit; });
    return { W: W, H: H, unit: unit, tick: tick, baseY: baseY, padL: padL, padR: padR,
      padT: padT, xs: xs, bounds: bounds, maxH: maxH, n: n };
  }

  function portBadge(x, cy, text, kind, edge, sel) {
    var bg, bd, fg;
    if (kind === 'hole') { bg = '#eff6ff'; bd = sel ? '#2563eb' : '#93c5fd'; fg = '#1d4ed8'; }
    else if (kind === 'overflow') { bg = '#fffbeb'; bd = sel ? '#d97706' : '#fcd34d'; fg = '#92400e'; }
    else { bg = '#f1f5f9'; bd = sel ? '#2563eb' : '#cbd5e1'; fg = '#475569'; }
    var w = text.length * 12.6 + 16;
    return '<g data-edge="' + edge + '" style="cursor:pointer">' +
      '<rect x="' + (x - w / 2) + '" y="' + (cy - 11) + '" width="' + w + '" height="21" rx="10.5" ' +
      'fill="' + bg + '" stroke="' + bd + '" stroke-width="' + (sel ? 2.2 : 1.2) + '"/>' +
      '<text x="' + x + '" y="' + (cy + 4.5) + '" text-anchor="middle" font-size="12" font-weight="700" fill="' + fg + '">' +
      esc(text) + '</text></g>';
  }

  function renderTank() {
    var cfg = state.cfg, vol = state.vol;
    var G = tankGeometry(cfg);
    var n = G.n;
    var lv = T.levelsOf(cfg, vol);
    var P = [];
    var yFor = function (h) { return G.baseY - h * G.tick; };

    P.push('<svg viewBox="0 0 ' + G.W + ' ' + G.H + '" xmlns="http://www.w3.org/2000/svg" role="img" ' +
      'aria-label="水槽装置剖面图，当前水位：' + esc(lv.map(function (h, i) { return (i + 1) + '室 ' + T.fmt(h) + ' 格'; }).join('，')) + '">');
    P.push('<defs>' +
      '<linearGradient id="waterGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#7dd3fc"/><stop offset="55%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#0284c7"/>' +
      '</linearGradient>' +
      '<marker id="arrowBlue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
      '<path d="M0,0 L10,5 L0,10 z" fill="#0369a1"/></marker>' +
      '<marker id="arrowAmber" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
      '<path d="M0,0 L10,5 L0,10 z" fill="#b45309"/></marker>' +
      '</defs>');

    // 整数刻度水平参考线
    for (var k = 1; k <= G.maxH; k++) {
      var yk = yFor(k);
      P.push('<line x1="' + (G.padL - 26) + '" y1="' + yk + '" x2="' + (G.bounds[n - 1] + 10) +
        '" y2="' + yk + '" stroke="#e8edf5" stroke-width="1"/>');
    }
    // 共用刻度标尺
    var rx = G.padL - 20;
    P.push('<line x1="' + rx + '" y1="' + G.baseY + '" x2="' + rx + '" y2="' + yFor(G.maxH) +
      '" stroke="#94a3b8" stroke-width="1.5"/>');
    for (var t = 0; t <= G.maxH; t++) {
      var yt = yFor(t);
      P.push('<line x1="' + (rx - 5) + '" y1="' + yt + '" x2="' + rx + '" y2="' + yt +
        '" stroke="#94a3b8" stroke-width="1.2"/>');
      P.push('<text x="' + (rx - 9) + '" y="' + (yt + 4) + '" text-anchor="end" font-size="11.5" fill="#64748b" ' +
        'font-variant-numeric="tabular-nums">' + t + '</text>');
    }
    P.push('<text x="' + rx + '" y="' + (yFor(G.maxH) - 12) + '" text-anchor="middle" font-size="11" fill="#94a3b8">刻度(格)</text>');

    // 底板
    P.push('<line x1="' + (G.padL - 10) + '" y1="' + G.baseY + '" x2="' + (G.bounds[n - 1] + 12) +
      '" y2="' + G.baseY + '" stroke="#1e293b" stroke-width="7" stroke-linecap="round"/>');

    // 水体、水面标签、室底参数
    cfg.chambers.forEach(function (c, i) {
      var x = G.xs[i];
      var ww = c.w * G.unit;
      var cx = x + ww / 2;
      var h = Math.min(lv[i], c.hmax);
      var sy = yFor(h);
      if (vol[i] > 1e-9 && h > 1e-6) {
        P.push('<rect x="' + (x + 3) + '" y="' + sy + '" width="' + (ww - 6) + '" height="' + (G.baseY - sy) +
          '" rx="5" fill="url(#waterGrad)" opacity="0.9"/>');
        P.push('<line x1="' + (x + 6) + '" y1="' + sy + '" x2="' + (x + ww - 6) + '" y2="' + sy +
          '" stroke="#e0f2fe" stroke-width="3" stroke-linecap="round"/>');
        P.push('<line x1="' + (x + 8) + '" y1="' + (sy + 3.5) + '" x2="' + (x + ww - 8) + '" y2="' + (sy + 3.5) +
          '" stroke="#ffffff" stroke-width="1.2" opacity="0.55"/>');
      }
      var label = T.fmt(lv[i]) + ' 格';
      var ly = Math.max(sy - 10, 22);
      if (ww >= 86) {
        var tw = label.length * 7.6 + 18;
        P.push('<g><rect x="' + (cx - tw / 2) + '" y="' + (ly - 15) + '" width="' + tw + '" height="23" rx="11.5" ' +
          'fill="#ffffff" opacity="0.94" stroke="#bae6fd" stroke-width="1"/>');
        P.push('<text x="' + cx + '" y="' + (ly + 1) + '" text-anchor="middle" font-size="13" font-weight="700" ' +
          'fill="#075985" font-variant-numeric="tabular-nums">' + label + '</text></g>');
      } else {
        P.push('<text x="' + cx + '" y="' + ly + '" text-anchor="middle" font-size="13.5" font-weight="700" fill="#0c4a6e" ' +
          'stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round" font-variant-numeric="tabular-nums">' +
          label + '</text>');
      }
      P.push('<text x="' + cx + '" y="' + (G.baseY + 26) + '" text-anchor="middle" font-size="14" font-weight="700" fill="#0f172a">' +
        (i + 1) + ' 室</text>');
      if (ww >= 70) {
        P.push('<text x="' + cx + '" y="' + (G.baseY + 45) + '" text-anchor="middle" font-size="11.5" fill="#64748b" ' +
          'font-variant-numeric="tabular-nums">宽 ' + T.fmt(c.w) + ' · 最高 ' + c.hmax + ' 格</text>');
      }
      P.push('<text x="' + cx + '" y="' + (G.baseY + 63) + '" text-anchor="middle" font-size="11.5" fill="#0369a1" ' +
        'font-weight="600" font-variant-numeric="tabular-nums">V = ' + T.fmt(vol[i]) + '</text>');
    });

    // 外侧壁
    var leftTop = yFor(cfg.chambers[0].hmax);
    var rightTop = yFor(cfg.chambers[n - 1].hmax);
    P.push('<rect x="' + (G.padL - 4) + '" y="' + leftTop + '" width="8" height="' + (G.baseY - leftTop) +
      '" rx="2" fill="#334155"/>');
    var rxR = G.bounds[n - 1];
    P.push('<rect x="' + (rxR - 4) + '" y="' + rightTop + '" width="8" height="' + (G.baseY - rightTop) +
      '" rx="2" fill="#334155"/>');

    // 每道隔板（结构 + 标签 + 转移箭头）
    var flowByEdge = {};
    if (state.report && !state.report.info) {
      state.report.flows.forEach(function (f) { flowByEdge[f.edge] = f; });
    }

    cfg.edges.forEach(function (ed, e) {
      var x = G.bounds[e];
      var kind = ed.kind || 'wall';
      var topH = Math.max(cfg.chambers[e].hmax, cfg.chambers[e + 1].hmax);
      var yTop = yFor(topH);
      // 选中高亮贴合隔板实际结构：溢流只圈到堰顶，墙/底孔圈到隔板顶。
      var structTop = kind === 'overflow' ? yFor(isFinite(ed.crest) ? ed.crest : 3) : yTop;
      var sel = state.selectedEdge === e;
      var flow = flowByEdge[e];
      var color = kind === 'overflow' ? '#b45309' : '#0369a1';

      if (sel) {
        P.push('<rect x="' + (x - 11) + '" y="' + (structTop - 6) + '" width="22" height="' + (G.baseY - structTop + 10) +
          '" rx="7" fill="' + (kind === 'overflow' ? 'rgba(217,119,6,.10)' : 'rgba(37,99,235,.10)') +
          '" stroke="' + (kind === 'overflow' ? '#d97706' : '#2563eb') + '" stroke-width="1.6" stroke-dasharray="5 4"/>');
      }

      if (kind === 'wall') {
        P.push('<rect x="' + (x - 4) + '" y="' + yTop + '" width="8" height="' + (G.baseY - yTop) +
          '" rx="2" fill="#475569"/>');
        P.push('<rect x="' + (x - 5) + '" y="' + yTop + '" width="10" height="6" rx="3" fill="#64748b"/>');
        P.push(portBadge(x, G.baseY + 90, '隔板' + (e + 1) + ' 隔开', 'wall', e, sel));
      } else if (kind === 'hole') {
        var oh = Math.max(12, Math.min(22, G.tick * 0.62));
        var yHole = G.baseY - oh;
        P.push('<rect x="' + (x - 4) + '" y="' + yTop + '" width="8" height="' + (yHole - yTop) +
          '" rx="2" fill="#475569"/>');
        // 底部小口（蓝色通道）
        P.push('<rect x="' + (x - 9) + '" y="' + (yHole - 1) + '" width="18" height="' + (oh + 2) +
          '" rx="8" fill="#38bdf8" opacity="0.85" stroke="#0369a1" stroke-width="1.6"/>');
        P.push(portBadge(x, G.baseY + 90, '隔板' + (e + 1) + ' 底孔', 'hole', e, sel));
      } else {
        var c = isFinite(ed.crest) ? ed.crest : 3;
        var yC = yFor(c);
        P.push('<rect x="' + (x - 4) + '" y="' + yC + '" width="8" height="' + (G.baseY - yC) +
          '" rx="2" fill="#b45309"/>');
        P.push('<rect x="' + (x - 8) + '" y="' + (yC - 3.5) + '" width="16" height="7" rx="3.5" fill="#f59e0b" stroke="#b45309" stroke-width="1"/>');
        P.push('<line x1="' + (G.xs[e] + 8) + '" y1="' + yC + '" x2="' + (G.bounds[e + 1] - 8) + '" y2="' + yC +
          '" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="5 4" opacity="0.55"/>');
        P.push(portBadge(x, G.baseY + 90, '隔板' + (e + 1) + ' 溢流 ' + T.fmt(c) + '格', 'overflow', e, sel));
      }

      // 本笔转移箭头与数量标注（静态指示，不做流水动画）
      if (flow && (kind === 'hole' || kind === 'overflow')) {
        var holeH = Math.max(12, Math.min(22, G.tick * 0.62));
        var yArr = kind === 'overflow' ? yFor(isFinite(ed.crest) ? ed.crest : 3) - 20
          : G.baseY - holeH / 2 - 2;
        var marker = kind === 'overflow' ? 'url(#arrowAmber)' : 'url(#arrowBlue)';
        var x1 = flow.dir > 0 ? x - 36 : x + 36;
        var x2 = flow.dir > 0 ? x + 30 : x - 30;
        P.push('<line x1="' + x1 + '" y1="' + yArr + '" x2="' + x2 + '" y2="' + yArr +
          '" stroke="' + color + '" stroke-width="3.5" stroke-linecap="round" marker-end="' + marker + '"/>');
        var amt = T.fmt(flow.amount);
        var aw = amt.length * 8 + 16;
        var ay = yArr - 27;
        P.push('<g pointer-events="none"><rect x="' + (x - aw / 2) + '" y="' + (ay - 11) + '" width="' + aw +
          '" height="19" rx="9.5" fill="#ffffff" stroke="' + color + '" stroke-width="1.3"/>');
        P.push('<text x="' + x + '" y="' + (ay + 2.5) + '" text-anchor="middle" font-size="12" font-weight="750" ' +
          'fill="' + color + '" font-variant-numeric="tabular-nums">' + amt + '</text></g>');
      }
    });

    // 小室选中框与点击热区
    cfg.chambers.forEach(function (c, i) {
      var x = G.xs[i];
      var ww = c.w * G.unit;
      var topI = yFor(c.hmax);
      if (state.target === i) {
        P.push('<rect x="' + (x + 2) + '" y="' + (topI - 5) + '" width="' + (ww - 4) +
          '" height="' + (G.baseY - topI + 9) + '" rx="10" fill="none" stroke="#2563eb" stroke-width="2" ' +
          'stroke-dasharray="7 5" opacity="0.75" pointer-events="none"/>');
      }
      P.push('<rect class="chamber-hit" data-chamber="' + i + '" x="' + x + '" y="' + (topI - 6) +
        '" width="' + ww + '" height="' + (G.baseY - topI + 12) + '" fill="transparent">' +
        '<title>' + roomName(i) + '：水面 ' + T.fmt(lv[i]) + ' 格，体积 ' + T.fmt(vol[i]) +
        ' 单位（点击选为加水目标）</title></rect>');
    });

    // 隔板点击热区放在最上层，保证边界附近点击优先选中隔板
    cfg.edges.forEach(function (ed, e) {
      var x = G.bounds[e];
      var kind = ed.kind || 'wall';
      var topH = Math.max(cfg.chambers[e].hmax, cfg.chambers[e + 1].hmax);
      var yTop = yFor(topH);
      var hitTop = kind === 'overflow' ? yFor(isFinite(ed.crest) ? ed.crest : 3) : yTop;
      P.push('<line class="edge-hit" data-edge="' + e + '" x1="' + x + '" y1="' + (hitTop - 14) +
        '" x2="' + x + '" y2="' + G.baseY + '" stroke="transparent" stroke-width="30"/>');
    });

    P.push('</svg>');
    stage.innerHTML = P.join('');
  }

  /* ---------------- HTML 面板渲染 ---------------- */

  function renderTargetSelect() {
    $('target-select').innerHTML = state.cfg.chambers.map(function (c, i) {
      return '<option value="' + i + '"' + (i === state.target ? ' selected' : '') + '>' +
        roomName(i) + '（宽 ' + T.fmt(c.w) + ' · 最高 ' + c.hmax + ' 格）</option>';
    }).join('');
  }

  function renderReadouts() {
    $('readouts').innerHTML = state.cfg.chambers.map(function (c, i) {
      var h = state.vol[i] / c.w;
      var pct = Math.max(0, Math.min(100, (h / c.hmax) * 100));
      return '<div class="room-card' + (i === state.target ? ' selected' : '') +
        '" data-chamber-card="' + i + '" role="button" tabindex="0" aria-label="选择' + roomName(i) + '">' +
        '<div class="rc-head"><span class="rc-name">' + roomName(i) + '</span>' +
        '<span class="rc-width">宽 ' + T.fmt(c.w) + '</span></div>' +
        '<div class="rc-level"><span class="num">' + T.fmt(h) + '</span><span class="unit">格水面</span></div>' +
        '<div class="rc-vol">当前体积 <b>' + T.fmt(state.vol[i]) + '</b> 单位</div>' +
        '<div class="level-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="rc-cap">最高刻度 ' + c.hmax + ' 格 · 容量 ' + T.fmt(c.w * c.hmax) + ' 单位</div>' +
        '</div>';
    }).join('');
  }

  function renderEdgeEditor() {
    $('edge-editor').innerHTML = state.cfg.edges.map(function (ed, e) {
      var maxC = Math.max(state.cfg.chambers[e].hmax, state.cfg.chambers[e + 1].hmax);
      var kind = ed.kind || 'wall';
      var crest = isFinite(ed.crest) ? ed.crest : Math.min(3, maxC);
      return '<div class="edge-row' + (state.selectedEdge === e ? ' is-selected' : '') +
        '" data-edge-row="' + e + '" data-kind="' + kind + '">' +
        '<div class="edge-top"><span class="edge-index">' + (e + 1) + '</span>' +
        '<span class="edge-name">' + roomName(e) + ' ↔ ' + roomName(e + 1) + '</span>' +
        '<span class="edge-sub">' + T.KIND_LABELS[kind] +
        (kind === 'overflow' ? ' · 堰线 ' + T.fmt(crest) + ' 格' : '') + '</span></div>' +
        '<div class="edge-controls">' +
        '<select data-edge-kind="' + e + '" aria-label="隔板' + (e + 1) + '类型">' +
        '<option value="hole"' + (kind === 'hole' ? ' selected' : '') + '>底孔 · 底部相通等高</option>' +
        '<option value="overflow"' + (kind === 'overflow' ? ' selected' : '') + '>溢流 · 超过堰线翻过</option>' +
        '<option value="wall"' + (kind === 'wall' ? ' selected' : '') + '>完全隔开 · 互不流通</option>' +
        '</select>' +
        '<label class="crest-field" data-crest-wrap="' + e + '"' + (kind === 'overflow' ? '' : ' hidden') + '>' +
        '堰线<input type="number" min="1" max="' + maxC + '" step="1" value="' + T.fmt(crest, 0) +
        '" data-edge-crest="' + e + '" aria-label="隔板' + (e + 1) + '溢流高度">格</label>' +
        '</div></div>';
    }).join('');
  }

  function renderChamberEditor() {
    $('chamber-editor').innerHTML = state.cfg.chambers.map(function (c, i) {
      return '<div class="chamber-row">' +
        '<span class="ch-no">' + (i + 1) + '室</span>' +
        '<label>宽<input type="number" min="1" max="5" step="1" value="' + c.w +
        '" data-ch-w="' + i + '" aria-label="' + roomName(i) + '宽度"></label>' +
        '<label>刻度<input type="number" min="2" max="12" step="1" value="' + c.hmax +
        '" data-ch-h="' + i + '" aria-label="' + roomName(i) + '最高刻度"></label>' +
        '<button type="button" class="icon-del" data-del-ch="' + i + '" title="删除' + roomName(i) +
        '" aria-label="删除' + roomName(i) + '"' + (state.cfg.chambers.length <= 2 ? ' disabled' : '') + '>✕</button>' +
        '</div>';
    }).join('');
  }

  function renderHistory() {
    var list = $('history-list');
    list.innerHTML = past.length
      ? past.map(function (p, idx) {
        return '<li><span class="h-dot">' + (idx + 1) + '</span><span>' + esc(p.label) + '</span></li>';
      }).join('')
      : '<li class="h-empty">暂无操作记录——加水、取水或改动隔板后会记录在这里</li>';
    list.scrollTop = list.scrollHeight;
    $('btn-undo').disabled = past.length === 0;
    $('btn-redo').disabled = future.length === 0;
  }

  function ledgerCell(k, v, cls) {
    return '<div class="ledger-cell"><span class="k">' + k + '</span><span class="v ' + (cls || '') + '">' + v + '</span></div>';
  }

  function flowRowHTML(f) {
    var e = f.edge;
    var ed = state.cfg.edges[e] || { kind: 'wall' };
    var kind = ed.kind;
    var pill = '<span class="port-pill ' + kind + '">' + T.KIND_LABELS[kind] +
      (kind === 'overflow' ? ' c=' + T.fmt(ed.crest, 0) + '格' : '') + '</span>';
    var dirText = f.dir > 0 ? (e + 1) + '室 → ' + (e + 2) + '室' : (e + 2) + '室 → ' + (e + 1) + '室';
    var arrow = f.dir > 0 ? '→' : '←';
    return '<div class="flow-row kind-' + kind + '">' +
      '<span class="flow-port">隔板' + (e + 1) + ' ' + pill + '</span>' +
      '<span class="flow-dir">' + dirText + '</span>' +
      '<span class="flow-amount"><span class="arrow">' + arrow + '</span>' + T.fmt(f.amount) + ' 单位</span></div>';
  }

  function renderReport() {
    var body = $('report-body');
    var title = $('report-title');
    var r = state.report;
    if (!r) {
      title.textContent = '';
      body.innerHTML = '<div class="report-placeholder">选择小室、输入体积后点击「加水」或「取水」，这里会列出每道隔板上的净转移方向与数量，并做总量守恒核对。' +
        '也可以直接点击右上角「运行题 5 验收」观看完整流程。</div>';
      return;
    }
    if (r.info) {
      title.textContent = '';
      body.innerHTML = '<div class="report-info">' + esc(r.info) + '</div>';
      return;
    }
    title.textContent = r.label;
    var html = r.flows.length
      ? '<div class="flow-list">' + r.flows.map(flowRowHTML).join('') + '</div>'
      : '<div class="flow-none">本笔操作后没有跨隔板的净转移（各室已按当前隔板状态平衡）。</div>';

    html += '<div class="ledger">' +
      ledgerCell('操作前总水量', T.fmt(r.beforeTotal)) +
      ledgerCell('本笔外部进出', (r.sourceTotal >= 0 ? '+' : '') + T.fmt(r.sourceTotal),
        r.sourceTotal > 1e-9 ? 'add' : (r.sourceTotal < -1e-9 ? 'sub' : '')) +
      ledgerCell('超刻度排出', '− ' + T.fmt(r.topTotal), r.topTotal > 1e-9 ? 'sub' : '') +
      ledgerCell('操作后总水量', T.fmt(r.afterTotal)) +
      '</div>';
    html += '<div class="ledger-check ' + (r.conserved ? 'ok' : 'bad') + '" style="margin-top:10px">' +
      (r.conserved ? '✓ 守恒核对通过：操作前总量 + 外部进出 − 超刻度排出 = 操作后总量（误差 &lt; 1e-6）'
        : '✗ 守恒核对异常，请检查操作数据') + '</div>';

    if (r.overflowTotal > 1e-7) {
      var detail = Object.keys(r.overflowByEdge).map(function (e) {
        return '隔板' + (+e + 1) + ' 过水 ' + T.fmt(r.overflowByEdge[e]);
      }).join(' · ');
      html += '<p class="hint" style="margin-top:8px">溢流口过水合计（按口累计）：<b>' + T.fmt(r.overflowTotal) +
        '</b> 单位；分口：' + esc(detail) + '。跨口转移本身不改变总水量。</p>';
    }
    if (r.notes && r.notes.length) {
      html += '<ul class="report-notes">' + r.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>';
    }
    if (!r.converged) {
      html += '<p class="form-msg error">求解迭代未完全收敛，末位数值可能有微小偏差。</p>';
    }
    body.innerHTML = html;
  }

  function checkItemHTML(c) {
    return '<li class="check-item ' + (c.ok ? 'ok' : 'bad') + '"><span class="mark">' + (c.ok ? '✓' : '✕') + '</span>' +
      '<span><span class="check-name">' + esc(c.name) + '</span>' +
      (c.detail ? '<span class="check-detail">' + esc(c.detail) + '</span>' : '') + '</span></li>';
  }

  function renderAcceptance() {
    var box = $('acceptance-result');
    if (!acceptance) {
      box.innerHTML = '<p class="hint" style="margin:0">点击「自动走一遍题 5」，页面会真实执行三步：① 宽 1 与宽 2 的两室底孔相通、共加 9；② 关闭底孔；③ 从窄室取 1。下方给出逐步读数与断言，三步都会进入历史，可逐笔撤回。</p>';
      return;
    }
    var r = acceptance.result;
    var html = '<div class="acceptance-banner ' + (r.passed ? 'pass' : 'fail') + '">' +
      (r.passed ? '✓ 题 5 验收全部通过：最终窄室 2 格、宽室 3 格' : '✗ 题 5 存在未通过断言') + '</div>';
    html += '<ul class="check-list">' + r.checks.map(checkItemHTML).join('') + '</ul>';
    html += '<div class="trace-block"><h3>流程读数留痕</h3>' + r.trace.map(function (step) {
      return '<div class="trace-step"><div class="ts-title">' + esc(step.step) + '</div>' +
        '<div class="ts-readings">水位：' + step.levels.map(function (h, i) { return (i + 1) + '室 ' + T.fmt(h, 2) + ' 格'; }).join(' · ') +
        '　｜　体积：' + step.vol.map(function (v, i) { return (i + 1) + '室 ' + T.fmt(v, 2); }).join(' · ') + '</div></div>';
    }).join('') + '</div>';
    box.innerHTML = html;
  }

  function renderSelfCheck() {
    var box = $('selfcheck-result');
    var r = selfResult;
    var html = '<div class="acceptance-banner ' + (r.passed ? 'pass' : 'fail') + '" style="margin-bottom:10px">' +
      '规则自检：' + r.passedCount + ' / ' + r.total + ' 项通过</div>';
    r.groups.forEach(function (g) {
      html += '<div class="selfcheck-group"><h4>' + esc(g.name) + ' — ' + (g.passed ? '全部通过' : '存在失败') + '</h4>' +
        '<ul class="check-list">' + g.checks.map(checkItemHTML).join('') + '</ul></div>';
    });
    box.innerHTML = html;
  }

  function renderAll() {
    renderTargetSelect();
    renderReadouts();
    renderTank();
    renderEdgeEditor();
    renderChamberEditor();
    renderHistory();
    renderReport();
    renderAcceptance();
    renderSelfCheck();
  }

  /* ---------------- 事件绑定 ---------------- */

  $('btn-add').addEventListener('click', doAdd);
  $('btn-remove').addEventListener('click', doRemove);
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('btn-reset').addEventListener('click', function () { resetApp(); toast('已重置为默认教具（空水位）'); });
  $('btn-add-chamber').addEventListener('click', addChamber);
  $('btn-acceptance').addEventListener('click', function () { runAcceptance(true); });
  $('btn-acceptance2').addEventListener('click', function () { runAcceptance(true); });
  $('btn-selfcheck').addEventListener('click', runSelfCheck);

  $('target-select').addEventListener('change', function (ev) {
    state.target = +ev.target.value;
    renderAll();
  });

  $('quick-amounts').addEventListener('click', function (ev) {
    var b = ev.target.closest ? ev.target.closest('[data-amt]') : null;
    if (b) { $('amount-input').value = b.getAttribute('data-amt'); $('amount-input').focus(); }
  });

  $('readouts').addEventListener('click', function (ev) {
    var card = ev.target.closest ? ev.target.closest('[data-chamber-card]') : null;
    if (card) { state.target = +card.getAttribute('data-chamber-card'); renderAll(); }
  });
  $('readouts').addEventListener('keydown', function (ev) {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    var card = ev.target.closest ? ev.target.closest('[data-chamber-card]') : null;
    if (card) { ev.preventDefault(); state.target = +card.getAttribute('data-chamber-card'); renderAll(); }
  });

  $('edge-editor').addEventListener('change', function (ev) {
    var kindSel = ev.target.closest ? ev.target.closest('[data-edge-kind]') : null;
    if (kindSel) { applyEdgeKind(+kindSel.getAttribute('data-edge-kind'), kindSel.value); return; }
    var crestInput = ev.target.closest ? ev.target.closest('[data-edge-crest]') : null;
    if (crestInput) { applyEdgeCrest(+crestInput.getAttribute('data-edge-crest'), parseFloat(crestInput.value)); }
  });

  $('chamber-editor').addEventListener('change', function (ev) {
    var wInput = ev.target.closest ? ev.target.closest('[data-ch-w]') : null;
    if (wInput) {
      var w = Math.round(parseFloat(wInput.value));
      if (!(w >= 1)) { renderAll(); return; }
      applyChamberPatch(+wInput.getAttribute('data-ch-w'), { w: Math.min(5, Math.max(1, w)) });
      return;
    }
    var hInput = ev.target.closest ? ev.target.closest('[data-ch-h]') : null;
    if (hInput) {
      var hh = Math.round(parseFloat(hInput.value));
      if (!(hh >= 2)) { renderAll(); return; }
      applyChamberPatch(+hInput.getAttribute('data-ch-h'), { hmax: Math.min(12, Math.max(2, hh)) });
    }
  });
  $('chamber-editor').addEventListener('click', function (ev) {
    var del = ev.target.closest ? ev.target.closest('[data-del-ch]') : null;
    if (del && !del.disabled) removeChamber(+del.getAttribute('data-del-ch'));
  });

  // SVG 点击：隔板优先于小室（热区已分层）。
  stage.addEventListener('click', function (ev) {
    var edgeEl = ev.target.closest ? ev.target.closest('[data-edge]') : null;
    if (edgeEl && stage.contains(edgeEl)) {
      state.selectedEdge = +edgeEl.getAttribute('data-edge');
      renderAll();
      var row = document.querySelector('[data-edge-row="' + state.selectedEdge + '"]');
      if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    var chEl = ev.target.closest ? ev.target.closest('[data-chamber]') : null;
    if (chEl) {
      state.target = +chEl.getAttribute('data-chamber');
      renderAll();
    }
  });

  // 键盘撤回/重做（输入框内保留原生撤销）。
  document.addEventListener('keydown', function (ev) {
    var tag = (ev.target.tagName || '').toLowerCase();
    var typing = tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target.isContentEditable;
    var key = ev.key.toLowerCase();
    if ((ev.metaKey || ev.ctrlKey) && key === 'z') {
      if (typing) return;
      ev.preventDefault();
      if (ev.shiftKey) redo(); else undo();
    } else if ((ev.metaKey || ev.ctrlKey) && key === 'y') {
      if (typing) return;
      ev.preventDefault();
      redo();
    }
  });

  /* ---------------- 启动 / 哈希预设 / 自动化钩子 ---------------- */

  renderAll();

  var hash = location.hash.replace(/^#/, '');
  if (hash === 'accept') {
    runAcceptance(false);
  } else if (hash === 'demo') {
    runDemo();
  }

  // 供浏览器自动化冒烟测试与控制台核对使用。
  window.__tankApp = {
    T: T,
    get state() { return state; },
    get pastCount() { return past.length; },
    get futureCount() { return future.length; },
    runAcceptance: function () { runAcceptance(false); },
    runDemo: runDemo,
    undo: undo,
    redo: redo,
    resetApp: resetApp,
    doAdd: doAdd,
    doRemove: doRemove,
    applyEdgeKind: applyEdgeKind,
    applyEdgeCrest: applyEdgeCrest
  };
})();
