/*!
 * 试卡抽样实验室 ——  UI 状态与渲染（原生 JS，无依赖）
 * 所有准确数字都来自 CardLab.solve 的精确枚举；runTrials 仅作核对。
 */
(function () {
  'use strict';
  var L = window.CardLab;
  if (!L) { document.body.innerHTML = '<p style="padding:40px">solver.js 加载失败。</p>'; return; }

  var $ = function (id) { return document.getElementById(id); };

  /* ---------------- 图标 ---------------- */
  var ICONS = {
    without: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="11" height="16" rx="2"/><path d="M14 10h7"/><path d="M18.5 6.5 22 10l-3.5 3.5"/></svg>',
    with: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="11" height="16" rx="2"/><path d="M20 9v5h-5"/><path d="M20.5 14a8 8 0 1 1-2.4-5.7"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/></svg>'
  };

  /* ---------------- 状态 ---------------- */
  var cardSeq = 0;
  function newCard(color, shape) { return { id: 'card-' + (++cardSeq) + '-' + Date.now().toString(36), color: color, shape: shape }; }

  function sampleDeck() {
    return L.PRESETS.sample.cards.map(function (c) { return newCard(c.color, c.shape); });
  }

  var condSeq = 1;
  function nextCondId() { return 'cond-' + (++condSeq); }

  var state = {
    deck: sampleDeck(),
    K: 2,
    target: { pos: 2, color: 'blue', shape: null },
    conds: [{ id: 'cond-1', kind: 'pos', pos: 1, color: 'red', shape: null }],
    mc: { trials: 1000, seed: 20261203 }
  };
  condSeq = 1;

  // 条件构建表单的草稿状态（与静态控件双向同步）
  var condForm = { scope: 'pos', pos: 1, from: 1, to: 2, mode: 'exists', op: '=', value: 1, color: '', shape: '' };

  var MODE_META = {
    without: {
      title: '不放回抽样', rule: '抽出的卡移出牌库，下一抽从剩余卡中均匀抽取',
      tag: '抽走一张', icon: ICONS.without
    },
    with: {
      title: '放回抽样', rule: '抽完把卡放回，牌库始终 n 张，各次抽取互不影响',
      tag: '补回抽', icon: ICONS.with
    }
  };

  /* ---------------- 主题 ---------------- */
  function isDark() {
    var t = document.documentElement.dataset.theme;
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function cardHex(c) {
    var col = L.colorOf(c.color);
    if (!col) return '#888';
    return isDark() && col.hexDark ? col.hexDark : col.hex;
  }
  function toggleTheme() {
    var next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('cardlab-theme', next); } catch (e) { /* 隐私模式忽略 */ }
    renderAll();
  }
  function updateThemeToggle() {
    var label = document.querySelector('#theme-toggle .theme-label');
    if (label) label.textContent = isDark() ? '浅色' : '深色';
    $('theme-toggle').setAttribute('aria-pressed', isDark() ? 'true' : 'false');
  }
  (function initTheme() {
    var stored = null;
    try { stored = localStorage.getItem('cardlab-theme'); } catch (e) {}
    if (stored === 'dark' || stored === 'light') document.documentElement.dataset.theme = stored;
  })();

  /* ---------------- SVG 卡面 ---------------- */
  function starPath(cx, cy, R, r) {
    var pts = [];
    for (var i = 0; i < 10; i++) {
      var ang = -Math.PI / 2 + i * Math.PI / 5;
      var rad = i % 2 === 0 ? R : r;
      pts.push((cx + rad * Math.cos(ang)).toFixed(1) + ',' + (cy + rad * Math.sin(ang)).toFixed(1));
    }
    return 'M' + pts.join(' L') + ' Z';
  }

  function shapeMarkup(shapeKey, fill) {
    var stroke = isDark() ? 'rgba(255,255,255,.25)' : 'rgba(20,20,20,.16)';
    var sw = 2.2;
    switch (shapeKey) {
      case 'circle':
        return '<circle cx="50" cy="50" r="38" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '"/>';
      case 'triangle':
        return '<path d="M50 13 L89 85 L11 85 Z" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linejoin="round"/>';
      case 'square':
        return '<rect x="15" y="15" width="70" height="70" rx="10" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '"/>';
      case 'diamond':
        return '<path d="M50 9 L91 50 L50 91 L9 50 Z" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linejoin="round"/>';
      case 'star':
        return '<path d="' + starPath(50, 50, 41, 17.5) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.6" stroke-linejoin="round"/>';
      case 'heart':
        return '<path d="M50 83 C19 60 11 42 22 28 C31 17 46 21 50 35 C54 21 69 17 78 28 C89 42 81 60 50 83 Z" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + sw + '" stroke-linejoin="round"/>';
      default:
        return '<circle cx="50" cy="50" r="38" fill="' + fill + '"/>';
    }
  }

  function glyphHTML(colorKey, shapeKey, px) {
    var hex = cardHex({ color: colorKey });
    return '<span class="glyph" style="width:' + px + 'px;height:' + px + 'px"><svg viewBox="0 0 100 100" role="img" aria-label="' +
      (L.colorOf(colorKey) ? L.colorOf(colorKey).word : '') + (L.shapeOf(shapeKey) ? L.shapeOf(shapeKey).word : '') +
      '">' + shapeMarkup(shapeKey, hex) + '</svg></span>';
  }

  function cardTileHTML(card, glyphPx, tileCls) {
    var name = (L.colorOf(card.color) ? L.colorOf(card.color).word : '') + (L.shapeOf(card.shape) ? L.shapeOf(card.shape).word : '');
    return '<span class="mini-card ' + (tileCls || '') + '" title="' + name + '">' + glyphHTML(card.color, card.shape, glyphPx) + '</span>';
  }

  function typeTileHTML(colorKey, shapeKey, px) {
    return '<span class="dl-glyph">' + glyphHTML(colorKey, shapeKey, px) + '</span>';
  }

  var SUBSCRIPTS = ['₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉', '₁₀', '₁₁', '₁₂'];
  function physicalLabel(deck, card) {
    var base = (L.colorOf(card.color) ? L.colorOf(card.color).name : '?') + (L.shapeOf(card.shape) ? L.shapeOf(card.shape).name : '?');
    var same = deck.filter(function (c) { return c.color === card.color && c.shape === card.shape; });
    if (same.length <= 1) return base;
    var idx = same.indexOf(card);
    return base + (SUBSCRIPTS[idx] || ('#' + (idx + 1)));
  }

  function circled(n) { return n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : '(' + n + ')'; }

  function clampInt(v, lo, hi, dflt) {
    var n = parseInt(v, 10);
    if (isNaN(n)) return dflt;
    return Math.max(lo, Math.min(hi, n));
  }

  /* ---------------- Toast / 高亮 ---------------- */
  var toastTimer = null;
  function showToast(msg) {
    var t = $('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2000);
  }
  function flashCond(id) {
    var el = document.querySelector('.cond-item[data-cid="' + id + '"]');
    if (!el) return;
    el.classList.add('flash');
    try { el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
    setTimeout(function () { el.classList.remove('flash'); }, 1100);
  }

  /* ---------------- 静态控件填充 / 同步 ---------------- */
  function colorOptions(withAny) {
    return (withAny ? '<option value="">颜色不限</option>' : '') +
      L.COLORS.map(function (c) { return '<option value="' + c.key + '">' + c.word + '</option>'; }).join('');
  }
  function shapeOptions(withAny) {
    return (withAny ? '<option value="">形状不限</option>' : '') +
      L.SHAPES.map(function (s) { return '<option value="' + s.key + '">' + s.word + '</option>'; }).join('');
  }
  function populateStaticOptions() {
    $('new-color').innerHTML = colorOptions(false);
    $('new-color').value = 'red';
    $('new-shape').innerHTML = shapeOptions(false);
    $('new-shape').value = 'circle';
    $('target-color').innerHTML = colorOptions(true);
    $('target-shape').innerHTML = shapeOptions(true);
    $('cond-color').innerHTML = colorOptions(true);
    $('cond-shape').innerHTML = shapeOptions(true);
  }

  function renderPositionOptions() {
    var posOpts = '';
    var numOpts = '';
    for (var p = 1; p <= state.K; p++) {
      posOpts += '<option value="' + p + '">第 ' + p + ' 抽</option>';
      numOpts += '<option value="' + p + '">' + p + '</option>';
    }
    $('cond-pos').innerHTML = posOpts;
    $('cond-from').innerHTML = numOpts;
    $('cond-to').innerHTML = numOpts;
  }

  function syncCondFormVisibility() {
    var scope = condForm.scope;
    document.querySelectorAll('.cb-pos-only').forEach(function (el) { el.hidden = scope !== 'pos'; });
    document.querySelectorAll('.cb-span-only').forEach(function (el) { el.hidden = scope !== 'span'; });
    document.querySelectorAll('.cb-count-only').forEach(function (el) {
      el.hidden = !(scope === 'span' && condForm.mode === 'count');
    });
  }

  function setSelect(id, val) { var el = $(id); if (el) el.value = String(val); }

  function syncStaticControls() {
    $('k-value').textContent = String(state.K);
    setSelect('target-color', state.target.color || '');
    setSelect('target-shape', state.target.shape || '');
    setSelect('cond-color', condForm.color || '');
    setSelect('cond-shape', condForm.shape || '');
    setSelect('cond-pos', condForm.pos);
    setSelect('cond-from', condForm.from);
    setSelect('cond-to', condForm.to);
    setSelect('cond-mode', condForm.mode);
    setSelect('cond-op', condForm.op);
    $('cond-value').value = condForm.value;
    setSelect('mc-trials', state.mc.trials);
    $('mc-seed').value = state.mc.seed;
    document.querySelectorAll('input[name="cond-scope"]').forEach(function (r) {
      r.checked = (r.value === condForm.scope);
    });
    syncCondFormVisibility();
    $('target-hint').textContent = '当前预测：第 ' + state.target.pos + ' 抽抽到「' + targetPhrase() +
      '」。机会按全部幸存序列中该位置的命中比例计算。';
  }

  function targetPhrase() {
    var f = state.target;
    if (!f.color && !f.shape) return '任意卡';
    return L.typePhrase(f);
  }

  /* ---------------- 分析 ---------------- */
  function analyze(mode) {
    var res = L.solve(state.deck, state.K, mode, state.conds, state.target);
    var conflicts = L.findConflicts(state.deck, state.K, mode, state.conds);
    var mc = L.runTrials(state.deck, state.K, mode, state.conds, state.target, {
      trials: state.mc.trials, seed: state.mc.seed, logLimit: 12
    });
    return { res: res, conflicts: conflicts, mc: mc };
  }

  /* ---------------- 矛盾原因解释 ---------------- */
  function conflictReason(conds) {
    // 情形 A：同一抽上的若干单抽观察
    if (conds.length && conds.every(function (c) { return c.kind === 'pos' && c.pos === conds[0].pos; })) {
      var pos = conds[0].pos;
      var colors = [], shapes = [];
      conds.forEach(function (c) {
        if (c.color && colors.indexOf(c.color) < 0) colors.push(c.color);
        if (c.shape && shapes.indexOf(c.shape) < 0) shapes.push(c.shape);
      });
      if (colors.length > 1) {
        return '第 ' + pos + ' 抽不可能同时是' + colors.map(function (k) { return L.colorOf(k).word; }).join('、') +
          '——一张卡只有一种颜色。';
      }
      if (shapes.length > 1) {
        return '第 ' + pos + ' 抽不可能同时是' + shapes.map(function (k) { return L.shapeOf(k).word; }).join('、') +
          '——一张卡只有一种形状。';
      }
      var merged = { color: colors[0] || null, shape: shapes[0] || null };
      if (merged.color || merged.shape) {
        var exists = state.deck.some(function (c) { return L.matchesFilter(c, merged); });
        if (!exists) {
          var detail = [];
          if (merged.color) {
            var cs = state.deck.filter(function (c) { return c.color === merged.color; });
            detail.push('牌库里的' + L.colorOf(merged.color).word + '卡是：' +
              (cs.length ? cs.map(function (c) { return L.shapeOf(c.shape).word; }).join('、') : '没有'));
          }
          if (merged.shape) {
            var ss = state.deck.filter(function (c) { return c.shape === merged.shape; });
            detail.push('牌库里的' + L.shapeOf(merged.shape).word + '卡是：' +
              (ss.length ? ss.map(function (c) { return L.colorOf(c.color).word; }).join('、') : '没有'));
          }
          return '牌库中没有「' + L.typePhrase(merged) + '」的卡。' + detail.join('；') + '，所以这些记录无法落在同一次抽取上。';
        }
      }
    }
    // 情形 B：跨步计数超出位置数等
    for (var i = 0; i < conds.length; i++) {
      var c = conds[i];
      if (c.kind === 'span' && c.mode === 'count') {
        var len = Math.max(0, Math.min(c.to, state.K) - Math.max(1, c.from) + 1);
        if (c.op === '=' && c.value > len) {
          return '第 ' + c.from + '–' + c.to + ' 抽只有 ' + len + ' 个位置，「' + L.condLabel(c) + '」要求出现 ' + c.value + ' 次，位置不够。';
        }
        if (c.op === '>=' && c.value > len) {
          return '第 ' + c.from + '–' + c.to + ' 抽只有 ' + len + ' 个位置，不可能至少出现 ' + c.value + ' 次。';
        }
      }
      if (c.kind === 'pos' && (c.pos < 1 || c.pos > state.K)) {
        return '记录指向第 ' + c.pos + ' 抽，但当前只模拟 ' + state.K + ' 抽，该记录没有对应的抽取位置。';
      }
    }
    return '这组记录联合起来对抽取序列的要求没有交集，不能同时成立：' +
      conds.map(function (c) { return '「' + L.condLabel(c) + '」'; }).join('；') + '。';
  }

  function conflictHTML(group) {
    var refs = group.conds.map(function (c) {
      var idx = state.conds.findIndex(function (x) { return x.id === c.id; });
      return '<span class="rec-ref">' + circled(idx + 1) + '</span>「' + L.condLabel(c) + '」';
    }).join(' 与 ');
    var title = group.conds.length === 1 ? '这条记录自身无解' : '这组记录没有共同结果';
    return '<li class="conflict-item"><div class="conflict-records">' + title + '：' + refs +
      '</div><span class="conflict-reason">' + conflictReason(group.conds) + '</span></li>';
  }

  /* ---------------- 渲染：牌库 ---------------- */
  function renderDeck() {
    $('deck-list').innerHTML = state.deck.map(function (c, i) {
      return '<div class="deck-card">' +
        '<div class="deck-glyph">' + cardTileHTML(c, 30) + '</div>' +
        '<div class="deck-attrs">' +
          '<select data-card-attr="color" data-id="' + c.id + '" aria-label="第 ' + (i + 1) + ' 张卡的颜色">' +
            L.COLORS.map(function (col) { return '<option value="' + col.key + '"' + (c.color === col.key ? ' selected' : '') + '>' + col.word + '</option>'; }).join('') +
          '</select>' +
          '<select data-card-attr="shape" data-id="' + c.id + '" aria-label="第 ' + (i + 1) + ' 张卡的形状">' +
            L.SHAPES.map(function (s) { return '<option value="' + s.key + '"' + (c.shape === s.key ? ' selected' : '') + '>' + s.word + '</option>'; }).join('') +
          '</select>' +
        '</div>' +
        '<div class="deck-ops">' +
          '<button class="icon-btn-sm" type="button" data-act="dup-card" data-id="' + c.id + '" title="复制这张卡（制造重复卡）" aria-label="复制第 ' + (i + 1) + ' 张卡">' + ICONS.copy + '</button>' +
          '<button class="icon-btn-sm danger" type="button" data-act="del-card" data-id="' + c.id + '" title="删除这张卡" aria-label="删除第 ' + (i + 1) + ' 张卡"' + (state.deck.length <= 1 ? ' disabled' : '') + '>' + ICONS.trash + '</button>' +
        '</div></div>';
    }).join('');
  }

  /* ---------------- 渲染：观察记录 ---------------- */
  function renderCondList(analyses) {
    var list = $('cond-list');
    if (!state.conds.length) {
      list.innerHTML = '<li class="cond-empty">还没有观察记录——此刻所有抽法都等可能。用上面的表单或「课堂一键笔」添加第一笔信息。</li>';
      return;
    }
    var conflictIds = new Set();
    Object.keys(analyses).forEach(function (mode) {
      analyses[mode].conflicts.forEach(function (g) { g.condIds.forEach(function (id) { conflictIds.add(id); }); });
    });
    list.innerHTML = state.conds.map(function (c, i) {
      var tag = c.kind === 'pos' ? '单抽观察' : (c.mode === 'exists' ? '跨步·至少一次' : '跨步·总数');
      return '<li class="cond-item' + (conflictIds.has(c.id) ? ' is-conflict' : '') + '" data-cid="' + c.id + '">' +
        '<span class="cond-badge">' + circled(i + 1) + '</span>' +
        '<div class="cond-text"><span class="cond-scope-tag">' + tag + '</span>' + L.condLabel(c) + '</div>' +
        '<button class="cond-del" type="button" data-act="cond-del" data-id="' + c.id + '" aria-label="撤回记录 ' + (i + 1) + '">' + ICONS.x + ' 撤回</button>' +
        '</li>';
    }).join('');
  }

  /* ---------------- 渲染：预测位置分段 ---------------- */
  function renderTargetSeg() {
    $('target-pos').innerHTML = Array.from({ length: state.K }, function (_, i) {
      var p = i + 1;
      return '<button class="seg-btn" type="button" data-act="target-pos" data-p="' + p + '" aria-pressed="' +
        (state.target.pos === p ? 'true' : 'false') + '">第 ' + p + ' 抽</button>';
    }).join('');
  }

  /* ---------------- 渲染：单个模式面板 ---------------- */
  function renderPanel(mode, a) {
    var m = MODE_META[mode];
    var r = a.res, cf = a.conflicts, mc = a.mc;
    var host = $('panel-' + mode);

    var head = '<header class="mp-head"><span class="mp-icon">' + m.icon + '</span>' +
      '<div class="mp-titles"><h3>' + m.title + '</h3><p>' + m.rule + '</p></div>' +
      '<span class="mp-tag">' + m.tag + '</span></header>';

    var body = '<div class="mp-body">';

    // 配置问题（不放回 K>n / 空牌库）
    if (r.emptyDeck) {
      body += '<div class="setup-warn">' + ICONS.warn + '<span>牌库是空的，请先在第 1 步添加至少一张试卡。</span></div>';
      body += heroHTML(r, true);
      body += '</div>';
      host.innerHTML = head + body;
      return;
    }
    if (r.setupInvalid) {
      body += '<div class="setup-warn">' + ICONS.warn + '<span>' + m.title +
        '需要从 <b>' + state.deck.length + '</b> 张卡中依次抽出 <b>' + state.K +
        '</b> 张不同的卡（抽数 &gt; 牌库张数），无法完成。请增加试卡或把抽取张数调小。</span></div>';
      body += heroHTML(r, true);
      body += mcHTML(mc, r);
      body += '</div>';
      host.innerHTML = head + body;
      return;
    }

    // 矛盾横幅
    if (r.feasible === 0) {
      body += '<div class="conflict"><div class="conflict-head">' + ICONS.warn +
        '<span>观察矛盾：没有任何共同结果（无解）</span></div>' +
        '<ul class="conflict-groups">' + cf.map(conflictHTML).join('') + '</ul></div>';
    } else if (cf.length) {
      // 理论上 feasible>0 时 findConflicts 必为空，这里防御性处理
      body += '<div class="conflict">...</div>';
    }

    body += heroHTML(r, false);
    body += distHTML(r);
    body += situationsHTML(r);
    body += mcHTML(mc, r);
    body += '</div>';

    host.innerHTML = head + body;
  }

  function heroHTML(r, unavailable) {
    var f = state.target;
    var dot = f.color ? '<span class="dot" style="background:' + cardHex({ color: f.color }) + '"></span>' : '';
    var q = '<div class="mp-q">第 ' + state.target.pos + ' 抽抽到 <span class="q-target">' + dot + targetPhrase() + '</span> 的机会</div>';

    var fracRow;
    if (unavailable || r.setupInvalid || r.emptyDeck) {
      fracRow = '<div class="mp-frac-row"><span class="mp-frac is-none">—</span><span class="mp-pct">无法抽取</span></div>';
    } else if (r.feasible === 0) {
      fracRow = '<div class="mp-frac-row"><span class="mp-frac is-none">无解</span><span class="mp-pct">0 / 0</span></div>';
    } else {
      var ft = L.fracText(r.targetHits, r.feasible);
      var pct = L.pctText(r.targetHits, r.feasible);
      var fillColor = f.color ? 'background:' + cardHex({ color: f.color }) + ';' : '';
      var width = (100 * r.targetHits / r.feasible).toFixed(2);
      fracRow = '<div class="mp-frac-row">' +
        '<span class="mp-frac">' + ft + '</span>' +
        '<span class="mp-pct">' + pct + '</span>' +
        '<span class="mp-formula">命中 ' + r.targetHits + ' / 幸存 ' + r.feasible + '</span></div>' +
        '<div class="prob-bar" role="img" aria-label="目标机会 ' + ft + '，约 ' + pct + '">' +
        '<div class="prob-fill' + (f.color ? '' : ' mode-fill') + '" style="width:' + width + '%;' + fillColor + '"></div></div>' +
        '<div class="prob-bar-labels"><span>0</span><span>等可能幸存序列中的比例</span><span>1</span></div>';
    }

    var tiles = '<div class="mp-tiles">' +
      '<div class="stat-tile"><span class="stat-v">' + (unavailable ? '—' : r.total) + '</span><span class="stat-k">全部等可能抽法</span></div>' +
      '<div class="stat-tile is-highlight"><span class="stat-v">' + (unavailable ? '—' : r.feasible) + '</span><span class="stat-k">仍符合观察的组合数</span></div>' +
      '<div class="stat-tile"><span class="stat-v">' + (unavailable ? '—' : r.groupCount) + '</span><span class="stat-k">不同可见情况</span></div>' +
      '</div>';

    return '<div class="mp-hero">' + q + fracRow + (fracRow.indexOf('prob-bar') >= 0 ? '' : '') + tiles + '</div>';
  }

  function distHTML(r) {
    if (r.feasible === 0 || !r.targetDist.length) {
      return '<div><h4 class="mp-sub">第 ' + state.target.pos + ' 抽还可能是什么</h4>' +
        '<div class="empty-note">没有幸存序列，无法给出下一抽分布。</div></div>';
    }
    var segs = r.targetDist.map(function (d) {
      var hex = cardHex(d);
      var title = (L.colorOf(d.color) ? L.colorOf(d.color).word : '') + (L.shapeOf(d.shape) ? L.shapeOf(d.shape).word : '') +
        '：权重 ' + d.weight + '（' + L.fracText(d.weight, r.feasible) + '）';
      return '<span class="stack-seg" title="' + title + '" style="width:' + (100 * d.weight / r.feasible).toFixed(2) + '%;background:' + hex + '"></span>';
    }).join('');

    var rows = r.targetDist.map(function (d) {
      var hit = L.matchesFilter({ color: d.color, shape: d.shape }, state.target);
      var name = (L.colorOf(d.color) ? L.colorOf(d.color).word : '?') + (L.shapeOf(d.shape) ? L.shapeOf(d.shape).word : '?');
      return '<li class="dl-row' + (hit ? ' is-target' : '') + '">' +
        typeTileHTML(d.color, d.shape, 18) +
        '<span class="dl-name">' + name + '</span>' +
        '<span class="dl-weight">× ' + d.weight + '</span>' +
        '<span class="dl-frac">' + L.fracText(d.weight, r.feasible) + '</span>' +
        (hit ? '<span class="dl-mark">命中目标</span>' : '') +
        '</li>';
    }).join('');

    return '<div><h4 class="mp-sub">第 ' + state.target.pos + ' 抽的加权可能 ' +
      '<span class="sub-note">条段与权重 = 该卡在「幸存序列」中出现的等可能序列数</span></h4>' +
      '<div class="stack-bar">' + segs + '</div>' +
      '<ul class="dist-legend">' + rows + '</ul></div>';
  }

  function situationsHTML(r) {
    if (r.feasible === 0) {
      return '<div><h4 class="mp-sub">仍符合观察的完整抽法</h4>' +
        '<div class="empty-note">无任何完整抽法符合全部观察。</div></div>';
    }
    var rows = r.groups.map(function (g) {
      var tp = g.parts[state.target.pos - 1];
      var hit = tp && L.matchesFilter(tp, state.target);
      var seq = g.example.map(function (c) { return cardTileHTML(c, 17, 'sm'); }).join('<span class="seq-arrow">→</span>');
      var tip = g.example.map(function (c) { return physicalLabel(state.deck, c); }).join(' → ');
      return '<li class="sit-row' + (hit ? ' is-target' : '') + '" title="物理卡示例：' + tip + '">' +
        '<span class="sit-cards">' + seq + '</span>' +
        '<span class="sit-meta"><span class="sit-weight">× ' + g.weight + '</span>' +
        (hit ? '<span class="sit-hit">命中目标</span>' : '<span class="sit-miss">不命中</span>') +
        '</span></li>';
    }).join('');

    var more = r.groupCount > r.groups.length
      ? '<li class="sit-more">共 ' + r.groupCount + ' 种可见情况，以上按权重列出最高的 ' + r.groups.length +
        ' 种；每个 ×权重 都是精确的等可能序列数。</li>'
      : '';

    return '<div><h4 class="mp-sub">仍符合观察的完整抽法 ' +
      '<span class="sub-note">按可见卡面合并重复外观</span></h4>' +
      '<ul class="sit-list">' + rows + more + '</ul></div>';
  }

  function mcHTML(mc, r) {
    var head = '<h4 class="mp-sub">固定种子实际抽取核对 <span class="sub-note">seed ' + mc.seed + ' · 每轮 ' + mc.trials + ' 次</span></h4>';
    var summary;
    if (mc.invalid) {
      summary = '<p class="empty-note">当前配置无法生成实际抽取（' +
        (mc.reason === 'K-gt-n' ? '不放回抽数超过牌库张数' : '牌库为空') + '）。</p>';
    } else if (mc.survivors === 0) {
      summary = '<p class="mc-summary">已实际抽取 <b>' + mc.trials + '</b> 次，种子 <b>' + mc.seed +
        '</b>：没有序列通过当前观察。准确枚举为 <span class="mc-tag-exact">' +
        (r.feasible > 0 ? L.fracText(r.targetHits, r.feasible) + '（' + L.pctText(r.targetHits, r.feasible) + '）' : '无解') +
        '</span>；可增大试抽次数或更换种子再核对。</p>';
    } else {
      var emp = 100 * mc.hits / mc.survivors;
      var exact = r.feasible > 0 ? 100 * r.targetHits / r.feasible : null;
      var delta = exact == null ? null : emp - exact;
      var deltaCls = delta == null ? '' : (Math.abs(delta) <= 8 ? 'near' : 'far');
      summary = '<p class="mc-summary">' +
        '实际抽取中 <b>' + mc.survivors + '</b> / ' + mc.trials + ' 条通过观察；其中目标命中 <b>' + mc.hits +
        '</b> 条，核对频率 <b>' + (mc.hits / mc.survivors).toFixed(3) + '</b>（' + emp.toFixed(1) + '%）。' +
        '准确值 <span class="mc-tag-exact">' + L.fracText(r.targetHits, r.feasible) + ' = ' + L.pctText(r.targetHits, r.feasible) + '</span>' +
        (delta == null ? '' : '；偏差 <span class="mc-delta ' + deltaCls + '">' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + ' pp</span>') +
        '。抽样波动正常，试抽次数不改变准确结果。</p>';
    }

    var tableRows = mc.log.map(function (row) {
      var seq = row.seq.map(function (c) { return cardTileHTML(c, 15, 'sm'); }).join('<span class="seq-arrow">→</span>');
      return '<tr class="' + (row.ok ? '' : 'mc-fail') + '">' +
        '<td>' + row.n + '</td>' +
        '<td><span class="mc-seq">' + seq + '</span></td>' +
        '<td>' + (row.ok ? '<span class="mc-flag yes">✓ 符合</span>' : '<span class="mc-flag no">✕ 不符</span>') + '</td>' +
        '<td>' + (row.targetHit ? '<span class="mc-flag target">● 命中</span>' : '<span class="mc-flag" style="color:var(--ink-3)">—</span>') + '</td>' +
        '</tr>';
    }).join('');

    var details = '<details class="mc-details"><summary>查看前 ' + mc.log.length + ' 次实际抽法记录（固定种子可复现）</summary>' +
      '<div class="mc-table-wrap"><table class="mc-table"><thead><tr>' +
      '<th>#</th><th>实际抽法（按顺序）</th><th>符合观察</th><th>命中目标</th>' +
      '</tr></thead><tbody>' + tableRows + '</tbody></table></div></details>';

    return '<div class="mp-mc">' + head + summary + details + '</div>';
  }

  /* ---------------- 总渲染 ---------------- */
  function renderAll() {
    renderPositionOptions();
    syncStaticControls();
    var analyses = { without: analyze('without'), with: analyze('with') };
    renderDeck();
    renderCondList(analyses);
    renderTargetSeg();
    renderPanel('without', analyses.without);
    renderPanel('with', analyses.with);
    updateThemeToggle();
  }

  /* ---------------- 状态操作 ---------------- */
  function nextCond() { return { id: nextCondId() }; }

  function changeK(delta) {
    var k = Math.max(1, Math.min(6, state.K + delta));
    if (k === state.K) return;
    state.K = k;
    state.target.pos = Math.min(state.target.pos, state.K);
    state.conds.forEach(function (c) {
      if (c.kind === 'pos') c.pos = Math.min(c.pos, state.K);
      else {
        c.from = Math.min(c.from, state.K);
        c.to = Math.min(c.to, state.K);
        if (c.from > c.to) c.from = c.to;
      }
    });
    condForm.pos = Math.min(condForm.pos, state.K);
    condForm.from = Math.min(condForm.from, state.K);
    condForm.to = Math.min(condForm.to, state.K);
    if (condForm.from > condForm.to) condForm.from = condForm.to;
    renderAll();
  }

  function loadPreset(key) {
    var p = L.PRESETS[key];
    if (!p) return;
    state.deck = p.cards.map(function (c) { return newCard(c.color, c.shape); });
    if (key === 'sample') {
      state.K = 2;
      state.target = { pos: 2, color: 'blue', shape: null };
      state.conds = [{ id: nextCondId(), kind: 'pos', pos: 1, color: 'red', shape: null }];
      condForm.scope = 'pos'; condForm.pos = 1;
      condForm.color = ''; condForm.shape = '';
    }
    renderAll();
  }

  function addCardFromForm() {
    if (state.deck.length >= 12) { showToast('试卡最多 12 张，保证枚举即时完成'); return; }
    state.deck.push(newCard($('new-color').value, $('new-shape').value));
    renderAll();
  }

  function duplicateCard(id) {
    var c = state.deck.find(function (x) { return x.id === id; });
    if (!c) return;
    if (state.deck.length >= 12) { showToast('试卡最多 12 张'); return; }
    state.deck.push(newCard(c.color, c.shape));
    renderAll();
  }

  function removeCard(id) {
    if (state.deck.length <= 1) { showToast('牌库至少保留一张试卡'); return; }
    state.deck = state.deck.filter(function (x) { return x.id !== id; });
    renderAll();
  }

  function addCondObject(c) {
    var key = L.condSemanticKey(c);
    var existing = state.conds.find(function (x) { return L.condSemanticKey(x) === key; });
    if (existing) { flashCond(existing.id); showToast('这条观察已经在记录里了，无需重复添加'); return; }
    state.conds.push(c);
    renderAll();
    flashCond(c.id);
  }

  function addCondFromForm() {
    var c;
    if (condForm.scope === 'pos') {
      if (!condForm.color && !condForm.shape) { showToast('请至少选择一种颜色或形状'); return; }
      c = { id: nextCondId(), kind: 'pos', pos: clampInt(condForm.pos, 1, state.K, 1), color: condForm.color || null, shape: condForm.shape || null };
    } else {
      if (!condForm.color && !condForm.shape) { showToast('请至少选择一种颜色或形状'); return; }
      var from = clampInt(condForm.from, 1, state.K, 1);
      var to = clampInt(condForm.to, 1, state.K, state.K);
      if (from > to) { var t = from; from = to; to = t; }
      c = {
        id: nextCondId(), kind: 'span', from: from, to: to,
        match: { color: condForm.color || null, shape: condForm.shape || null },
        mode: condForm.mode, op: condForm.op,
        value: clampInt(condForm.value, 0, state.K + 2, 1)
      };
    }
    condForm.color = '';
    condForm.shape = '';
    addCondObject(c);
  }

  function removeCond(id) {
    state.conds = state.conds.filter(function (c) { return c.id !== id; });
    renderAll();
  }

  function quickAction(q) {
    if (q === 'reset') { loadPreset('sample'); showToast('已恢复课堂样例：2 红圆 + 1 蓝三角，且已知第一次为红色'); return; }
    if (q === 'clear') { state.conds = []; renderAll(); showToast('已清空全部观察，两栏恢复为无条件推断'); return; }
    if (q === 'red1') {
      addCondObject({ id: nextCondId(), kind: 'pos', pos: 1, color: 'red', shape: null });
    } else if (q === 'tri1') {
      addCondObject({ id: nextCondId(), kind: 'pos', pos: 1, color: null, shape: 'triangle' });
    } else if (q === 'span-tri') {
      addCondObject({
        id: nextCondId(), kind: 'span', from: 1, to: Math.max(1, Math.min(2, state.K)),
        match: { color: null, shape: 'triangle' }, mode: 'exists', op: '=', value: 1
      });
    } else if (q === 'count-red2') {
      addCondObject({
        id: nextCondId(), kind: 'span', from: 1, to: Math.max(1, Math.min(2, state.K)),
        match: { color: 'red', shape: null }, mode: 'count', op: '=', value: 2
      });
    }
  }

  /* ---------------- 事件委托 ---------------- */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;
    switch (act) {
      case 'theme-toggle': toggleTheme(); break;
      case 'preset': loadPreset(btn.dataset.preset); break;
      case 'add-card': addCardFromForm(); break;
      case 'dup-card': duplicateCard(btn.dataset.id); break;
      case 'del-card': removeCard(btn.dataset.id); break;
      case 'k-step': changeK(parseInt(btn.dataset.delta, 10) || 1); break;
      case 'target-pos': state.target.pos = parseInt(btn.dataset.p, 10); renderAll(); break;
      case 'cond-add': addCondFromForm(); break;
      case 'cond-del': removeCond(btn.dataset.id); break;
      case 'quick': quickAction(btn.dataset.q); break;
      default: break;
    }
  });

  // 牌库行内的颜色 / 形状下拉
  document.addEventListener('change', function (e) {
    var sel = e.target.closest('[data-card-attr]');
    if (!sel) return;
    var card = state.deck.find(function (x) { return x.id === sel.dataset.id; });
    if (!card) return;
    card[sel.dataset.attr] = sel.value;
    renderAll();
  });

  // 构建器 / 预测 / 核对控件的双向绑定
  function onBoundInput(e) {
    var el = e.target.closest('[data-bind]');
    if (!el) return;
    var key = el.dataset.bind;
    var val = el.value;
    switch (key) {
      case 'condScope': condForm.scope = val; syncCondFormVisibility(); return; // 单选变化无需全量重绘
      case 'condPos': condForm.pos = clampInt(val, 1, state.K, 1); break;
      case 'condFrom': condForm.from = clampInt(val, 1, state.K, 1); break;
      case 'condTo': condForm.to = clampInt(val, 1, state.K, state.K); break;
      case 'condMode': condForm.mode = val; syncCondFormVisibility(); return;
      case 'condOp': condForm.op = val; break;
      case 'condValue':
        if (val === '') return;
        condForm.value = clampInt(val, 0, state.K + 2, 1);
        break;
      case 'condColor': condForm.color = val || ''; break;
      case 'condShape': condForm.shape = val || ''; break;
      case 'targetColor': state.target.color = val || null; break;
      case 'targetShape': state.target.shape = val || null; break;
      case 'mcTrials': state.mc.trials = parseInt(val, 10) || 1000; break;
      case 'mcSeed':
        if (val === '') return;
        state.mc.seed = parseInt(val, 10) || 20261203;
        break;
      default: return;
    }
    renderAll();
  }
  document.addEventListener('change', onBoundInput);
  document.addEventListener('input', onBoundInput);

  /* ---------------- 启动 ---------------- */
  populateStaticOptions();
  renderAll();

  // 可选的课堂深链钩子：index.html#conflict 直接呈现「第一次红 + 第一次三角形」的无解幕
  try {
    var hash = (location.hash || '').replace('#', '');
    if (hash === 'conflict') quickAction('tri1');
    else if (hash === 'span-tri') quickAction('span-tri');
    else if (hash === 'count-red2') quickAction('count-red2');
  } catch (e) { /* 无 hash 时保持默认课堂样例 */ }
})();
