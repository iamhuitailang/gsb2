/*
 * 界面层：所有渲染都由纯引擎的状态（grid.layers + pos）推导，
 * 不另存“显示态”，所以撤销、重放、重开导入能与纸面严格对上。
 */
(function () {
  'use strict';

  const $ = function (sel) { return document.querySelector(sel); };
  const STORAGE_KEY = 'typewriter-layers-autosave-v1';
  const ACTION_LABELS = {
    type: '打字',
    back: '回格',
    forward: '前进',
    newline: '换行',
    erase: '清除顶层',
  };
  const CHARS = ['a', 'b', 'c', 'e', 'o', 'n', '1', '2'];

  // ---- 运行时状态 ----
  let doc = TW.createState();       // 当前纸面（log 为唯一事实源）
  let replayIndex = 0;              // 重放到第几步；等于 log.length 表示在最新
  let replaySteps = [TW.cloneState(doc)];
  let replayBells = [null];
  let selected = null;              // 解剖面板选中的格 {r,c}
  let snapshots = [null, null];
  let undoStack = [];
  let redoStack = [];
  let lastBell = '';

  // ============================================================
  // 状态变更
  // ============================================================

  function inReplay() { return replayIndex < doc.log.length; }

  function shownState() {
    return replaySteps[replayIndex] || doc;
  }

  function pushUndo() {
    undoStack.push(TW.cloneState(doc));
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
  }

  /** 在当前纸面上敲一个键（始终作用于“最新”纸面）。 */
  function doAction(action) {
    pushUndo();
    const r = TW.applyAction(doc, action);
    rebuildReplay();
    replayIndex = doc.log.length; // 回到最新
    lastBell = r.bell || '';
    if (r.bell) flashBell(r.message);
    persist();
    render();
  }

  function undo() {
    if (undoStack.length === 0) return;
    redoStack.push(TW.cloneState(doc));
    doc = undoStack.pop();
    rebuildReplay();
    replayIndex = doc.log.length;
    persist();
    render();
  }

  function redo() {
    if (redoStack.length === 0) return;
    undoStack.push(TW.cloneState(doc));
    doc = redoStack.pop();
    rebuildReplay();
    replayIndex = doc.log.length;
    persist();
    render();
  }

  function rebuildReplay() {
    const r = TW.replay(doc.log, doc.rows, doc.cols);
    replaySteps = r.steps;
    replayBells = r.bells;
    replayIndex = Math.min(replayIndex, replaySteps.length - 1);
  }

  /** 用一段全新的动作记录替换当前纸面（样例/导入/编辑都走这里）。 */
  function replaceWith(actions, rows, cols, note, keepHistory) {
    const built = TW.replay(actions || [], rows || doc.rows, cols || doc.cols).doc;
    doc = built;
    if (!keepHistory) {
      undoStack = [];
      redoStack = [];
    }
    rebuildReplay();
    replayIndex = doc.log.length;
    selected = null;
    lastBell = '';
    persist();
    render();
    if (note) flashBell(note, true);
  }

  function loadSample(actions, note) {
    replaceWith(actions, TW.DEFAULT_ROWS, TW.DEFAULT_COLS, note);
  }

  // ============================================================
  // 渲染：纸格
  // ============================================================

  function renderGrid(state) {
    const grid = $('#grid');
    grid.innerHTML = '';
    grid.style.gridTemplateColumns = 'repeat(' + state.cols + ', 44px)';

    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const cell = state.grid[r][c];
        const info = TW.cellInfo(cell);
        const el = document.createElement('div');
        el.className = 'cell';
        if (info.composed) el.classList.add('composed');
        if (info.overstrike) el.classList.add('overstrike');
        if (state.pos.r === r && state.pos.c === c) el.classList.add('cursor');
        if (selected && selected.r === r && selected.c === c) el.classList.add('selected');
        el.dataset.r = r;
        el.dataset.c = c;
        el.title = cellTitle(r, c, info);

        if (cell.layers.length > 0) {
          const stack = document.createElement('div');
          stack.className = 'stack';
          cell.layers.forEach(function (ch) {
            const span = document.createElement('span');
            span.className = 'layer-ch';
            span.textContent = TW.isCombining(ch) ? '◌' + ch : ch;
            stack.appendChild(span);
          });
          el.appendChild(stack);

          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = cell.layers.length + '层';
          el.appendChild(badge);
        }
        grid.appendChild(el);
      }
    }
  }

  function cellTitle(r, c, info) {
    const parts = ['格(' + r + ',' + c + ')'];
    if (info.layers.length === 0) {
      parts.push('空格');
    } else {
      parts.push('纸面：' + (info.visual || '空白'));
      parts.push('层次：' + info.layers.map(function (ch, i) {
        return '第' + (i + 1) + '击=' + (TW.isCombining(ch) ? '附加记号' : ch);
      }).join('，'));
      parts.push(info.composed ? '渲染规则：基底+记号合成一个符号'
        : info.overstrike ? '渲染规则：多簇重影叠印' : '渲染规则：单层');
    }
    return parts.join('\n');
  }

  function renderStatus(state) {
    $('#cursor-status').textContent =
      '下一次落字：第 ' + (state.pos.r + 1) + ' 行 · 第 ' + (state.pos.c + 1) + ' 格';
    const bellEl = $('#bell-status');
    bellEl.textContent = lastBell ? TW.BELL_MESSAGES[lastBell] : '';
  }

  // ============================================================
  // 渲染：格子解剖（纸面外观 vs 打印层次）
  // ============================================================

  function renderInspector(state) {
    const host = $('#inspector');
    if (!selected) {
      host.innerHTML = '<p class="muted">点纸面上的一格，看它叠了几层。</p>';
      return;
    }
    const { r, c } = selected;
    const cell = state.grid[r][c];
    const info = TW.cellInfo(cell);
    let tag = '<span class="tag empty">空格</span>';
    if (info.composed) tag = '<span class="tag composed">合成符号</span>';
    else if (info.overstrike) tag = '<span class="tag overstrike">重影叠印</span>';
    else if (info.layers.length) tag = '<span class="tag">单层</span>';

    const layersHtml = info.layers.length
      ? '<ul class="layer-stack">' + info.layers.map(function (ch, i) {
          const top = i === info.layers.length - 1;
          const role = TW.isCombining(ch) ? '附加记号' : '基底字符';
          return '<li><span class="order">第 ' + (i + 1) + ' 击</span>' +
            '<span class="ch">' + (TW.isCombining(ch) ? '◌' + ch : ch) + '</span>' +
            '<span class="role">' + role + (top ? ' · 最上层（清除先去它）' : '') + '</span></li>';
        }).join('') + '</ul>'
      : '<p class="muted">没有任何打印层。</p>';

    host.innerHTML =
      '<div class="inspect-pos">格坐标 (' + r + ', ' + c + ')</div>' +
      '<div class="visual-box"><span>' + (info.visual || '　') + '</span>' + tag + '</div>' +
      '<p class="muted" style="margin:0 0 6px">读者在纸上看到的字（visual，由层次推导）</p>' +
      layersHtml;
  }

  // ============================================================
  // 渲染：按键记录与重放
  // ============================================================

  function renderLog(state) {
    const list = $('#log-list');
    list.innerHTML = '';
    state.log.forEach(function (action, i) {
      const li = document.createElement('li');
      if (i >= replayIndex) li.classList.add('future');
      if (i === replayIndex) li.classList.add('next');

      const idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = '#' + (i + 1);
      li.appendChild(idx);

      const typeSel = document.createElement('select');
      Object.keys(ACTION_LABELS).forEach(function (t) {
        const opt = document.createElement('option');
        opt.value = t;
        opt.textContent = ACTION_LABELS[t];
        if (t === action.type) opt.selected = true;
        typeSel.appendChild(opt);
      });
      li.appendChild(typeSel);

      const chInput = document.createElement('input');
      chInput.value = action.ch || '';
      chInput.maxLength = 2;
      chInput.style.width = '56px';
      chInput.disabled = action.type !== 'type';
      li.appendChild(chInput);

      if (replayBells[i + 1]) {
        const flag = document.createElement('span');
        flag.className = 'bell-flag';
        flag.textContent = '响铃';
        flag.title = TW.BELL_MESSAGES[replayBells[i + 1]];
        li.appendChild(flag);
      }

      const del = document.createElement('button');
      del.className = 'del-btn';
      del.textContent = '✕ 删除';
      del.title = '删这一键并从这里重新推演后续位置';
      li.appendChild(del);

      typeSel.addEventListener('change', function () { editAction(i, { type: typeSel.value }); });
      chInput.addEventListener('change', function () { editAction(i, { ch: chInput.value }); });
      del.addEventListener('click', function () { deleteAction(i); });

      list.appendChild(li);
    });

    $('#rp-label').textContent = replayIndex + ' / ' + state.log.length;
    const hint = $('#replay-hint');
    if (inReplay()) {
      hint.textContent = '重放中：纸面停在第 ' + replayIndex + ' 步。修改记录或敲任意键会回到最新结果。';
    } else {
      hint.textContent = '共 ' + state.log.length + ' 次按键。点 ▶ 逐步看纸面与字车如何一起变化。';
    }
  }

  function editAction(i, patch) {
    const current = doc.log[i];
    const nextActions = doc.log.map(function (a) { return Object.assign({}, a); });
    let next;
    if (patch.type) {
      // 切换动作类型：改成打字时沿用现有字符（或输入框里的新值），其余类型不带字符
      next = patch.type === 'type'
        ? { type: 'type', ch: current.ch || $('#log-list').children[i].querySelector('input').value || '' }
        : { type: patch.type };
    } else {
      next = Object.assign({}, current, patch);
    }
    if (next.type === 'type' && !next.ch) {
      flashBell('第 ' + (i + 1) + ' 个“打字”动作缺字符', false, true);
      render();
      return;
    }
    nextActions[i] = next;
    tryCommit(nextActions);
  }

  function deleteAction(i) {
    const next = doc.log.filter(function (_, idx) { return idx !== i; });
    tryCommit(next);
  }

  function appendAction() {
    const type = $('#append-type').value;
    const ch = $('#append-ch').value;
    if (type === 'type' && !ch) {
      flashBell('追加“打字”动作时要填字符', false, true);
      return;
    }
    const next = doc.log.map(function (a) { return Object.assign({}, a); });
    next.push(type === 'type' ? { type: 'type', ch: ch } : { type: type });
    tryCommit(next);
    $('#append-ch').value = '';
  }

  /** 提交改过的记录：整体重放，后续字符自然按新位置接着走。 */
  function tryCommit(actions) {
    try {
      TW.replay(actions, doc.rows, doc.cols);
    } catch (e) {
      flashBell(e.message, false, true);
      render();
      return;
    }
    pushUndo();
    replaceWith(actions, doc.rows, doc.cols, '记录已修改，后续按键按新位置重新落格。', true);
  }

  // ============================================================
  // 重放控制
  // ============================================================

  function stepReplay(delta) {
    const max = doc.log.length;
    const target = Math.max(0, Math.min(max, replayIndex + delta));
    replayIndex = target;
    lastBell = '';
    const bell = replayBells[target];
    if (bell) {
      flashBell('第 ' + target + ' 步响铃：' + TW.BELL_MESSAGES[bell], false);
    } else {
      $('#bell-status').textContent = '';
    }
    render();
  }

  // ============================================================
  // 快照对照
  // ============================================================

  function saveSnapshot(which) {
    snapshots[which] = TW.cloneState(shownState());
    persist();
    render();
  }

  function renderMiniGrid(container, state, otherState) {
    if (!state) {
      container.className = 'mini-grid empty';
      container.textContent = '未保存';
      return;
    }
    container.className = 'mini-grid';
    container.style.gridTemplateColumns = 'repeat(' + state.cols + ', 1fr)';
    container.innerHTML = '';
    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const info = TW.cellInfo(state.grid[r][c]);
        const el = document.createElement('div');
        el.className = 'mini-cell';
        if (state.pos.r === r && state.pos.c === c) el.classList.add('has-cursor');
        if (otherState) {
          const other = otherState.grid[r][c].layers.join('|');
          if (other !== state.grid[r][c].layers.join('|')) el.classList.add('diff');
        }
        if (info.visual) {
          el.textContent = info.visual;
          el.title = info.layers.map(function (ch) {
            return TW.isCombining(ch) ? '◌' + ch : ch;
          }).join(' → ');
        }
        if (info.layers.length > 1) {
          const n = document.createElement('span');
          n.className = 'n-layers';
          n.textContent = info.layers.length;
          el.appendChild(n);
        }
        container.appendChild(el);
      }
    }
  }

  function renderSnapshots() {
    renderMiniGrid($('#snap-grid-1'), snapshots[0], snapshots[1]);
    renderMiniGrid($('#snap-grid-2'), snapshots[1], snapshots[0]);

    const host = $('#snap-diff');
    if (!snapshots[0] || !snapshots[1]) {
      host.className = 'snap-diff muted';
      host.textContent = '保存两张快照后自动比较。';
      return;
    }
    const d = TW.snapshotDiff(snapshots[0], snapshots[1]);
    const rows = d.cells.map(function (x) {
      const v1 = x.before.length ? TW.cellInfo({ layers: x.before }).visual : '（空）';
      const v2 = x.after.length ? TW.cellInfo({ layers: x.after }).visual : '（空）';
      return '<tr><td>(' + x.r + ',' + x.c + ')</td><td>' +
        escapeHtml(v1) + ' <span class="muted">[' + x.before.length + '层]</span></td><td>' +
        escapeHtml(v2) + ' <span class="muted">[' + x.after.length + '层]</span></td></tr>';
    }).join('');
    host.className = 'snap-diff';
    host.innerHTML =
      '<div>差异格数：<b>' + d.cells.length + '</b>；字车位置：<b>' +
      (d.positionChanged ? '不同' : '相同') + '</b>（' +
      d.beforePos.r + ',' + d.beforePos.c + ' → ' + d.afterPos.r + ',' + d.afterPos.c + '）</div>' +
      (rows ? '<table><tr><th>格</th><th>快照① 纸面（层次数）</th><th>快照② 纸面（层次数）</th></tr>' + rows + '</table>'
        : '<p class="muted" style="margin:6px 0 0">两张纸面逐格相同。</p>');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch];
    });
  }

  // ============================================================
  // 导入 / 导出 / 存档
  // ============================================================

  function exportJson() {
    const data = TW.exportDoc(doc);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'typewriter-paper-' + Date.now() + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
    reportIo('已导出：每个非空格同时写出 visual（纸面外观）与 layers（打印层次）。', 'ok');
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = function () {
      let data;
      try {
        data = JSON.parse(reader.result);
      } catch (e) {
        reportIo('导入失败：文件不是合法 JSON。', 'err');
        return;
      }
      try {
        const r = TW.importDoc(data);
        replaceWith(r.doc.log, r.doc.rows, r.doc.cols);
        if (r.mismatches.length) {
          reportIo('已导入，但有 ' + r.mismatches.length +
            ' 格的 visual 与 layers 推不出同一个字，说明文件被改过：' +
            r.mismatches.slice(0, 3).map(function (m) {
              return '(' + m.r + ',' + m.c + ') 存的是“' + m.stored + '”，层次推出“' + m.rebuilt + '”';
            }).join('；'), 'err');
        } else {
          reportIo('导入成功：按 ' + r.doc.log.length + ' 条按键记录重放，visual 与 layers 逐格对账一致。', 'ok');
        }
      } catch (e) {
        reportIo('导入失败：' + e.message, 'err');
      }
    };
    reader.readAsText(file);
  }

  function reportIo(text, kind) {
    const el = $('#io-report');
    el.className = 'io-report ' + (kind || '');
    el.textContent = text;
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        doc: doc,
        snapshots: snapshots,
      }));
    } catch (e) { /* 隐私模式等场景下落盘失败不影响使用 */ }
  }

  function restore() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) { raw = null; }
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        if (saved.doc && Array.isArray(saved.doc.log)) {
          doc = TW.replay(saved.doc.log, saved.doc.rows, saved.doc.cols).doc;
          snapshots = (saved.snapshots || [null, null]).map(function (s) {
            return s ? TW.replay(s.log || [], s.rows, s.cols).doc : null;
          });
        }
      } catch (e) {
        doc = TW.replay(TW.SAMPLE_A).doc; // 存档损坏时退回内置样例
      }
    } else {
      doc = TW.replay(TW.SAMPLE_A).doc; // 首次打开内置样例 A
    }
    rebuildReplay();
    replayIndex = doc.log.length;
    persist(); // 首次加载也落盘，保证“关掉重开”能恢复到同一张纸
  }

  // ============================================================
  // 反馈
  // ============================================================

  let bellTimer = null;
  function flashBell(message, neutral, isError) {
    const el = $('#bell-status');
    el.textContent = message;
    el.style.color = isError ? 'var(--bell)' : (neutral ? 'var(--composed)' : 'var(--bell)');
    clearTimeout(bellTimer);
    bellTimer = setTimeout(function () {
      el.textContent = '';
      el.style.color = '';
      lastBell = '';
      renderStatus(shownState());
    }, 3200);
  }

  // ============================================================
  // 总渲染
  // ============================================================

  function render() {
    const state = shownState();
    renderGrid(state);
    renderStatus(state);
    renderInspector(state);
    renderLog(state);
    renderSnapshots();
    $('#btn-undo').disabled = undoStack.length === 0;
    $('#btn-redo').disabled = redoStack.length === 0;
  }

  // ============================================================
  // 事件绑定
  // ============================================================

  function buildCharButtons() {
    const charHost = $('#char-buttons');
    CHARS.forEach(function (ch) {
      const b = document.createElement('button');
      b.className = 'btn char-btn';
      b.textContent = ch;
      b.addEventListener('click', function () { doAction({ type: 'type', ch: ch }); });
      charHost.appendChild(b);
    });
    const markHost = $('#mark-buttons');
    TW.MARKS.forEach(function (m) {
      const b = document.createElement('button');
      b.className = 'btn char-btn';
      b.textContent = '◌' + m.ch;
      b.title = m.name + '（先回格到目标字上再敲）';
      b.addEventListener('click', function () { doAction({ type: 'type', ch: m.ch }); });
      markHost.appendChild(b);
    });
  }

  function bindEvents() {
    document.querySelectorAll('[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        doAction({ type: btn.dataset.act });
      });
    });

    $('#grid').addEventListener('click', function (e) {
      const cellEl = e.target.closest('.cell');
      if (!cellEl) return;
      const r = Number(cellEl.dataset.r);
      const c = Number(cellEl.dataset.c);
      selected = { r: r, c: c };
      render();
    });

    document.addEventListener('keydown', function (e) {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
        return;
      }
      const map = {
        Backspace: 'back',
        ArrowLeft: 'back',
        ArrowRight: 'forward',
        ' ': 'forward',
        Enter: 'newline',
        Delete: 'erase',
      };
      if (map[e.key]) {
        e.preventDefault();
        doAction({ type: map[e.key] });
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        doAction({ type: 'type', ch: e.key });
      }
    });

    $('#btn-undo').addEventListener('click', undo);
    $('#btn-redo').addEventListener('click', redo);
    $('#btn-clear-paper').addEventListener('click', function () {
      replaceWith([], doc.rows, doc.cols, '已换上一张空纸。');
    });

    $('#rp-first').addEventListener('click', function () { replayIndex = 0; render(); });
    $('#rp-prev').addEventListener('click', function () { stepReplay(-1); });
    $('#rp-next').addEventListener('click', function () { stepReplay(1); });
    $('#rp-last').addEventListener('click', function () { replayIndex = doc.log.length; render(); });
    $('#btn-append').addEventListener('click', appendAction);
    $('#append-type').addEventListener('change', function () {
      $('#append-ch').disabled = this.value !== 'type';
    });

    $('#sample-a').addEventListener('click', function () {
      loadSample(TW.SAMPLE_A, '样例A：同格两击，纸面是一个合成字；回格后“清除顶层”只剩 a。');
    });
    $('#sample-b').addEventListener('click', function () {
      loadSample(TW.SAMPLE_B, '样例B：回格换成前进，a 与附加点各落各格，不合成。');
    });
    $('#sample-ghost').addEventListener('click', function () {
      loadSample(TW.SAMPLE_GHOST, '重影样例：两个基底字符叠在同一格，保留叠印重影。');
    });

    $('#snap-1').addEventListener('click', function () { saveSnapshot(0); });
    $('#snap-2').addEventListener('click', function () { saveSnapshot(1); });
    $('#snap-clear').addEventListener('click', function () {
      snapshots = [null, null];
      persist();
      render();
    });

    $('#btn-export').addEventListener('click', exportJson);
    $('#btn-import').addEventListener('click', function () { $('#import-file').click(); });
    $('#import-file').addEventListener('change', function (e) {
      if (e.target.files[0]) importJson(e.target.files[0]);
      e.target.value = '';
    });
  }

  // ---- 启动 ----
  buildCharButtons();
  bindEvents();
  restore();
  render();
})();
