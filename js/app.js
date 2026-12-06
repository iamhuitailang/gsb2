/* 谱词对应页 —— 渲染与交互。模型见 model.js（全局 ScoreModel）。 */
(function () {
  'use strict';
  const M = window.ScoreModel;
  const STORAGE_KEY = 'score-lyric-align-v1';
  const W = 64; // 一整拍的像素宽，半拍 = 32

  const ARR_LABEL = { tutti: '齐唱', soloA: '甲独唱', soloB: '乙独唱' };
  const KEY_HUES = ['#b4512e', '#2f7fa8', '#8a5cc0', '#3d7a55', '#b0862f', '#c2547c'];

  let state = loadState();
  let undoStack = [];
  let selected = null;                 // {kind:'cell'|'syl', id}
  let arrangementFilter = 'all';
  let moveMode = false;
  let moveFrom = null;                 // {voiceId, index}

  const mainEl = document.getElementById('main');
  const infoEl = document.getElementById('infoPanel');
  const banner = document.getElementById('moveBanner');

  /* ---------------- 状态持久化与撤销 ---------------- */

  function loadState() {
    try {
      if (new URLSearchParams(location.search).has('reset')) {
        localStorage.removeItem(STORAGE_KEY);
      }
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.voices && parsed.syllables) return parsed;
      }
    } catch (e) { /* 损坏则回退样例 */ }
    return M.createSampleState();
  }
  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  }  function commit(next) {
    undoStack.push(state);
    if (undoStack.length > 60) undoStack.shift();
    state = next;
    if (selected) {
      const valid = selected.kind === 'cell'
        ? !!M.getCell(state, selected.id)
        : state.syllables.some((s) => s.id === selected.id);
      if (!valid) selected = null;
    }
    persist();
    render();
  }
  function undo() {
    const prev = undoStack.pop();
    if (!prev) return;
    state = prev;
    selected = null;
    persist();
    render();
  }

  /* ---------------- 渲染 ---------------- */

  function cellWidth(cell) { return W * cell.beats; }

  function render() {
    document.documentElement.style.setProperty('--cell-w', W + 'px');
    mainEl.innerHTML = '';
    M.VOICES.forEach((voiceId) => mainEl.appendChild(renderVoice(voiceId)));
    renderConnectors();
    renderInfoPanel();
    banner.classList.toggle('show', moveMode);
    document.getElementById('btnUndo').disabled = undoStack.length === 0;
    document.querySelectorAll('.filter-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.filter === arrangementFilter));
  }

  function renderVoice(voiceId) {
    const voice = state.voices[voiceId];
    const panel = el('div', 'voice-panel');
    panel.dataset.voice = voiceId;

    const head = el('div', 'voice-head');
    head.appendChild(el('h2', null, voice.name));
    head.appendChild(el('span', 'hint', '数字为简谱音高，「休」为休止；半拍格更矮更窄'));
    head.appendChild(el('span', 'spacer'));
    const moveBtn = el('button', moveMode ? 'active' : null, '移动段落');
    moveBtn.dataset.action = 'toggleMove';
    moveBtn.dataset.voice = voiceId;
    head.appendChild(moveBtn);
    panel.appendChild(head);

    const wrap = el('div', 'score-wrap');
    wrap.dataset.wrap = voiceId;

    /* --- 拍格行 --- */
    const row = el('div', 'cell-row');
    voice.cells.forEach((cell, index) => {
      if (index === 0) row.appendChild(insertGap(voiceId, 0));
      row.appendChild(renderCell(voiceId, cell, index));
      row.appendChild(insertGap(voiceId, index + 1));
    });
    wrap.appendChild(row);

    /* --- 歌词行：共享 / 本声部私字 两条泳道 --- */
    wrap.appendChild(renderLyricLane(voiceId, true));
    wrap.appendChild(renderLyricLane(voiceId, false));

    /* --- 缺字托盘：只收两个声部都没有锚点的孤儿私字 --- */
    const orphans = state.syllables.filter((s) => !s.shared && M.isOrphan(s));
    if (orphans.length > 0) {
      const tray = el('div', 'orphan-tray');
      tray.appendChild(el('span', 'tray-label', '缺音待接（词还在，不会被删除或代填）：'));
      orphans.forEach((s) => {
        const chip = el('span', 'syl-chip', s.text);
        chip.dataset.syl = s.id;
        chip.dataset.action = 'selectSyl';
        tray.appendChild(chip);
      });
      wrap.appendChild(tray);
    }

    panel.appendChild(wrap);
    return panel;
  }

  function insertGap(voiceId, index) {
    const g = el('div', 'insert-gap');
    g.dataset.action = 'insertGap';
    g.dataset.voice = voiceId;
    g.dataset.index = index;
    g.title = '在此插入半拍休止';
    return g;
  }

  function renderCell(voiceId, cell, index) {
    const isSel = selected && selected.kind === 'cell' && selected.id === cell.id;
    const linked = isLinkedCell(cell.id);
    const dimmed = arrangementFilter !== 'all' && state.arrangement[cell.id] !== arrangementFilter;

    const d = el('div', 'beat-cell ' + [
      cell.type,
      cell.beats < 1 ? 'half' : '',
      isSel ? 'selected' : '',
      linked ? 'linked' : '',
      dimmed ? 'dimmed' : ''
    ].filter(Boolean).join(' '));
    d.style.width = cellWidth(cell) + 'px';
    d.dataset.cell = cell.id;
    d.dataset.action = 'selectCell';

    d.appendChild(el('span', 'beat-no', M.cellBeatLabel(state, voiceId, cell.id)));

    const mode = state.arrangement[cell.id];
    const flag = el('span', 'arr-flag arr-' + mode, ARR_LABEL[mode]);
    d.appendChild(flag);

    d.appendChild(el('span', 'pitch', cell.type === 'rest' ? '休' : String(cell.pitch)));

    if (cell.beats !== 1) d.appendChild(el('span', 'beats-tag', cell.beats + '拍'));

    const ops = el('div', 'quick-ops');
    const mk = (txt, action) => {
      const b = el('button', null, txt);
      b.dataset.action = action;
      b.dataset.cell = cell.id;
      b.dataset.voice = voiceId;
      b.dataset.index = index;
      return b;
    };
    ops.appendChild(mk('+半拍休', 'insertRest'));
    ops.appendChild(mk('+半拍音', 'insertNote'));
    ops.appendChild(mk('删除', 'deleteCell'));
    d.appendChild(ops);
    return d;
  }

  function renderLyricLane(voiceId, sharedLane) {
    const voice = state.voices[voiceId];
    const lane = el('div', 'lyric-lane' + (sharedLane ? '' : ' private-lane'));
    lane.appendChild(el('span', 'lane-title', sharedLane ? '共享歌词' : voice.name + '私字'));

    const widthOf = (cell) => cellWidth(cell);
    const offsetOf = (index) => {
      let x = 0;
      for (let i = 0; i < index; i++) x += widthOf(voice.cells[i]);
      return x;
    };
    const idxOf = (id) => M.cellIndex(state, voiceId, id);

    /* --- 字 --- */
    const groups = new Map(); // 首锚 cellId -> {syllables, startIndex, endIndex}
    state.syllables
      .filter((s) => s.shared === sharedLane)
      .filter((s) => (s.anchors[voiceId] || []).length > 0)
      .sort((a, b) => a.order - b.order)
      .forEach((s) => {
        const ids = s.anchors[voiceId];
        const indices = ids.map(idxOf).filter((i) => i >= 0).sort((a, b) => a - b);
        if (indices.length === 0) return;
        const startIndex = indices[0];
        const endIndex = indices[indices.length - 1];
        const key = voice.cells[startIndex].id;
        if (!groups.has(key)) groups.set(key, { syllables: [], startIndex, endIndex });
        const g = groups.get(key);
        g.syllables.push(s);
        g.endIndex = Math.max(g.endIndex, endIndex);
      });

    groups.forEach((g) => {
      const slot = el('div', 'syl-slot');
      slot.style.left = offsetOf(g.startIndex) + 'px';
      slot.style.width = (offsetOf(g.endIndex) + widthOf(voice.cells[g.endIndex]) - offsetOf(g.startIndex)) + 'px';
      const isSmall = g.syllables.length > 1;
      g.syllables.forEach((s) => {
        const chip = el('span', 'syl-chip' + [
          isSmall ? ' small' : '',
          s.shared ? '' : ' private',
          selected && selected.kind === 'syl' && selected.id === s.id ? ' selected' : '',
          isLinkedSyl(s.id) ? ' linked' : ''
        ].filter(Boolean).join(' '));
        chip.textContent = s.text;
        chip.dataset.syl = s.id;
        chip.dataset.action = 'selectSyl';
        chip.title = (s.shared ? '共享歌词' : '本声部私字') +
          ' · ' + M.anchorRangeText(state, voiceId, s.anchors[voiceId]).text;
        if (s.shared) {
          const dot = el('span', 'shared-dot');
          dot.style.background = keyColor(s.sharedKey);
          chip.appendChild(dot);
        }
        slot.appendChild(chip);
      });
      // 拖腔：首字到末格之间画延伸线
      if (g.endIndex > g.startIndex) {
        const line = el('span', 'melisma-line');
        line.style.left = '40%';
        line.style.right = '6px';
        slot.appendChild(line);
      }
      lane.appendChild(slot);
    });

    /* --- 空缺 --- */
    if (sharedLane) {
      // 共享泳道：某共享字在另一声部有锚点、在本声部完全没锚点 -> 按拍号范围标一次空缺。
      // 逐字判定：同一音上可一字有、一字缺（b8 有「哩」缺「啰」）；
      // 拖腔字只要本声部有任何锚点就不再标空缺。
      const other = voiceId === 'A' ? 'B' : 'A';
      state.syllables.filter((s) =>
        s.shared &&
        (s.anchors[voiceId] || []).length === 0 &&
        (s.anchors[other] || []).length > 0
      ).forEach((s) => {
        const r = M.anchorRangeText(state, other, s.anchors[other]);
        const idx = voice.cells.findIndex((c) => {
          if (c.type !== 'note') return false;
          const i = M.cellIndex(state, voiceId, c.id);
          const b = M.beatAt(state, voiceId, i);
          // 区间相交（含端点相切，兼容两声部半拍错位）：本格与另一声部该字范围相接即对齐
          return b + c.beats >= r.start && b <= r.endBeat;
        });
        if (idx < 0) return;
        const cell = voice.cells[idx];
        const mark = el('div', 'gap-mark shared-gap');
        mark.dataset.cell = cell.id;
        mark.dataset.syl = s.id;
        mark.dataset.action = 'selectCell';
        mark.title = '空缺：共享字「' + s.text + '」在本声部无锚点（不自动代填，可在信息面板补接）';
        mark.textContent = '缺·' + s.text;
        mark.style.left = (offsetOf(idx) + 1) + 'px';
        mark.style.width = widthOf(cell) >= 44 ? '44px' : '34px';
        mark.style.top = '-22px';
        lane.appendChild(mark);
      });
    } else {
      voice.cells.forEach((cell, index) => {
        if (cell.type !== 'note' || M.syllablesAt(state, voiceId, cell.id).length > 0) return;
        const mark = el('div', 'gap-mark');
        mark.dataset.cell = cell.id;
        mark.dataset.action = 'selectCell';
        mark.title = '空缺：该唱音无词（不会用另一声部的近似文字填）';
        mark.textContent = '空缺';
        mark.style.left = (offsetOf(index) + 2) + 'px';
        mark.style.width = Math.max(widthOf(cell) - 4, 28) + 'px';
        lane.appendChild(mark);
      });
    }

    return lane;
  }

  /* ---------------- 共享连线 ---------------- */

  function keyColor(key) {
    if (!key) return KEY_HUES[0];
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return KEY_HUES[h % KEY_HUES.length];
  }

  function endpointFor(sylId, voiceId) {
    const wrap = document.querySelector(`.score-wrap[data-wrap="${voiceId}"]`);
    if (!wrap) return null;
    const chip = wrap.querySelector(`.syl-chip[data-syl="${sylId}"]`);
    if (chip) return { node: chip, dashed: false };
    const gap = wrap.querySelector(`.gap-mark.shared-gap[data-syl="${sylId}"]`);
    if (gap) return { node: gap, dashed: true };
    return null;
  }

  function renderConnectors() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.id = 'connectors';
    svg.setAttribute('pointer-events', 'none');
    const mainRect = mainEl.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${Math.max(1, mainRect.width)} ${Math.max(1, mainRect.height)}`);

    state.syllables.filter((s) => s.shared).forEach((s) => {
      const ea = endpointFor(s.id, 'A');
      const eb = endpointFor(s.id, 'B');
      if (!ea || !eb) return;
      const ra = ea.node.getBoundingClientRect();
      const rb = eb.node.getBoundingClientRect();
      const x1 = ra.left + ra.width / 2 - mainRect.left;
      const x2 = rb.left + rb.width / 2 - mainRect.left;
      const y1 = (ea.dashed ? ra.top + ra.height / 2 : ra.bottom) - mainRect.top;
      const y2 = (eb.dashed ? rb.top + rb.height / 2 : rb.top) - mainRect.top;
      const midY = (y1 + y2) / 2;
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`);
      path.setAttribute('class', 'conn-path' + (isLinkedSyl(s.id) ? ' hot' : ''));
      path.setAttribute('stroke', keyColor(s.sharedKey));
      if (ea.dashed || eb.dashed) path.setAttribute('stroke-dasharray', '2 5');
      svg.appendChild(path);
    });
    mainEl.style.position = 'relative';
    mainEl.appendChild(svg);
  }

  /* ---------------- 选中联动 ---------------- */

  function isLinkedCell(cellId) {
    if (!selected) return false;
    if (selected.kind === 'cell') return selected.id === cellId;
    const syl = state.syllables.find((x) => x.id === selected.id);
    return !!syl && M.VOICES.some((v) => (syl.anchors[v] || []).includes(cellId));
  }
  function isLinkedSyl(sylId) {
    if (!selected || selected.kind !== 'cell') return false;
    const syl = state.syllables.find((x) => x.id === sylId);
    return !!syl && M.VOICES.some((v) => (syl.anchors[v] || []).includes(selected.id));
  }

  /* ---------------- 信息面板 ---------------- */

  function renderInfoPanel() {
    infoEl.innerHTML = '';
    if (!selected) {
      infoEl.hidden = true;
      return;
    }
    infoEl.hidden = false;
    if (selected.kind === 'cell') renderCellPanel();
    else renderSylPanel();
  }

  function panelTitle(text) {
    const h = el('h3');
    h.appendChild(el('span', null, text));
    const close = el('button', 'close', '×');
    close.dataset.action = 'closePanel';
    h.appendChild(close);
    infoEl.appendChild(h);
  }
  function kv(k, v) {
    const row = el('div', 'kv');
    row.appendChild(el('span', null, k));
    row.appendChild(el('b', null, v));
    infoEl.appendChild(row);
  }
  function section(title) {
    const sec = el('div', 'section');
    sec.appendChild(el('div', null, title));
    infoEl.appendChild(sec);
    return sec;
  }
  function actionBtn(sec, txt, action, attrs = {}) {
    const b = el('button', null, txt);
    b.dataset.action = action;
    Object.entries(attrs).forEach(([k, v]) => { b.dataset[k] = v; });
    sec.appendChild(b);
    return b;
  }

  function renderCellPanel() {
    const found = M.getCell(state, selected.id);
    if (!found) { selected = null; infoEl.hidden = true; return; }
    const { voiceId, cell } = found;
    panelTitle(`${state.voices[voiceId].name} · 第${M.cellBeatLabel(state, voiceId, cell.id)}拍`);
    kv('内容', cell.type === 'rest' ? '休止' : `唱音 ${cell.pitch}`);
    kv('时值', cell.beats + ' 拍');
    kv('拍格 id', cell.id);

    /* 排场 */
    const secArr = section('独唱 / 齐唱');
    const sel = document.createElement('select');
    sel.dataset.action = 'setArrangement';
    sel.dataset.cell = cell.id;
    M.ARRANGEMENTS.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = ARR_LABEL[m];
      if (state.arrangement[cell.id] === m) opt.selected = true;
      sel.appendChild(opt);
    });
    secArr.appendChild(sel);

    /* 该拍上的字 */
    const secLy = section('该拍对应歌词（点字可选中）');
    const anyHere = M.VOICES.some((v) => M.syllablesAt(state, v, cell.id).length > 0);
    if (!anyHere) {
      secLy.appendChild(el('div', 'empty',
        cell.type === 'rest' ? '休止拍，不唱字' : '空缺：此唱音暂无歌词，不会用另一声部的文字代填'));
    }
    M.VOICES.forEach((v) => {
      const list = M.syllablesAt(state, v, cell.id);
      if (list.length === 0) return;
      const chips = el('div', 'anchor-chips');
      chips.appendChild(el('span', 'note-line', state.voices[v].name + '：'));
      list.forEach((s) => {
        const c = el('span', 'anchor-chip', (s.shared ? '共·' : '') + s.text);
        c.dataset.action = 'selectSyl';
        c.dataset.syl = s.id;
        c.style.cursor = 'pointer';
        chips.appendChild(c);
      });
      secLy.appendChild(chips);
    });

    /* 结构操作 */
    const secOps = section('拍格操作（只影响本声部）');
    const row1 = el('div', 'btn-row');
    actionBtn(row1, '前面插半拍休止', 'insertRest', { cell: cell.id, voice: voiceId });
    actionBtn(row1, '前面插半拍唱音', 'insertNote', { cell: cell.id, voice: voiceId });
    secOps.appendChild(row1);
    const row2 = el('div', 'btn-row');
    actionBtn(row2, cell.type === 'rest' ? '改成唱音' : '改成休止', 'toggleType', { cell: cell.id });
    actionBtn(row2, '删除此拍格（词解绑但不删）', 'deleteCell', { cell: cell.id, voice: voiceId });
    secOps.appendChild(row2);
    if (cell.type === 'note') {
      const row3 = el('div', 'btn-row');
      actionBtn(row3, '音高 −1', 'pitchDown', { cell: cell.id });
      actionBtn(row3, '音高 +1', 'pitchUp', { cell: cell.id });
      secOps.appendChild(row3);
    }
    if (moveMode) {
      const secMove = section('移动模式');
      actionBtn(secMove, '以此格为段首', 'setMoveFrom', { voice: voiceId, index: found.index });
    }
  }

  function renderSylPanel() {
    const syl = state.syllables.find((x) => x.id === selected.id);
    if (!syl) { selected = null; infoEl.hidden = true; return; }
    panelTitle('字「' + syl.text + '」');
    kv('类型', syl.shared ? '共享歌词（两声部同唱一句）' : '本声部私字');
    if (syl.shared) kv('共享组', syl.sharedKey);

    M.VOICES.forEach((voiceId) => {
      const sec = section(state.voices[voiceId].name + '的对齐');
      const ids = syl.anchors[voiceId] || [];
      if (ids.length === 0) {
        sec.appendChild(el('div', 'empty',
          syl.shared ? '空缺：该声部不唱此字（未用另一声部文字代填）' : '该声部不参与此字'));
      } else {
        const range = M.anchorRangeText(state, voiceId, ids);
        kv('对应范围', range.text);
        const chips = el('div', 'anchor-chips');
        ids.forEach((id) => {
          const chip = el('span', 'anchor-chip',
            `第${M.cellBeatLabel(state, voiceId, id)}拍` +
            (M.getCell(state, id)?.cell.type === 'rest' ? '(休)' : ''));
          const x = el('button', null, '×');
          x.dataset.action = 'removeAnchor';
          x.dataset.syl = syl.id;
          x.dataset.voice = voiceId;
          x.dataset.cell = id;
          chip.appendChild(x);
          chips.appendChild(chip);
        });
        sec.appendChild(chips);
        const row = el('div', 'btn-row');
        actionBtn(row, '整体早半拍 ←', 'shiftAnchor', { syl: syl.id, voice: voiceId, delta: -1 });
        actionBtn(row, '整体晚半拍 →', 'shiftAnchor', { syl: syl.id, voice: voiceId, delta: 1 });
        sec.appendChild(row);
      }

      /* 补接锚点 */
      const select = document.createElement('select');
      select.dataset.action = 'addAnchor';
      select.dataset.syl = syl.id;
      select.dataset.voice = voiceId;
      const ph = document.createElement('option');
      ph.value = '';
      ph.textContent = '补接到该声部的拍格…';
      select.appendChild(ph);
      state.voices[voiceId].cells.forEach((c, i) => {
        if (ids.includes(c.id)) return;
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = `第${M.cellBeatLabel(state, voiceId, c.id)}拍 · ${c.type === 'rest' ? '休止' : '音' + c.pitch}`;
        select.appendChild(opt);
      });
      sec.appendChild(select);
    });

    const sec = section('歌词设置');
    const row = el('div', 'btn-row');
    if (syl.shared) {
      actionBtn(row, '取消共享（保留' + homeVoice(syl) + '锚点）', 'unshare', { syl: syl.id });
    } else {
      actionBtn(row, '提升为共享歌词', 'makeShared', { syl: syl.id });
    }
    actionBtn(row, '删除该字', 'deleteSyl', { syl: syl.id });
    sec.appendChild(row);
    infoEl.appendChild(el('p', 'note-line',
      '锚点存的是拍格 id：插入或移动拍格后，本面板的范围会自动跟着音更新；剪掉其中一个音，这里显示剪掉后剩下的范围。'));
  }

  function homeVoice(syl) {
    return M.VOICES.find((v) => (syl.anchors[v] || []).length > 0) || 'A';
  }

  /* ---------------- 事件 ---------------- */

  mainEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const a = t.dataset.action;
    if (a === 'selectCell') return handleSelectCell(t.dataset.cell, t);
    if (a === 'selectSyl') { selected = { kind: 'syl', id: t.dataset.syl }; render(); return; }
    if (a === 'insertGap') return insertAt(t.dataset.voice, Number(t.dataset.index), 'rest');
    if (a === 'insertRest') return insertAt(t.dataset.voice, Number(t.dataset.index), 'rest');
    if (a === 'insertNote') return insertAt(t.dataset.voice, Number(t.dataset.index), 'note');
    if (a === 'deleteCell') return removeCell(t.dataset.cell);
    if (a === 'toggleMove') { moveMode = !moveMode; moveFrom = null; render(); return; }
    if (a === 'setMoveFrom') { moveFrom = { voiceId: t.dataset.voice, index: Number(t.dataset.index) }; updateMoveBanner(); return; }
  });

  function updateMoveBanner() {
    if (!moveFrom) { document.getElementById('moveFrom').textContent = '（先点一个段首拍格）'; return; }
    document.getElementById('moveFrom').textContent =
      state.voices[moveFrom.voiceId].name + ' 第' +
      M.cellBeatLabel(state, moveFrom.voiceId, state.voices[moveFrom.voiceId].cells[moveFrom.index].id) + '拍起';
  }

  function handleSelectCell(cellId, targetEl) {
    if (moveMode && moveFrom) {
      const found = M.getCell(state, cellId);
      if (found.voiceId === moveFrom.voiceId) {
        const from = moveFrom.index;
        const to = found.index;
        if (to !== from) {
          commit(M.moveSegment(state, found.voiceId, Math.min(from, to), Math.abs(to - from), Math.max(from, to)));
        }
        moveMode = false;
        moveFrom = null;
        return;
      }
    }
    selected = { kind: 'cell', id: cellId };
    render();
  }

  function insertAt(voiceId, index, type) {
    commit(M.insertCell(state, voiceId, index, {
      beats: 0.5,
      type,
      pitch: type === 'note' ? 1 : undefined
    }));
  }
  function removeCell(cellId) {
    commit(M.deleteCell(state, M.getCell(state, cellId).voiceId, cellId));
  }

  infoEl.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const a = t.dataset.action;
    if (a === 'closePanel') { selected = null; render(); return; }
    if (a === 'insertRest' || a === 'insertNote') {
      return insertAt(t.dataset.voice, M.cellIndex(state, t.dataset.voice, t.dataset.cell),
        a === 'insertRest' ? 'rest' : 'note');
    }
    if (a === 'deleteCell') return removeCell(t.dataset.cell);
    if (a === 'toggleType') {
      const f = M.getCell(state, t.dataset.cell);
      const nextType = f.cell.type === 'rest' ? 'note' : 'rest';
      return commit(M.setCellField(state, t.dataset.cell, {
        type: nextType,
        pitch: nextType === 'note' ? (f.cell.pitch || 1) : null
      }));
    }
    if (a === 'pitchUp' || a === 'pitchDown') {
      const f = M.getCell(state, t.dataset.cell);
      const p = Math.max(1, Math.min(7, f.cell.pitch + (a === 'pitchUp' ? 1 : -1)));
      return commit(M.setCellField(state, t.dataset.cell, { pitch: p }));
    }
    if (a === 'setArrangement') return; // change 事件处理
    if (a === 'setMoveFrom') {
      moveFrom = { voiceId: t.dataset.voice, index: Number(t.dataset.index) };
      updateMoveBanner();
      return;
    }
    if (a === 'shiftAnchor') {
      return commit(M.shiftSyllableAnchors(state, t.dataset.syl, t.dataset.voice, Number(t.dataset.delta)));
    }
    if (a === 'removeAnchor') {
      const syl = state.syllables.find((x) => x.id === t.dataset.syl);
      const next = (syl.anchors[t.dataset.voice] || []).filter((id) => id !== t.dataset.cell);
      return commit(M.setSyllableAnchors(state, t.dataset.syl, t.dataset.voice, next));
    }
    if (a === 'addAnchor') return; // change 事件处理
    if (a === 'makeShared') return commit(M.makeShared(state, t.dataset.syl));
    if (a === 'unshare') {
      const s = cloneSyl(t.dataset.syl);
      const keep = homeVoice(s);
      const other = keep === 'A' ? 'B' : 'A';
      const next = M.setSyllableAnchors(state, s.id, other, []);
      const s2 = next.syllables.find((x) => x.id === s.id);
      s2.shared = false;
      s2.sharedKey = null;
      return commit(next);
    }
    if (a === 'deleteSyl') {
      const next = JSON.parse(JSON.stringify(state));
      next.syllables = next.syllables.filter((x) => x.id !== t.dataset.syl);
      selected = null;
      return commit(next);
    }
    if (a === 'selectSyl') { selected = { kind: 'syl', id: t.dataset.syl }; render(); }
  });

  infoEl.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.action === 'setArrangement') {
      commit(M.setArrangement(state, t.dataset.cell, t.value));
    } else if (t.dataset.action === 'addAnchor' && t.value) {
      const syl = state.syllables.find((x) => x.id === t.dataset.syl);
      const cur = (syl.anchors[t.dataset.voice] || []).slice();
      cur.push(t.value);
      commit(M.setSyllableAnchors(state, t.dataset.syl, t.dataset.voice, cur));
    }
  });

  function cloneSyl(id) {
    return state.syllables.find((x) => x.id === id);
  }

  /* 工具条 */
  document.querySelectorAll('.filter-btn').forEach((b) => {
    b.addEventListener('click', () => { arrangementFilter = b.dataset.filter; render(); });
  });
  document.getElementById('btnUndo').addEventListener('click', undo);
  document.getElementById('btnReset').addEventListener('click', () => {
    if (!confirm('恢复固定样例？当前修改会进入撤销栈，仍可撤销回来。')) return;
    undoStack.push(state);
    state = M.createSampleState();
    selected = null;
    moveMode = false;
    moveFrom = null;
    persist();
    render();
  });
  document.getElementById('btnCancelMove').addEventListener('click', () => {
    moveMode = false; moveFrom = null; render();
  });
  document.getElementById('btnDemoReq5').addEventListener('click', () => {
    let next = M.deleteCell(state, 'A', 'a4');
    undoStack.push(state);
    state = next;
    selected = { kind: 'syl', id: state.syllables.find((x) => x.text === '吹').id };
    moveMode = false;
    persist();
    render();
  });
  document.getElementById('btnDemoMove').addEventListener('click', () => {
    let next = M.moveSegment(state, 'A', 9, 3, 0); // 甲部尾三拍移到最前
    undoStack.push(state);
    state = next;
    selected = { kind: 'syl', id: state.syllables.find((x) => x.text === '啊').id };
    moveMode = false;
    persist();
    render();
  });

  /* 点空白处取消选中 */
  document.addEventListener('click', (e) => {
    if (e.target.closest('.beat-cell, .syl-chip, .gap-mark, .info-panel, .toolbar, .insert-gap, .orphan-tray, #moveBanner')) return;
    selected = null;
    render();
  });

  /* ---------------- DOM 辅助 ---------------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  render();
  persist();
  window.addEventListener('resize', () => renderConnectors());
})();
