/*!
 * 玩具铁道交会试演台 · 界面控制器（原生 JS，无依赖）
 * 依赖 js/engine.js 暴露的 window.TrackEngine。
 */
(function () {
  'use strict';
  var E = window.TrackEngine;
  var SVGNS = 'http://www.w3.org/2000/svg';
  var STORE_KEY = 'toy-railway-sim-v1';

  // ---------- 线路几何（SVG 坐标；逻辑区段定义在 engine.js） ----------
  var GEOM = {
    sections: {
      W:  { d: 'M240 420 C 236 344 152 322 150 236 L150 150', label: { x: 104, y: 302 }, switchEnd: 'start', name: '西弯段' },
      N1: { d: 'M150 150 L520 150', label: { x: 335, y: 122 }, switchEnd: null, name: '北直西段' },
      N2: { d: 'M520 150 L890 150', label: { x: 705, y: 122 }, switchEnd: null, name: '北直东段' },
      E:  { d: 'M890 150 L890 236 C 888 322 804 344 800 420', label: { x: 940, y: 302 }, switchEnd: 'end', name: '东弯段' },
      M1: { d: 'M240 420 L520 420', label: { x: 380, y: 455 }, switchEnd: 'start', name: '南正线西段' },
      M2: { d: 'M520 420 L800 420', label: { x: 640, y: 455 }, switchEnd: 'end', name: '南正线东段' },
      Y1: { d: 'M240 420 C 250 472 300 540 360 540 L520 540', label: { x: 425, y: 580 }, switchEnd: 'start', name: '会车支线西段' },
      Y2: { d: 'M520 540 L680 540 C 740 540 790 472 800 420', label: { x: 615, y: 580 }, switchEnd: 'end', name: '会车支线东段' }
    },
    switches: {
      S1: { x: 240, y: 420 },
      S2: { x: 800, y: 420 }
    }
  };
  var pathEls = {};

  var ROLE_TEXT = { head: '头', tail: '尾', both: '头尾', middle: '身' };
  var CMD_LABEL = { go: '前进', back: '临时倒退', hold: '原地停' };

  // ---------- 运行时状态 ----------
  var doc = null;
  var cursor = 0;
  var undoStack = [];
  var redoStack = [];
  var app = {
    scenarioId: null,
    guideId: null,
    activity: [],
    blockEvents: [],
    lastSaved: null,
    message: { text: '', kind: 'info' }
  };
  var hotSections = new Set();
  var flashSid = null;
  var hotTimer = null;

  // ---------- DOM 工具 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function svgEl(tag, attrs, parent) {
    var el = document.createElementNS(SVGNS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'text') el.textContent = attrs[k];
        else el.setAttribute(k, attrs[k]);
      });
    }
    if (parent) parent.appendChild(el);
    return el;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtTime(d) {
    d = d || new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function midPoint(sec) {
    var p = pathEls[sec];
    var pt = p.getPointAtLength(p.getTotalLength() / 2);
    return { x: pt.x, y: pt.y };
  }

  function pointAtLength(sec, dist) {
    var p = pathEls[sec];
    var L = p.getTotalLength();
    return p.getPointAtLength(Math.max(0, Math.min(L, dist)));
  }

  // ---------- 引导检查脚本 ----------
  var GUIDES = {
    'tail-lock': {
      title: '验收引导 · 长 2 段车的尾巴锁道岔（对应要求 5、2）',
      steps: [
        {
          text: '连续点「推进一步」两次：A 走到 M1–M2，车头已离开 S1 保护口，尾巴还在保护段 M1。',
          test: function (d) {
            return d.frames.length >= 3 && d.frames[2].trains.A.cells.join(',') === 'M1,M2';
          }
        },
        {
          text: '点 S1 卡片的「扳动道岔」（或直接点图上西道岔）：必须被挡，红字指出 M1 被 A 车尾部占用。',
          test: function (d, a) {
            return d.frames[2].sw.S1 === 'main' && a.blockEvents.some(function (ev) {
              return ev.sid === 'S1' && ev.round === 2 &&
                ev.blockers.some(function (b) { return b.section === 'M1' && b.role === 'tail' && b.train === 'A'; });
            });
          }
        },
        {
          text: '再点「推进一步」一次：A 走到 M2–E，尾巴退出 M1（S1 保护区 W/M1/Y1 全空）。',
          test: function (d) {
            return d.frames.length >= 4 && d.frames[3].trains.A.cells.join(',') === 'M2,E';
          }
        },
        {
          text: '对 S1 执行完全相同的扳动操作：这次成功，S1 变为「会车支线」，时间线 R3 记录新状态。',
          test: function (d) { return d.frames[3] && d.frames[3].sw.S1 === 'siding'; }
        }
      ]
    },
    'advance-once': {
      title: '验收引导 · 同轮竞争同一空段的优先顺序（对应要求 3）',
      steps: [
        { text: '点一次「推进一步」，让两车按当前指令结算同一轮。', test: function (d) { return d.frames.length >= 2; } },
        {
          text: '看第 1 轮记录与消息条：A 按优先顺序进入空段 W；B 状态为「竞争等待」，仍在 N2–N1，没有改道、没有多走。',
          test: function (d) {
            var f = d.frames[1];
            return !!(f && f.report && f.report.arbitrations.some(function (a) {
              return a.section === 'W' && a.winner === 'A' && a.losers.indexOf('B') >= 0;
            }) && f.trains.B.cells.join(',') === 'N2,N1');
          }
        }
      ]
    },
    'meet-edit': {
      title: '验收引导 · 改写中间轮并重算、存档保留每轮道岔（对应要求 4、1）',
      steps: [
        { text: '时间线已预置 10 轮交会过程；点任意一轮可回看，图上同步显示该轮每段是哪辆车的头/尾。', test: function () { return true; } },
        {
          text: '在时间线第 3 轮把 A 的指令由「前进」改成「临时倒退」（或「原地停」）：R3 起的占用自动重算。',
          test: function (d) { return d.frames[3] && d.frames[3].action && d.frames[3].action.A === 'back'; }
        },
        {
          text: '核对每轮的 S1/S2 道岔徽章仍按原记录保留；点「导出存档」存一份 JSON，或直接刷新页面——重新打开后时间线与各轮道岔状态都在。',
          manual: true, test: function () { return false; }
        }
      ]
    }
  };

  // ---------- 日志 / 消息 ----------
  function addLog(text, kind, intoDoc) {
    app.activity.unshift({ time: fmtTime(), kind: kind || 'info', text: text });
    if (intoDoc && doc && Array.isArray(doc.eventLog)) doc.eventLog.push('[' + fmtTime() + '] ' + text);
    renderActivity();
  }

  function showMessage(text, kind) {
    app.message = { text: text, kind: kind || 'info' };
    renderMessage();
  }

  function renderMessage() {
    var bar = $('#messageBar');
    bar.className = 'message-bar ' + (app.message.kind || 'info');
    bar.textContent = app.message.text;
  }

  // ---------- 持久化 ----------
  function persist() {
    if (!doc) return;
    doc.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORE_KEY, E.serialize(doc));
      app.lastSaved = new Date();
      var el = $('#saveState');
      el.textContent = '● 已自动保存 ' + fmtTime(app.lastSaved);
      el.classList.add('saved');
    } catch (err) {
      $('#saveState').textContent = '⚠ 浏览器本地存储不可用，请用导出存档';
    }
  }

  function loadStored() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? E.deserialize(raw) : null;
    } catch (err) {
      console.warn('本地存档恢复失败：', err);
      return null;
    }
  }

  // ---------- 撤销 / 重做 ----------
  function pushUndo() {
    if (!doc) return;
    undoStack.push(E.serialize(doc));
    if (undoStack.length > 60) undoStack.shift();
    redoStack.length = 0;
  }
  function syncScenarioFromDoc() {
    app.scenarioId = doc.scenarioId || null;
    app.guideId = app.scenarioId && E.scenarios[app.scenarioId] ? E.scenarios[app.scenarioId].guide[0] : null;
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(E.serialize(doc));
    doc = E.deserialize(undoStack.pop());
    syncScenarioFromDoc();
    cursor = Math.min(cursor, doc.frames.length - 1);
    hotSections.clear(); flashSid = null;
    persist(); render();
    showMessage('已撤销上一次修改，时间线回到之前的状态。', 'info');
    addLog('撤销一次修改。', 'info');
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(E.serialize(doc));
    doc = E.deserialize(redoStack.pop());
    syncScenarioFromDoc();
    cursor = Math.min(cursor, doc.frames.length - 1);
    hotSections.clear(); flashSid = null;
    persist(); render();
    showMessage('已重做。', 'info');
    addLog('重做一次修改。', 'info');
  }

  // ---------- 场景装载 ----------
  function loadScenario(id) {
    var sc = E.scenarios[id];
    if (!sc) return;
    pushUndo();
    doc = sc.build();
    doc.scenarioId = id;
    app.scenarioId = id;
    app.guideId = sc.guide && sc.guide[0] ? sc.guide[0] : null;
    app.blockEvents = [];
    hotSections.clear(); flashSid = null;
    cursor = id === 'meet' ? 3 : 0; // 交会场景直接停在 R3 会车定格
    app.activity = (doc.eventLog || []).slice().reverse().map(function (t) {
      return { time: '脚本', kind: 'info', text: t };
    });
    persist();
    render();
    showMessage(sc.desc, 'info');
    addLog('载入场景「' + sc.title + '」。', 'info');
  }

  // ---------- 核心操作 ----------
  function advance() {
    if (!doc) return;
    pushUndo();
    var frame = E.appendStep(doc, { A: doc.pending.A, B: doc.pending.B });
    cursor = doc.frames.length - 1;
    hotSections.clear(); flashSid = null;

    var summary = frame.report.lines.join(' ');
    addLog('第 ' + frame.round + ' 轮结算：' + summary, frame.report.arbitrations.length ? 'info' : 'ok', true);

    if (frame.report.arbitrations.length) {
      var a = frame.report.arbitrations[0];
      showMessage('第 ' + frame.round + ' 轮同段竞争：' + E.TRAIN_META[a.winner].name +
        ' 按优先顺序进入空段「' + a.sectionName + '」；' +
        a.losers.map(function (id) { return E.TRAIN_META[id].name; }).join('、') +
        ' 本轮等待——不移动、不改道、不额外消耗步数。', 'info');
    } else {
      showMessage('第 ' + frame.round + ' 轮已按指令结算，图上与下方占用表显示本轮每段的头/尾归属。', 'info');
    }
    persist();
    render();
  }

  function gotoRound(i) {
    cursor = Math.max(0, Math.min(doc.frames.length - 1, i));
    render();
  }

  function onToggleSwitch(sid) {
    if (!doc) return;
    var frame = doc.frames[cursor];
    var blockers = E.switchBlockers(sid, frame);
    if (blockers.length) {
      app.blockEvents.push({
        sid: sid, round: cursor,
        blockers: blockers.map(function (b) { return { section: b.section, role: b.role, train: b.train }; })
      });
      hotSections = new Set(blockers.map(function (b) { return b.section; }));
      flashSid = sid;
      var detail = blockers.map(function (b) {
        return b.section + '「' + b.sectionName + '」被' + b.trainName + '的' + b.roleLabel + '占用';
      }).join('；');
      var msg = '道岔 ' + sid + '（' + E.SWITCHES[sid].name + '）扳动被挡：' + detail +
        '。保护区段全部空出后才能切到另一进路。';
      showMessage(msg, 'error');
      addLog('第 ' + cursor + ' 轮试扳 ' + sid + ' 被挡：' + detail, 'err', true);
      clearTimeout(hotTimer);
      hotTimer = setTimeout(function () {
        hotSections.clear(); flashSid = null;
        if (doc) renderBoard(doc.frames[cursor]);
      }, 4600);
      render();
      return;
    }
    pushUndo();
    var r = E.toggleSwitch(doc, sid, cursor);
    if (r.ok) {
      var label = E.SWITCHES[sid].routes[r.to].label;
      var prot = sid === 'S1' ? 'W / M1 / Y1' : 'E / M2 / Y2';
      showMessage('道岔 ' + sid + ' 已扳到「' + label + '」（保护区段 ' + prot + ' 全部为空）。', 'success');
      addLog('第 ' + cursor + ' 轮扳动 ' + sid + ' 成功：' +
        E.SWITCHES[sid].routes[r.from].label + ' → ' + label, 'ok', true);
      persist();
      render();
    }
  }

  function editRoundCommand(frameIndex, tid, cmd) {
    if (!doc || !doc.frames[frameIndex] || !doc.frames[frameIndex].action) return;
    pushUndo();
    E.setRoundCommand(doc, frameIndex, tid, cmd);
    cursor = frameIndex;
    showMessage('第 ' + frameIndex + ' 轮 ' + E.TRAIN_META[tid].name + ' 的指令已改为「' + CMD_LABEL[cmd] +
      '」，从该轮起的占用已重新计算；各轮道岔状态原样保留。', 'success');
    addLog('改写第 ' + frameIndex + ' 轮 ' + E.TRAIN_META[tid].name + ' 指令为「' + CMD_LABEL[cmd] +
      '」，后续轮次重算。', 'info', true);
    persist();
    render();
  }

  // ---------- 棋盘构建 ----------
  function svgText(parent, x, y, text, cls, attrs) {
    var a = { x: x, y: y, class: cls, text: text };
    if (attrs) Object.keys(attrs).forEach(function (k) { a[k] = attrs[k]; });
    return svgEl('text', a, parent);
  }

  function buildBoardStatic() {
    var g = $('#layer-track');
    Object.keys(GEOM.sections).forEach(function (sec) {
      var geo = GEOM.sections[sec];
      // 道砟床
      var bed = svgEl('path', { d: geo.d, fill: 'none', stroke: '#d8d1bf', 'stroke-width': 22, 'stroke-linecap': 'round' }, g);
      pathEls[sec] = bed; // 占位，下面替换为同 d 的 rail 路径用于测长
      // 枕木
      var len = bed.getTotalLength();
      for (var t = 12; t < len - 8; t += 23) {
        var p = bed.getPointAtLength(t);
        var q = bed.getPointAtLength(Math.min(t + 2, len));
        var ang = Math.atan2(q.y - p.y, q.x - p.x);
        var nx = -Math.sin(ang), ny = Math.cos(ang);
        svgEl('line', {
          x1: (p.x + nx * 8.5).toFixed(1), y1: (p.y + ny * 8.5).toFixed(1),
          x2: (p.x - nx * 8.5).toFixed(1), y2: (p.y - ny * 8.5).toFixed(1),
          stroke: '#a08d6c', 'stroke-width': 3.4, 'stroke-linecap': 'round'
        }, g);
      }
      // 钢轨中心线
      var rail = svgEl('path', { d: geo.d, fill: 'none', stroke: '#4a505c', 'stroke-width': 6, 'stroke-linecap': 'round' }, g);
      pathEls[sec] = rail;
      svgText(g, geo.label.x, geo.label.y, sec + ' ' + geo.name, 'sec-label', {
        'text-anchor': geo.label.anchor || 'middle'
      });
    });
    svgText(g, 520, 44, '固 定 小 环 线', 'caption-label', { 'text-anchor': 'middle' });
    svgText(g, 520, 628, '会 车 支 线  Y1 — Y2（两道岔均置「支线」时接入环线）', 'caption-label',
      { 'text-anchor': 'middle', fill: '#b07a2b', 'font-size': 13 });
  }

  function renderBoard(frame) {
    renderHotLayer();
    renderOccupancyLayer(frame);
    renderSwitchLayer(frame);
  }

  function renderHotLayer() {
    var g = $('#layer-hot');
    g.innerHTML = '';
    hotSections.forEach(function (sec) {
      var geo = GEOM.sections[sec];
      if (!geo) return;
      svgEl('path', { d: geo.d, class: 'hot-halo' }, g);
    });
  }

  function headAngle(train, sec) {
    var cells = train.cells;
    var idx = cells.indexOf(sec);
    var p = midPoint(sec);
    if (cells.length >= 2 && idx === cells.length - 1) {
      // 长车：方向 = 车尾所在区段中点 → 车头所在区段中点
      var from = midPoint(cells[idx - 1]);
      return Math.atan2(p.y - from.y, p.x - from.x);
    }
    if (cells.length === 1 && train.face && pathEls[train.face]) {
      // 单节车：方向 = 当前区段 → 车头朝向的下一区段
      var target = midPoint(train.face);
      return Math.atan2(target.y - p.y, target.x - p.x);
    }
    return null;
  }

  function renderOccupancyLayer(frame) {
    var g = $('#layer-occ');
    g.innerHTML = '';
    var occ = E.occupancyOf(frame.trains);

    // 区段色带（沿真实轨径）
    E.SECTION_IDS.forEach(function (sec) {
      var list = occ[sec];
      if (!list || !list.length) return;
      var o = list[0];
      var meta = E.TRAIN_META[o.train];
      var strong = o.role === 'head' || o.role === 'both';
      svgEl('path', {
        d: GEOM.sections[sec].d, fill: 'none', stroke: meta.color,
        'stroke-width': strong ? 23 : 19, 'stroke-linecap': 'round', opacity: strong ? 0.34 : 0.26
      }, g);
      svgEl('path', {
        d: GEOM.sections[sec].d, fill: 'none', stroke: meta.color,
        'stroke-width': 6.5, 'stroke-linecap': 'round', opacity: 0.92
      }, g);
    });

    // 头/尾记号与车头方向三角
    E.SECTION_IDS.forEach(function (sec) {
      var list = occ[sec];
      if (!list || !list.length) return;
      var o = list[0];
      var meta = E.TRAIN_META[o.train];
      var p = midPoint(sec);
      var label = meta.short + '·' + (ROLE_TEXT[o.role] || '身');
      var w = Math.max(48, label.length * 14 + 18);
      var h = 26;

      var mg = svgEl('g', { class: 'occ-marker' }, g);
      svgEl('rect', {
        x: (p.x - w / 2).toFixed(1), y: (p.y - h / 2).toFixed(1), width: w, height: h, rx: 13,
        fill: meta.color, stroke: '#ffffff', 'stroke-width': 2.5
      }, mg);
      var txt = svgEl('text', {
        x: p.x, y: p.y + 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        fill: '#ffffff', 'font-size': 13, 'font-weight': 800
      }, mg);
      txt.textContent = label;

      if (o.role === 'head' || o.role === 'both') {
        var ang = headAngle(frame.trains[o.train], sec);
        if (ang !== null) {
          var ax = p.x + Math.cos(ang) * (w / 2 + 13);
          var ay = p.y + Math.sin(ang) * (w / 2 + 13);
          var tri = svgEl('g', { transform: 'translate(' + ax.toFixed(1) + ',' + ay.toFixed(1) + ') rotate(' + (ang * 180 / Math.PI).toFixed(1) + ')' }, mg);
          svgEl('path', { d: 'M-8,-6.5 L10,0 L-8,6.5 Z', fill: meta.color, stroke: '#fff', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }, tri);
        }
      }
    });
  }

  function renderSwitchLayer(frame) {
    var g = $('#layer-switch');
    g.innerHTML = '';
    E.SWITCH_IDS.forEach(function (sid) {
      var def = E.SWITCHES[sid];
      var st = frame.sw[sid];
      var pos = GEOM.switches[sid];
      var blockers = E.switchBlockers(sid, frame);
      var color = st === 'main' ? '#2f9e44' : '#e8590c';
      var grp = svgEl('g', {
        class: 'switch-node' + (flashSid === sid ? ' flash' : ''),
        'data-switch': sid, tabindex: '0', role: 'button',
        'aria-label': def.name + '，当前' + def.routes[st].label + '，点击扳动'
      }, g);
      var title = svgEl('title', {}, grp);
      title.textContent = def.name + '（' + sid + '）：当前「' + def.routes[st].label + '」，点击扳动';

      svgEl('circle', { cx: pos.x, cy: pos.y, r: 44, fill: 'transparent' }, grp);

      // 已对齐进路的辙叉舌线（沿当前连通方向伸出）
      var branchSec = st === 'main' ? def.main : def.siding;
      var geo = GEOM.sections[branchSec];
      var tip = geo.switchEnd === 'start' ? pointAtLength(branchSec, 54) : pointAtLength(branchSec, pathEls[branchSec].getTotalLength() - 54);
      svgEl('line', {
        x1: pos.x, y1: pos.y, x2: tip.x.toFixed(1), y2: tip.y.toFixed(1),
        stroke: color, 'stroke-width': 9, 'stroke-linecap': 'round', opacity: 0.95
      }, grp);

      if (blockers.length) {
        svgEl('circle', { cx: pos.x, cy: pos.y, r: 26, fill: 'none', stroke: '#e03131', 'stroke-width': 3.5, class: 'lock-ring' }, grp);
      }
      svgEl('circle', { cx: pos.x, cy: pos.y, r: 18, fill: '#fffdf7', stroke: color, 'stroke-width': 4, class: 'badge' }, grp);
      var t = svgEl('text', {
        x: pos.x, y: pos.y + 1, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        'font-size': 13, 'font-weight': 900, fill: '#29251d'
      }, grp);
      t.textContent = sid;
      var rt = svgEl('text', {
        x: pos.x, y: pos.y + 36, 'text-anchor': 'middle', 'font-size': 12.5,
        'font-weight': 800, fill: color, class: 'switch-route-text'
      }, grp);
      rt.textContent = st === 'main' ? '正线' : '支线';
    });
  }

  // ---------- 侧栏面板 ----------
  function renderSwitchPanel(frame) {
    var occ = E.occupancyOf(frame.trains);
    $('#switchPanel').innerHTML = E.SWITCH_IDS.map(function (sid) {
      var def = E.SWITCHES[sid];
      var st = frame.sw[sid];
      var other = st === 'main' ? 'siding' : 'main';
      var blockers = E.switchBlockers(sid, frame);
      var chips = def.protection.map(function (sec) {
        var here = occ[sec] || [];
        var txt = sec + ' ' + E.SECTIONS[sec].name + ' · ' +
          (here.length ? here.map(function (o) { return E.TRAIN_META[o.train].short + (ROLE_TEXT[o.role] || ''); }).join('、') + ' 占用' : '空');
        return '<span class="prot-chip ' + (here.length ? 'busy' : '') + '" title="' + escapeHtml(txt) + '">' +
          escapeHtml(txt) + '</span>';
      }).join('');
      return '<div class="switch-card ' + (blockers.length ? 'locked' : '') + '">' +
        '<div class="sc-head"><span class="sc-name">' + def.name + '<code>' + sid + '</code></span>' +
        '<span class="route-pill ' + st + '">' + def.routes[st].label + '</span></div>' +
        '<div class="sc-route">当前进路：' + def.routes[st].detail + '</div>' +
        '<div class="sc-protect">' + chips + '</div>' +
        '<button type="button" class="btn btn-block ' + (blockers.length ? 'btn-warn' : 'btn-success') +
        '" data-toggle="' + sid + '">' +
        (blockers.length ? '● 锁定中 · 仍尝试扳到「' + E.SWITCHES[sid].routes[other].label + '」'
                         : '扳动到「' + E.SWITCHES[sid].routes[other].label + '」') +
        '</button></div>';
    }).join('');
  }

  function renderOccPanel(frame) {
    var occ = E.occupancyOf(frame.trains);
    function card(sec) {
      var meta = E.SECTIONS[sec];
      var here = occ[sec] || [];
      var status = here.length
        ? here.map(function (o) {
            var tm = E.TRAIN_META[o.train];
            return '<b style="color:' + tm.color + '">' + tm.name + '·' + (ROLE_TEXT[o.role] || '车身') + '</b>';
          }).join('<br>')
        : '<span class="empty">空区段</span>';
      var tc = here.length ? E.TRAIN_META[here[0].train].color : 'var(--line-strong)';
      return '<div class="occ-card ' + (here.length ? 'busy' : '') + '" style="--tc:' + tc + '">' +
        '<div class="occ-code">' + sec + '<span>' + meta.name + '</span></div>' +
        '<div class="occ-status">' + status + '</div></div>';
    }
    $('#occPanel').innerHTML =
      '<div class="occ-group-title">小环线区段</div><div class="occ-grid">' +
        ['W', 'N1', 'N2', 'E', 'M1', 'M2'].map(card).join('') + '</div>' +
      '<div class="occ-group-title" style="margin-top:4px">会车支线</div><div class="occ-grid">' +
        ['Y1', 'Y2'].map(card).join('') + '</div>';
  }

  function shortStatus(r) {
    if (!r) return '';
    switch (r.status) {
      case 'move': return (r.cmd === 'back' ? '倒退→' : '前进→') + (r.target ? E.SECTIONS[r.target].code : '');
      case 'hold': return '原地停';
      case 'wait-conflict': return '竞争等待（' + E.TRAIN_META[r.winner].short + '优先）';
      case 'wait-occupied': return '前方占用等待';
      case 'blocked-route': return '进路不通';
      default: return r.status || '';
    }
  }

  function cmdOptions(selected) {
    return E.COMMANDS.map(function (c) {
      return '<option value="' + c.id + '"' + (c.id === selected ? ' selected' : '') + '>' + c.label + '</option>';
    }).join('');
  }

  function renderTimeline() {
    var tl = $('#timeline');
    tl.innerHTML = doc.frames.map(function (f, i) {
      var sw = E.SWITCH_IDS.map(function (sid) {
        return '<span class="sw-mini ' + f.sw[sid] + '">' + sid + ' ' + (f.sw[sid] === 'main' ? '正线' : '支线') + '</span>';
      }).join('');
      var pos = '<span class="tl-pos">A ' + f.trains.A.cells.join('·') + '　B ' + f.trains.B.cells.join('·') + '</span>';
      var body;
      if (i === 0 || !f.action) {
        body = '<div class="tl-init">初始轮：布车与初始道岔状态（可在图上先扳道岔）</div>';
      } else {
        var report = f.report && f.report.perTrain ? E.PRIORITY.map(function (tid) {
          return '<span class="rb-' + tid.toLowerCase() + '">' + E.TRAIN_META[tid].short + '</span> ' +
            escapeHtml(shortStatus(f.report.perTrain[tid]));
        }).join('　') : '';
        body = '<div class="tl-cmds">' +
          E.PRIORITY.map(function (tid) {
            return '<label>' + E.TRAIN_META[tid].short + ' 指令 ' +
              '<select data-round="' + i + '" data-train="' + tid + '" aria-label="第' + i + '轮' + E.TRAIN_META[tid].name + '指令">' +
              cmdOptions(f.action[tid] || 'go') + '</select></label>';
          }).join('') + '</div>' +
          '<div class="tl-report">' + report + '</div>';
      }
      return '<div class="tl-row ' + (i === cursor ? 'active' : '') + '" data-goto="' + i + '">' +
        '<button type="button" class="tl-round" data-goto="' + i + '">R' + i + '</button>' +
        '<div class="tl-body"><div class="tl-sw">' + sw + pos + '</div>' + body + '</div></div>';
    }).join('');

    // 让当前轮在时间线容器内可见（只滚容器，不滚页面）
    var active = tl.querySelector('.tl-row.active');
    if (active) {
      var cRect = tl.getBoundingClientRect();
      var rRect = active.getBoundingClientRect();
      if (rRect.top < cRect.top + 4 || rRect.bottom > cRect.bottom - 4) {
        tl.scrollTop += (rRect.top - cRect.top) - 10;
      }
    }
  }

  function renderScenarioPanel() {
    $('#scenarioPanel').innerHTML = Object.keys(E.scenarios).map(function (id) {
      var sc = E.scenarios[id];
      return '<button type="button" class="scenario-btn ' + (app.scenarioId === id ? 'active' : '') +
        '" data-scenario="' + id + '">' +
        '<div class="sc-title">' + sc.title + '<span class="req-tag">' + sc.requirement + '</span></div>' +
        '<div class="sc-desc">' + sc.desc + '</div></button>';
    }).join('');
  }

  function renderGuide() {
    var panel = $('#guidePanel');
    var plan = GUIDES[app.guideId];
    if (!plan) { panel.innerHTML = ''; return; }
    var items = plan.steps.map(function (s) {
      var done = false;
      try { done = !!s.test(doc, app); } catch (e) { done = false; }
      var cls = done ? 'done' : (s.manual ? 'manual' : '');
      var tick = done ? '✓' : (s.manual ? '○' : '');
      return '<li class="guide-step ' + cls + '"><span class="tick">' + tick + '</span><span>' + s.text + '</span></li>';
    }).join('');
    panel.innerHTML = '<div class="guide-card"><div class="guide-title">' + plan.title + '</div>' +
      '<ul class="guide-steps">' + items + '</ul>' +
      '<div class="guide-hint">引导只做进度检查，所有点击都由你完成；跟着操作即可复现验收口径。</div></div>';
  }

  function renderActivity() {
    var box = $('#activityLog');
    if (!box) return;
    box.innerHTML = app.activity.slice(0, 80).map(function (e) {
      return '<div class="log-entry ' + (e.kind || '') + '"><span class="log-time">' + escapeHtml(e.time || '') +
        '</span>' + escapeHtml(e.text) + '</div>';
    }).join('');
  }

  function renderSelfTest() {
    var res = E.runSelfTests();
    var box = $('#selfTestResult');
    box.innerHTML = '<div class="st-summary ' + (res.pass ? 'pass' : 'fail') + '">' +
      (res.pass ? '✔ 规则自检全部通过（' + res.results.length + ' 组用例，含 300 轮随机不变量）'
                : '✘ 有用例未通过，请查看下方明细') + '</div>' +
      res.results.map(function (r) {
        return '<div class="st-group ' + (r.ok ? 'ok' : 'bad') + '"><span class="st-ico">' + (r.ok ? '✓' : '✗') +
          '</span><span>' + escapeHtml(r.name) + (r.detail ? '<div class="st-detail">' + escapeHtml(r.detail) + '</div>' : '') +
          '</span></div>';
      }).join('');
    return res.pass;
  }

  function render() {
    var frame = doc.frames[cursor];
    $('#roundNum').textContent = cursor;
    $('#btnFirst').disabled = cursor === 0;
    $('#btnPrev').disabled = cursor === 0;
    $('#btnNext').disabled = cursor >= doc.frames.length - 1;
    $('#btnLast').disabled = cursor >= doc.frames.length - 1;
    $('#historyBanner').hidden = cursor === doc.frames.length - 1;
    $('#histRound').textContent = cursor;

    $all('.seg').forEach(function (seg) {
      var tid = seg.dataset.train;
      $all('button', seg).forEach(function (b) {
        b.classList.toggle('active', b.dataset.cmd === doc.pending[tid]);
      });
    });

    renderBoard(frame);
    renderSwitchPanel(frame);
    renderOccPanel(frame);
    renderTimeline();
    renderScenarioPanel();
    renderGuide();
    renderActivity();
  }

  // ---------- 导入 / 导出 ----------
  function exportDoc() {
    var blob = new Blob([E.serialize(doc)], { type: 'application/json;charset=utf-8' });
    var a = document.createElement('a');
    var stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = URL.createObjectURL(blob);
    a.download = '玩具铁道时间线-' + stamp + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
    showMessage('存档 JSON 已导出，可随时用「导入存档」恢复。', 'success');
    addLog('导出存档 JSON（' + doc.frames.length + ' 轮）。', 'info');
  }

  function importFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var d = E.deserialize(String(reader.result));
        pushUndo();
        doc = d;
        syncScenarioFromDoc();
        app.blockEvents = [];
        hotSections.clear(); flashSid = null;
        cursor = doc.frames.length - 1;
        app.activity = (doc.eventLog || []).slice().reverse().map(function (t) {
          return { time: '存档', kind: 'info', text: t };
        });
        persist(); render();
        showMessage('存档已导入：共 ' + doc.frames.length + ' 轮，每轮道岔状态与指令均已恢复。', 'success');
        addLog('导入存档（' + doc.frames.length + ' 轮）。', 'ok');
      } catch (err) {
        showMessage('导入失败：' + err.message, 'error');
      }
    };
    reader.readAsText(file);
  }

  // ---------- 事件绑定 ----------
  function bindEvents() {
    $('#btnStep').addEventListener('click', advance);
    $('#btnFirst').addEventListener('click', function () { gotoRound(0); });
    $('#btnPrev').addEventListener('click', function () { gotoRound(cursor - 1); });
    $('#btnNext').addEventListener('click', function () { gotoRound(cursor + 1); });
    $('#btnLast').addEventListener('click', function () { gotoRound(doc.frames.length - 1); });
    $('#btnToHead').addEventListener('click', function () { gotoRound(doc.frames.length - 1); });

    $('#btnUndo').addEventListener('click', undo);
    $('#btnRedo').addEventListener('click', redo);

    $all('.seg').forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var btn = e.target.closest('button[data-cmd]');
        if (!btn) return;
        var tid = seg.dataset.train;
        doc.pending[tid] = btn.dataset.cmd;
        persist();
        render();
      });
    });

    $('#switchPanel').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-toggle]');
      if (btn) onToggleSwitch(btn.dataset.toggle);
    });

    $('#scenarioPanel').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-scenario]');
      if (btn) loadScenario(btn.dataset.scenario);
    });

    var tl = $('#timeline');
    tl.addEventListener('click', function (e) {
      if (e.target.closest('select')) return;
      var row = e.target.closest('[data-goto]');
      if (row) gotoRound(Number(row.dataset.goto));
    });
    tl.addEventListener('change', function (e) {
      var sel = e.target.closest('select[data-round]');
      if (!sel) return;
      editRoundCommand(Number(sel.dataset.round), sel.dataset.train, sel.value);
    });

    var board = $('#board');
    board.addEventListener('click', function (e) {
      var node = e.target.closest('[data-switch]');
      if (node) onToggleSwitch(node.dataset.switch);
    });
    board.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var node = e.target.closest('[data-switch]');
      if (node) { e.preventDefault(); onToggleSwitch(node.dataset.switch); }
    });

    $('#btnSave').addEventListener('click', function () {
      persist();
      showMessage('已保存到本浏览器（localStorage）；关闭或重新打开页面都会自动恢复这份时间线。', 'success');
      addLog('手动保存到浏览器。', 'ok');
    });
    $('#btnExport').addEventListener('click', exportDoc);
    $('#btnImport').addEventListener('click', function () { $('#importFile').click(); });
    $('#importFile').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (file) importFile(file);
      e.target.value = '';
    });
    $('#btnReset').addEventListener('click', function () {
      if (window.confirm('重置会丢弃当前时间线（建议先「导出存档」备份），并载入默认「同段竞争」场景。确定重置吗？')) {
        loadScenario('conflict');
      }
    });
    $('#btnSelfTest').addEventListener('click', function () {
      var pass = renderSelfTest();
      showMessage(pass ? '规则自检全部通过。' : '自检发现未通过用例，请看场景面板下方明细。', pass ? 'success' : 'error');
    });

    document.addEventListener('keydown', function (e) {
      var mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      var k = e.key.toLowerCase();
      if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (k === 'y') { e.preventDefault(); redo(); }
    });
  }

  // ---------- 启动 ----------
  function init() {
    buildBoardStatic();
    bindEvents();
    var stored = loadStored();
    if (stored) {
      doc = stored;
      syncScenarioFromDoc();
      cursor = doc.frames.length - 1;
      app.activity = (doc.eventLog || []).slice().reverse().map(function (t) {
        return { time: '存档', kind: 'info', text: t };
      });
      render();
      var saveEl = $('#saveState');
      saveEl.textContent = '● 已从本地恢复 ' + fmtTime();
      saveEl.classList.add('saved');
      showMessage('已恢复上次保存的时间线（共 ' + doc.frames.length + ' 轮），每一轮的道岔状态与指令都保留着。', 'success');
    } else {
      loadScenario('conflict');
    }
    renderSelfTest();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
