/*!
 * 边批小样铺 —— 浏览器交互层（无依赖，配合 js/engine.js 使用）
 */
(function () {
  'use strict';
  const E = window.MarginalEngine;
  const SLOT = 26; // 与 styles.css 的 --slot 一致

  /* ---------------- 状态 ---------------- */
  const state = {
    ws: E.createWorkspace(),
    currentId: 'p-loushi',
    activeTab: 'notes',
    focusId: null,
    hoverId: null,
    draft: null,            // {a0,a1} 拖选待批注
    drag: null,
    diff: null,              // {reason, at, changes:[]}
    checks: null,
    lastLayout: null,
    editBefore: null,
    editTimer: null,
    sizeBeforeMap: null,
    keepPin: {},             // noteId -> true（用户选择保留冲突钉位，隐藏释放幽灵）
    flashIds: {},
    reproTimer: null,
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function page() { return state.ws.pages.find((p) => p.id === state.currentId); }
  function findNote(id) { return page().notes.find((n) => n.id === id); }
  function layoutNow() { const l = E.layoutPage(page()); state.lastLayout = l; return l; }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2400);
  }

  /* ---------------- 顶栏：短文选择 + 页签 ---------------- */
  function initChrome() {
    const sel = $('#builtinSelect');
    sel.innerHTML = '';
    E.TEXTS.forEach((t) => {
      const o = document.createElement('option');
      o.value = 'p-' + t.id;
      o.textContent = `内置短文 ·《${t.title}》`;
      sel.appendChild(o);
    });
    const so = document.createElement('option');
    so.value = 'scenario';
    so.textContent = '题设验收样例 · 左右边各 3 行';
    sel.appendChild(so);
    sel.value = state.currentId;
    sel.addEventListener('change', () => setCurrent(sel.value));
    renderTabs();
  }

  function renderTabs() {
    const box = $('#pageTabs');
    box.innerHTML = '';
    state.ws.pages.forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'page-tab' + (p.id === state.currentId ? ' active' : '');
      b.dataset.action = 'goto-page';
      b.dataset.id = p.id;
      const label = document.createElement('span');
      label.textContent = p.title.replace(/ · .*$/, '');
      const small = document.createElement('small');
      small.textContent = p.kind === 'scenario' ? '要求 5 样例' : `第 ${p.pageNoLabel} 页 · ${p.rows} 行格`;
      b.append(label, small);
      box.appendChild(b);
    });
    $('#builtinSelect').value = state.currentId;
  }

  function setCurrent(id) {
    if (!state.ws.pages.some((p) => p.id === id)) return;
    state.currentId = id;
    state.draft = null;
    state.focusId = null;
    state.keepPin = {};
    $('#selectBar').hidden = true;
    renderTabs();
    renderAll();
  }

  function setTab(name) {
    state.activeTab = name;
    $$('#panelTabs .panel-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  }

  /* ---------------- 纸面渲染 ---------------- */
  function locLabel(pl) {
    if (!pl) return '—';
    if (pl.edge === 'page-end') return '页末';
    return `${pl.edge === 'right' ? '右边' : '左边'}第 ${pl.start + 1} 行`;
  }

  function renderPaper() {
    const p = page();
    const layout = layoutNow();
    const orderNum = {};
    layout.order.forEach((id, i) => { orderNum[id] = i + 1; });

    const paper = $('#paper');
    paper.dataset.pageId = p.id;
    paper.style.setProperty('--rows', p.rows);
    $('#paperTitle').textContent = p.title;
    $('#paperSub').textContent = p.subtitle || (p.author ? `${p.author} · 全文 ${[...p.text].length} 字 · 每列 ${p.rows} 字` : '');
    $('#paperPageNo').textContent = p.kind === 'scenario' ? '题设样例' : `第 ${p.pageNoLabel} 页`;

    $('#sizeSlider').value = p.rows;
    $('#sizeValue').textContent = `${p.rows} 行`;

    // 题设控制卡
    $('#scenarioCard').hidden = p.kind !== 'scenario';
    if (p.kind === 'scenario') updateScenarioState(layout);

    renderBody(p, layout, orderNum);
    renderTrack('right', p, layout, orderNum);
    renderTrack('left', p, layout, orderNum);
    renderPageEnd(p, layout, orderNum);
    renderReserveList(p);

    requestAnimationFrame(() => { drawLinks(); reconcileLines(); });
    setTimeout(drawLinks, 80);
  }

  function renderBody(p, layout, orderNum) {
    const grid = $('#bodyGrid');
    grid.innerHTML = '';
    const cols = Math.ceil(p.text.length / p.rows);
    const dotsByCell = new Map(); // i -> [noteId...]
    for (const n of p.notes) {
      [n.a0, n.a1 - 1].forEach((i) => {
        if (!dotsByCell.has(i)) dotsByCell.set(i, []);
        dotsByCell.get(i).push(n.id);
      });
    }
    for (let c = 0; c < cols; c += 1) {
      const col = document.createElement('div');
      col.className = 'col';
      for (let r = 0; r < p.rows; r += 1) {
        const i = c * p.rows + r;
        if (i >= p.text.length) continue;
        const cell = document.createElement('span');
        cell.className = 'cell';
        cell.dataset.i = i;
        cell.textContent = p.text[i];
        const inAnchor = p.notes.some((n) => i >= n.a0 && i < n.a1);
        if (inAnchor) cell.classList.add('in-anchor');
        if (state.draft && i >= state.draft.a0 && i < state.draft.a1) cell.classList.add('sel-range');
        const dotIds = dotsByCell.get(i);
        if (dotIds) {
          cell.classList.add('anchor-end');
          dotIds.forEach((nid, k) => {
            const n = p.notes.find((x) => x.id === nid);
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.className = 'anchor-dot';
            dot.dataset.action = 'focus-note';
            dot.dataset.id = nid;
            dot.dataset.linkId = nid;
            dot.style.left = k === 0 ? 'auto' : '-9px';
            dot.style.right = k === 0 ? '-5px' : 'auto';
            dot.textContent = orderNum[nid] || '?';
            dot.title = `第 ${orderNum[nid]} 条旁注：${n.text.slice(0, 24) || '（未写批语）'}（点击跳转）`;
            cell.appendChild(dot);
          });
        }
        col.appendChild(cell);
      }
      grid.appendChild(col);
    }
  }

  function reservationBlock(r, p) {
    const b = document.createElement('div');
    b.className = `res-block ${r.kind}`;
    b.style.top = `${r.start * SLOT}px`;
    b.style.height = `${r.len * SLOT}px`;
    if (r.kind === 'seal') {
      const g = document.createElement('span');
      g.className = 'seal-glyph';
      g.textContent = '印';
      const lab = document.createElement('span');
      lab.textContent = r.label || '预留印记';
      b.append(g, lab);
    } else {
      const lab = document.createElement('span');
      lab.textContent = `${r.label || '页码'}${p.pageNoLabel ? ' · ' + p.pageNoLabel : ''}`;
      b.appendChild(lab);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'res-del';
    del.dataset.action = 'del-reservation';
    del.dataset.id = r.id;
    del.title = '移除这块预留地';
    del.textContent = '×';
    b.appendChild(del);
    return b;
  }

  function noteCard(n, pl, orderNum, opts = {}) {
    const card = document.createElement('div');
    const edge = pl.edge === 'page-end' ? 'right' : pl.edge;
    card.className = `note-card edge-${edge}`;
    card.dataset.cardId = n.id;
    card.dataset.focusId = n.id;
    card.dataset.linkId = n.id;
    card.style.top = `${pl.start * SLOT}px`;
    card.style.setProperty('--L', pl.len || E.noteLineCount(n));
    if (n.pin && !pl.conflict) card.classList.add('is-pinned');
    if (pl.conflict) card.classList.add('conflict');
    if (state.focusId === n.id) card.classList.add('focused');
    if (state.flashIds[n.id]) card.classList.add('flash-change');
    if (opts.ghost) {
      card.classList.add('ghost-preview');
      const lab = document.createElement('span');
      lab.className = 'ghost-label';
      lab.textContent = opts.ghostLabel || '释放后预览';
      card.appendChild(lab);
      return card;
    }
    if (!n.text) {
      const t = document.createElement('div');
      t.className = 'note-text note-empty';
      t.textContent = '（空批语 · 点击右侧撰写）';
      card.appendChild(t);
    } else {
      const t = document.createElement('div');
      t.className = 'note-text';
      t.textContent = n.text;
      card.appendChild(t);
    }
    const tag = document.createElement('span');
    tag.className = 'card-tag';
    tag.textContent = pl.conflict ? '!' : String(orderNum[n.id] || '');
    tag.title = pl.conflict ? '钉住冲突' : `正文出现顺序第 ${orderNum[n.id]} 条${n.pin ? '（已钉住）' : ''}`;
    card.appendChild(tag);
    card.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      focusNote(n.id);
    });
    return card;
  }

  function renderTrack(edge, p, layout, orderNum) {
    const track = $('#track-' + edge);
    track.innerHTML = '';
    const res = E.resolvedReservations(p)[edge] || [];
    res.forEach((r) => track.appendChild(reservationBlock(r, p)));

    p.notes.forEach((n) => {
      const pl = layout.placements[n.id];
      if (!pl || pl.edge !== edge) return;
      // 冲突钉注的「释放一次」幽灵预览（用户未选择保留时）
      if (pl.conflict && !state.keepPin[n.id]) {
        const prev = E.layoutPage(p, { previewReleaseId: n.id }).releasePreview;
        if (prev && prev.edge === edge) {
          track.appendChild(noteCard(n, prev, orderNum, { ghost: true, ghostLabel: `释放后 → ${locLabel(prev)}` }));
        }
      }
      track.appendChild(noteCard(n, pl, orderNum));
    });
  }

  function renderPageEnd(p, layout, orderNum) {
    const list = $('#pageEndList');
    list.innerHTML = '';
    $('#pageEndCount').textContent = `${layout.overflow.length} 条`;
    if (!layout.overflow.length) {
      const e = document.createElement('span');
      e.className = 'page-end-empty';
      e.textContent = '页末暂无顺延批语（所有旁注都在允许的纸边内放下了）';
      list.appendChild(e);
      return;
    }
    layout.overflow.forEach((id, idx) => {
      const n = p.notes.find((x) => x.id === id);
      const card = document.createElement('div');
      card.className = 'end-card' + (state.focusId === id ? ' focused' : '');
      card.dataset.trayId = id;
      card.dataset.focusId = id;
      card.dataset.linkId = id;
      const txt = document.createElement('div');
      txt.className = 'end-text';
      txt.textContent = n.text || '（空批语）';
      const meta = document.createElement('div');
      meta.className = 'end-meta';
      const badge = document.createElement('span');
      badge.className = 'end-badge';
      badge.textContent = `页末 #${idx + 1} · 正文第 ${orderNum[id]} 条`;
      const loc = document.createElement('span');
      loc.textContent = `锚点「${E.anchorText(p, n) || '—'}」`;
      meta.append(badge, loc);
      card.append(txt, meta);
      card.addEventListener('click', () => focusNote(id));
      list.appendChild(card);
    });
    // 冲突钉注释放预览若落在页末，也给一个幽灵卡
    p.notes.forEach((n) => {
      const pl = layout.placements[n.id];
      if (pl && pl.conflict && !state.keepPin[n.id]) {
        const prev = E.layoutPage(p, { previewReleaseId: n.id }).releasePreview;
        if (prev && prev.edge === 'page-end') {
          const g = document.createElement('div');
          g.className = 'end-card ghost-preview';
          g.style.border = '2px dashed var(--left-edge)';
          const t = document.createElement('div');
          t.className = 'end-text';
          t.textContent = `释放后预览：${n.text || '（空批语）'}`;
          const m = document.createElement('div');
          m.className = 'end-meta';
          const lab = document.createElement('span');
          lab.className = 'end-badge';
          lab.style.background = 'var(--left-edge)';
          lab.textContent = '释放后 → 页末';
          m.appendChild(lab);
          g.append(t, m);
          list.appendChild(g);
        }
      }
    });
  }

  function updateScenarioState(layout) {
    const p = page();
    const a = layout.placements['sc-a'];
    const b = layout.placements['sc-b'];
    const reserved = p.reservations.some((r) => r.id === 'sc-seal-l');
    const el = $('#scenarioState');
    if (!reserved) {
      el.textContent = `当前（未加左边预留）：第一条在${locLabel(a)}，后一条在${locLabel(b)}，页末 ${layout.overflow.length} 条。`;
    } else {
      el.textContent = `已在左边预留 2 行：第一条仍在${locLabel(a)}；后一条在${locLabel(b)}；页末恰有 ${layout.overflow.length} 条（${layout.overflow.map((id) => id === 'sc-b' ? '后一条' : id).join('、') || '无'}）。`;
    }
  }

  /* ---------------- 连接线 ---------------- */
  function drawLinks() {
    const svg = $('#linksSvg');
    const sheet = $('#sheet');
    if (!svg || !sheet) return;
    const sr = sheet.getBoundingClientRect();
    svg.setAttribute('width', sheet.clientWidth);
    svg.setAttribute('height', sheet.clientHeight);
    svg.innerHTML = '';
    const p = page();
    const layout = state.lastLayout || E.layoutPage(p);
    const NS = 'http://www.w3.org/2000/svg';
    p.notes.forEach((n) => {
      const pl = layout.placements[n.id];
      if (!pl || pl.edge === 'page-end') return;
      const card = paperCardEl(n.id);
      if (!card) return;
      const cr = card.getBoundingClientRect();
      const endpoints = E.anchorEndpoints(p, n);
      endpoints.forEach((ep) => {
        const cell = gridCellEl(ep.i);
        if (!cell) return;
        const ur = cell.getBoundingClientRect();
        const x1 = ur.left + ur.width / 2 - sr.left;
        const y1 = ur.top + ur.height / 2 - sr.top;
        const facingLeft = pl.edge === 'right'; // 右边卡片朝向正文的一侧是其左边
        const x2 = facingLeft ? cr.left - sr.left : cr.right - sr.left;
        const y2 = Math.min(Math.max(y1, cr.top - sr.top + 6), cr.bottom - sr.top - 6);
        const dx = Math.abs(x2 - x1) * 0.5 + 18;
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('class', 'link-path');
        path.setAttribute('d', `M ${x1} ${y1} C ${x1 + (facingLeft ? dx : -dx)} ${y1}, ${x2 + (facingLeft ? -dx : dx)} ${y2}, ${x2} ${y2}`);
        svg.appendChild(path);
        const dot = document.createElementNS(NS, 'circle');
        dot.setAttribute('class', 'link-dot');
        dot.setAttribute('cx', x1);
        dot.setAttribute('cy', y1);
        dot.setAttribute('r', 2.4);
        svg.appendChild(dot);
      });
    });
  }
  function paperCardEl(id) { return $(`.note-card[data-card-id="${id}"]:not(.ghost-preview)`, $('#paper')); }
  function gridCellEl(i) { return $(`.cell[data-i="${i}"]`, $('#bodyGrid')); }

  /** 用浏览器实测的换行行数校正自动估算（双向），让槽位占用与真实卡片等高；一次即收敛。 */
  function reconcileLines() {
    const p = page();
    let changed = false;
    $$('.note-card[data-card-id]', $('#paper')).forEach((card) => {
      const id = card.dataset.cardId;
      const n = p.notes.find((x) => x.id === id);
      if (!n || Number.isInteger(n.lines)) return;
      const txt = card.querySelector('.note-text');
      if (!txt) return;
      const measured = Math.max(1, Math.round(txt.scrollHeight / SLOT));
      if (measured !== E.noteLineCount(n)) { n.lines = measured; changed = true; }
    });
    if (changed) {
      renderPaper();
      // 只同步行数输入框，不重建列表，避免打断正在输入的 textarea
      $$('#noteList input[data-field="lines"]').forEach((inp) => {
        const n = findNote(inp.dataset.id);
        if (n && Number.isInteger(n.lines) && document.activeElement !== inp) inp.value = n.lines;
      });
    }
  }

  /* ---------------- 预留地列表 ---------------- */
  function renderReserveList(p) {
    const ul = $('#reserveList');
    ul.innerHTML = '';
    const resolved = E.resolvedReservations(p);
    E.EDGES.forEach((edge) => {
      (resolved[edge] || []).forEach((r) => {
        const li = document.createElement('li');
        li.className = `reserve-item ${r.kind}`;
        const dot = document.createElement('span');
        dot.className = 'r-dot';
        const txt = document.createElement('span');
        txt.innerHTML = `<b>${edge === 'right' ? '右边' : '左边'}</b> · ${esc(r.label)} · 第 ${r.start + 1}–${r.start + r.len} 行（占 ${r.len} 行）`;
        const meta = document.createElement('span');
        meta.className = 'r-meta';
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn btn-mini';
        del.dataset.action = 'del-reservation';
        del.dataset.id = r.id;
        del.textContent = '移除';
        li.append(dot, txt, del);
        ul.appendChild(li);
      });
    });
    if (!ul.children.length) {
      const li = document.createElement('li');
      li.className = 'reserve-item';
      li.textContent = '本页暂无预留地（可在下方添加印记 / 页码）';
      ul.appendChild(li);
    }
  }

  /* ---------------- 旁注列表 ---------------- */
  function renderNoteList() {
    const p = page();
    const layout = layoutNow();
    const orderNum = {};
    layout.order.forEach((id, i) => { orderNum[id] = i + 1; });
    const box = $('#noteList');
    box.innerHTML = '';
    $('#noteCount').textContent = p.notes.length;
    $('#noteEmpty').hidden = p.notes.length > 0;

    layout.order.forEach((id) => {
      const n = p.notes.find((x) => x.id === id);
      if (!n) return;
      const pl = layout.placements[id];
      const item = document.createElement('div');
      item.className = 'note-item';
      item.dataset.noteId = id;
      item.dataset.focusId = id;
      if (pl.edge === 'right') item.classList.add('edge-right');
      if (pl.edge === 'left') item.classList.add('edge-left');
      if (pl.edge === 'page-end') item.classList.add('at-end');
      if (pl.conflict) item.classList.add('has-conflict');
      if (state.focusId === id) item.classList.add('focused');

      const ep = E.anchorEndpoints(p, n);
      const anchorDesc = `「${E.anchorText(p, n)}」· 第 ${ep[0].col + 1} 列${ep[0].col !== ep[1].col ? `→第 ${ep[1].col + 1} 列（跨列）` : `第 ${ep[0].row + 1} 字位`}`;

      item.innerHTML = `
        <div class="note-head">
          <span class="note-seq">${orderNum[id]}</span>
          <span class="note-anchor" title="${esc(anchorDesc)}">${esc(anchorDesc)}</span>
          <span class="loc-chip ${pl.edge === 'page-end' ? 'end' : pl.edge}" data-loc-id="${id}">${locLabel(pl)}${pl.conflict ? ' · 冲突' : ''}</span>
          <span class="note-actions">
            <button type="button" class="icon-btn ${n.pin ? 'pin-on' : ''}" data-action="toggle-pin" data-id="${id}"
              title="${n.pin ? '已钉住：点击解除钉住' : '把当前排妥的位置钉住（缩纸时保留意图）'}">${n.pin ? '📌' : '📍'}</button>
            <button type="button" class="icon-btn danger" data-action="delete-note" data-id="${id}" title="删除这条旁注">🗑</button>
          </span>
        </div>
        <textarea class="note-textarea" id="note-text-${id}" data-id="${id}" data-field="text"
          placeholder="撰写批语……（字数变化会自动重排行槽，并标出换边 / 页末变动）">${esc(n.text)}</textarea>
        <div class="note-controls">
          <label>优先级
            <select data-id="${id}" data-field="priority">
              ${[5, 4, 3, 2, 1].map((v) => `<option value="${v}" ${n.priority === v ? 'selected' : ''}>${{ 5: '5 高', 4: '4 较高', 3: '3 中', 2: '2 较低', 1: '1 低' }[v]}</option>`).join('')}
            </select>
          </label>
          <span class="edge-allow">
            <label><input type="checkbox" data-id="${id}" data-field="allow" data-edge="right" ${n.edges.includes('right') ? 'checked' : ''}>右边</label>
            <label><input type="checkbox" data-id="${id}" data-field="allow" data-edge="left" ${n.edges.includes('left') ? 'checked' : ''}>左边</label>
            <span class="pref-radio" title="首选纸边">首选
              <label><input type="radio" name="pref-${id}" data-id="${id}" data-field="pref" data-edge="right" ${n.edges[0] === 'right' ? 'checked' : ''}>右</label>
              <label><input type="radio" name="pref-${id}" data-id="${id}" data-field="pref" data-edge="left" ${n.edges[0] === 'left' ? 'checked' : ''}>左</label>
            </span>
          </span>
          <label>占行 <input type="number" min="1" max="20" data-id="${id}" data-field="lines" value="${Number.isInteger(n.lines) ? n.lines : ''}" placeholder="自动" title="手工指定占用行数；留空则按字数估算"></label>
          <label>人工序 <input type="number" min="0" data-id="${id}" data-field="manualOrder" value="${n.manualOrder ?? ''}" title="同一锚点时的人工顺序（小者先）"></label>
        </div>
        <div data-extra-id="${id}"></div>`;
      box.appendChild(item);
      renderNoteExtra(n, pl);
    });
  }

  /** 只刷新某条注的变动标记 / 冲突框（打字重排时不重建 textarea）。 */
  function renderNoteExtra(n, pl) {
    const slot = $(`[data-extra-id="${n.id}"]`);
    if (!slot) return;
    const bits = [];
    const change = state.diff && state.diff.changes.find((c) => c.noteId === n.id);
    if (change) {
      const cls = change.type === 'shift' ? 'shift' : change.type === 'from-end' ? 'from-end' : '';
      const word = change.type === 'to-end' ? '挪到页末' : change.type === 'from-end' ? '从页末回边' : change.type === 'edge-switch' ? '换边' : '槽位移动';
      bits.push(`<span class="diff-tag ${cls}">${word}：${esc(change.from)} → ${esc(change.to)}</span>`);
    }
    if (pl && pl.conflict) {
      let previewHtml = '';
      if (!state.keepPin[n.id]) {
        const pv = E.layoutPage(page(), { previewReleaseId: n.id }).releasePreview;
        if (pv) previewHtml = `<div class="cb-preview">试释放一次的效果：${pv.edge === 'page-end' ? '将挪到页末' : `将排到${locLabel(pv)}`}（钉住意图仍保留）</div>`;
      }
      bits.push(`
        <div class="conflict-box">
          <div class="cb-title">⚠ 钉住冲突：纸张缩小后原钉位放不下</div>
          <div>${esc(pl.conflictReason || '钉位已无空间')}</div>
          ${previewHtml}
          <div class="conflict-btns">
            <button type="button" class="btn btn-primary btn-mini" data-action="release-pin" data-id="${n.id}">释放钉住并采用试排</button>
            <button type="button" class="btn btn-mini" data-action="keep-pin" data-id="${n.id}">保留钉住意图</button>
          </div>
        </div>`);
    }
    slot.innerHTML = bits.join('');
  }

  function refreshListStatus() {
    const layout = layoutNow();
    state.ws.pages.find((p) => p.id === state.currentId).notes.forEach((n) => {
      const pl = layout.placements[n.id];
      const item = $(`.note-item[data-note-id="${n.id}"]`);
      if (!item) return;
      item.classList.toggle('edge-right', pl.edge === 'right');
      item.classList.toggle('edge-left', pl.edge === 'left');
      item.classList.toggle('at-end', pl.edge === 'page-end');
      item.classList.toggle('has-conflict', !!pl.conflict);
      const chip = $(`[data-loc-id="${n.id}"]`, item);
      if (chip) {
        chip.className = `loc-chip ${pl.edge === 'page-end' ? 'end' : pl.edge}${pl.conflict ? ' conflict' : ''}`;
        chip.textContent = locLabel(pl) + (pl.conflict ? ' · 冲突' : '');
      }
      renderNoteExtra(n, pl);
    });
    $('#noteCount').textContent = page().notes.length;
  }

  /* ---------------- 变动页 ---------------- */
  function renderDiff() {
    const list = $('#diffList');
    const count = state.diff ? state.diff.changes.length : 0;
    const badge = $('#diffCount');
    badge.textContent = count;
    badge.classList.toggle('has-changes', count > 0);
    if (!state.diff || !state.diff.changes.length) {
      list.innerHTML = `<div class="diff-empty">还没有排版变动记录。<br>在右侧修改任意一条旁注的写法（或调整纸张 / 预留地），<br>哪些旁注换边、哪些挪到页末会列在这里，并在纸面上挂标记。</div>`;
      return;
    }
    const reasonMap = { edit: '改写批语', paper: '调整纸张行格', reserve: '调整预留地', pin: '钉住 / 释放', structure: '新增 / 删除旁注' };
    list.innerHTML = state.diff.changes.map((c) => {
      const n = findNote(c.noteId);
      const typeWord = { 'to-end': '挪到页末', 'from-end': '从页末回边', 'edge-switch': '换边', shift: '槽位移动' }[c.type] || '变动';
      const cls = c.type === 'shift' ? 'shift' : c.type === 'from-end' ? 'from-end' : '';
      return `
        <div class="diff-item" data-diff-id="${c.noteId}">
          <div class="di-head">
            <span class="di-type ${cls}">${typeWord}</span>
            <b>第 ${(state.lastLayout && state.lastLayout.order.indexOf(c.noteId) + 1) || '?'} 条</b>
            <button type="button" class="icon-btn" style="margin-left:auto;width:24px;height:24px" data-action="focus-note" data-id="${c.noteId}" title="定位到这条旁注">↗</button>
          </div>
          <div class="di-arrow">${esc(c.from)} → ${esc(c.to)}</div>
          <div class="di-text">${esc((n && n.text) || '（空批语）')}</div>
        </div>`;
    }).join('') + `<div class="diff-reason">来源：${esc(reasonMap[state.diff.reason] || state.diff.reason)} · ${new Date(state.diff.at).toLocaleTimeString('zh-CN')}</div>`;
  }

  /* ---------------- 自检报告 ---------------- */
  function renderChecks() {
    const box = $('#checkReport');
    if (!state.checks) {
      box.innerHTML = '<p class="muted">尚未运行。</p>';
      return;
    }
    box.innerHTML = state.checks.map((c) => `
      <div class="check-card ${c.ok ? 'pass' : 'fail'}" data-check="${c.id}">
        <div class="check-head"><span class="check-icon">${c.ok ? '✓' : '✗'}</span>${esc(c.title)}</div>
        <div class="check-steps">
          ${c.steps.map((s) => `
            <div class="check-step ${s.ok ? 'ok' : 'bad'}">
              <span class="cs-mark">${s.ok ? '✓' : '✗'}</span>
              <span><b>${esc(s.name)}</b>　${esc(s.detail)}</span>
            </div>`).join('')}
        </div>
      </div>`).join('');
  }

  function runChecks(announce) {
    state.checks = E.runAllChecks();
    renderChecks();
    if (announce) {
      const failed = state.checks.filter((c) => !c.ok);
      toast(failed.length ? `自检有 ${failed.length} 项未通过，请看「题设自检」` : '全部规则自检通过（含要求 5 逐步断言）');
    }
    return state.checks;
  }

  /* ---------------- 总渲染 ---------------- */
  function renderAll() {
    renderTabs();
    renderPaper();
    renderNoteList();
    renderDiff();
    renderChecks();
  }

  /** 通用提交：先抓旧布局地图，变更后算 diff 并刷新。 */
  function commit(reason, prevMap) {
    const before = prevMap || E.placementMap(state.lastLayout || E.layoutPage(page()));
    const layout = E.layoutPage(page());
    state.lastLayout = layout;
    const changes = E.diffLayout(before, layout);
    if (changes.length) state.diff = { reason, at: Date.now(), changes };
    renderPaper();
    renderNoteList();
    renderDiff();
    return changes;
  }

  /* ---------------- 定位 / 高亮 ---------------- */
  function focusNote(id) {
    if (!findNote(id)) return;
    state.focusId = id;
    setTab('notes');
    renderNoteList();
    renderPaper();
    const item = $(`.note-item[data-note-id="${id}"]`);
    if (item) item.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      const ta = $(`#note-text-${id}`);
      if (ta && document.activeElement !== ta) { /* 不强制抢焦点，避免打断 */ }
    }, 350);
  }

  function setLinked(id, on) {
    $$(`[data-link-id]`).forEach((el) => {
      if (el.dataset.linkId === id) el.classList.toggle('linked', on);
    });
  }

  /* ---------------- 正文拖选 ---------------- */
  function initSelection() {
    const grid = $('#bodyGrid');
    const bar = $('#selectBar');

    grid.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.anchor-dot')) return; // 角标负责跳转
      const cell = e.target.closest('.cell');
      if (!cell) return;
      e.preventDefault();
      const i = Number(cell.dataset.i);
      state.drag = { start: i, end: i };
      paintDrag(i, i);
      bar.hidden = true;
    });

    window.addEventListener('pointermove', (e) => {
      const d = state.drag;
      if (!d) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const cell = el && el.closest('.cell');
      if (cell && grid.contains(cell)) {
        const i = Number(cell.dataset.i);
        if (i !== d.end) { d.end = i; paintDrag(Math.min(d.start, i), Math.max(d.start, i)); }
      }
    });

    window.addEventListener('pointerup', () => {
      const d = state.drag;
      if (!d) return;
      state.drag = null;
      const a = Math.min(d.start, d.end);
      const b = Math.max(d.start, d.end) + 1;
      state.draft = { a0: a, a1: b };
      paintDrag(a, b - 1);
      showSelectBar(a, b - 1);
    });
    window.addEventListener('pointercancel', () => { state.drag = null; });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') clearDraft();
    });
  }

  function paintDrag(a, last) {
    $$('.cell.sel-range', $('#bodyGrid')).forEach((c) => c.classList.remove('sel-range'));
    const b = last + 1;
    for (let i = a; i < b; i += 1) {
      const c = gridCellEl(i);
      if (c) c.classList.add('sel-range');
    }
  }

  function showSelectBar(a, last) {
    const bar = $('#selectBar');
    const p = page();
    const txt = p.text.slice(a, last + 1);
    const c0 = E.cellOf(p, a);
    const c1 = E.cellOf(p, last);
    $('#selectLabel').textContent = `已选${a === last ? '单字' : '语段'}「${txt}」（第 ${c0.col + 1} 列${c0.col !== c1.col ? ` → 第 ${c1.col + 1} 列，跨列` : `第 ${c0.row + 1} 位`}）`;
    bar.hidden = false;
    const cell = gridCellEl(last) || gridCellEl(a);
    const stage = $('#stage').getBoundingClientRect();
    const cr = cell.getBoundingClientRect();
    const bw = bar.offsetWidth || 300;
    let left = cr.right - stage.left - bw + 40;
    left = Math.max(8, Math.min(left, stage.width - bw - 8));
    let top = cr.top - stage.top - bar.offsetHeight - 10;
    if (top < 8) top = cr.bottom - stage.top + 10;
    bar.style.left = `${left}px`;
    bar.style.top = `${top}px`;
  }

  function clearDraft() {
    state.draft = null;
    $('#selectBar').hidden = true;
    $$('.cell.sel-range').forEach((c) => c.classList.remove('sel-range'));
  }

  function addNoteFromDraft() {
    const d = state.draft;
    if (!d) { toast('请先在正文拖选一个字或一段'); return; }
    const p = page();
    const id = 'u-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const maxOrder = p.notes.reduce((m, n) => Math.max(m, n.manualOrder || 0), 0);
    p.notes.push({
      id, createdAt: Date.now(), manualOrder: maxOrder + 1,
      text: '', a0: d.a0, a1: d.a1, priority: E.DEFAULT_PRIORITY,
      edges: ['right', 'left'], lines: null,
    });
    clearDraft();
    state.focusId = id;
    setTab('notes');
    commit('structure');
    const ta = $(`#note-text-${id}`);
    if (ta) { ta.focus(); ta.setSelectionRange(0, 0); }
    toast('已创建旁注锚点，撰写批语后自动排样');
  }

  /* ---------------- 动作分发 ---------------- */
  function initActions() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      switch (action) {
        case 'tab': setTab(btn.dataset.tab); break;
        case 'goto-page': setCurrent(id); break;
        case 'focus-note': focusNote(id); break;
        case 'toggle-pin': togglePin(id); break;
        case 'delete-note': deleteNote(id); break;
        case 'release-pin': releasePin(id); break;
        case 'keep-pin': keepPin(id); break;
        case 'del-reservation': delReservation(id); break;
        case 'add-selection-note': addNoteFromDraft(); break;
        case 'clear-selection': clearDraft(); break;
        case 'reset-page': resetPage(); break;
        case 'shrink': changeRows(page().rows - 2, 'paper'); break;
        case 'grow': changeRows(page().rows + 2, 'paper'); break;
        case 'sc-reserve': scenarioReserve(); break;
        case 'sc-remove': scenarioRemoveReserve(); break;
        case 'sc-reset': scenarioReset(); break;
        case 'run-checks': runChecks(true); break;
        case 'repro-req5': reproReq5(); break;
        case 'clear-diff': state.diff = null; renderDiff(); break;
        default: break;
      }
    });

    // 悬停联动正文锚点
    document.addEventListener('pointerover', (e) => {
      const el = e.target.closest('[data-focus-id]');
      if (!el) return;
      if (state.hoverId !== el.dataset.focusId) {
        if (state.hoverId) setLinked(state.hoverId, false);
        state.hoverId = el.dataset.focusId;
        setLinked(state.hoverId, true);
      }
    });
    document.addEventListener('pointerout', (e) => {
      const el = e.target.closest('[data-focus-id]');
      if (el && state.hoverId === el.dataset.focusId) {
        setLinked(state.hoverId, false);
        state.hoverId = null;
      }
    });

    // 旁注表单：输入 / 选择
    const list = $('#noteList');
    list.addEventListener('focusin', (e) => {
      const ta = e.target.closest('textarea[data-field="text"]');
      if (ta) state.editBefore = E.placementMap(E.layoutPage(page()));
    });
    list.addEventListener('input', (e) => {
      const el = e.target;
      const id = el.dataset.id;
      const field = el.dataset.field;
      const n = id && findNote(id);
      if (!n) return;
      if (field === 'text') {
        n.text = el.value;
        clearTimeout(state.editTimer);
        state.editTimer = setTimeout(() => commitEdit(id), 280);
      } else if (field === 'lines') {
        n.lines = el.value === '' ? null : clampInt(el.value, 1, 20);
        commit('edit');
      } else if (field === 'manualOrder') {
        n.manualOrder = el.value === '' ? n.createdAt || 0 : clampInt(el.value, 0, 999);
        commit('structure');
      }
    });
    list.addEventListener('change', (e) => {
      const el = e.target;
      const id = el.dataset.id;
      const field = el.dataset.field;
      const n = id && findNote(id);
      if (!n) return;
      if (field === 'priority') {
        n.priority = clampInt(el.value, 1, 5);
        commit('structure');
      } else if (field === 'allow') {
        const edge = el.dataset.edge;
        if (el.checked) { if (!n.edges.includes(edge)) n.edges.push(edge); }
        else {
          if (n.edges.length <= 1) { el.checked = true; toast('每条旁注至少要保留一条可占纸边'); return; }
          n.edges = n.edges.filter((x) => x !== edge);
        }
        // 保持偏好顺序：首选边在最前
        n.edges.sort((a, b) => (n.edges[0] === a ? -1 : n.edges[0] === b ? 1 : 0));
        commit('structure');
      } else if (field === 'pref') {
        const edge = el.dataset.edge;
        if (!n.edges.includes(edge)) n.edges.push(edge);
        n.edges = [edge, ...n.edges.filter((x) => x !== edge)];
        commit('structure');
      }
    });

    // 纸张行格滑块
    const slider = $('#sizeSlider');
    slider.addEventListener('pointerdown', () => { state.sizeBeforeMap = E.placementMap(E.layoutPage(page())); });
    slider.addEventListener('focus', () => { state.sizeBeforeMap = E.placementMap(E.layoutPage(page())); });
    slider.addEventListener('input', () => {
      page().rows = clampInt(slider.value, 3, 20);
      renderPaper();
      renderNoteList();
    });
    slider.addEventListener('change', () => {
      const prev = state.sizeBeforeMap || E.placementMap(state.lastLayout);
      commit('paper', prev);
      state.sizeBeforeMap = null;
      toast(`纸张行格调整为 ${page().rows} 行，钉位冲突与换边已重新计算`);
    });

    // 添加预留地
    $('#reserveForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.target;
      const edge = form.edge.value;
      const kind = form.kind.value;
      const len = clampInt(form.len.value, 1, page().rows);
      const at = form.at.value;
      page().reservations.push({
        id: 'rv-' + Date.now().toString(36),
        edge, kind, len, at,
        label: kind === 'seal' ? '预留印记' : '页码',
      });
      commit('reserve');
      toast(`已在${edge === 'right' ? '右' : '左'}边添加 ${len} 行${kind === 'seal' ? '预留印记' : '页码'}预留地`);
    });

    window.addEventListener('resize', debounce(() => drawLinks(), 150));
  }

  function clampInt(v, lo, hi) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo; }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  /** 改写批语后的轻量刷新：只重绘纸面与状态片段，不重建正在输入的 textarea。 */
  function commitEdit(id) {
    const before = state.editBefore || E.placementMap(state.lastLayout);
    const layout = E.layoutPage(page());
    state.lastLayout = layout;
    const changes = E.diffLayout(before, layout);
    if (changes.length) state.diff = { reason: 'edit', at: Date.now(), changes };
    renderPaper();
    renderDiff();
    refreshListStatus();
    state.editBefore = null;
    const touched = changes.filter((c) => c.noteId === id || c.type === 'to-end' || c.type === 'edge-switch');
    if (touched.length) toast(`写法已更新：${touched.length} 条旁注发生换边 / 页末变动，见「排版变动」`);
  }

  /* ---------------- 动作实现 ---------------- */
  function togglePin(id) {
    const n = findNote(id);
    if (!n) return;
    if (n.pin) {
      n.pin = null;
      state.keepPin[id] = false;
      commit('pin');
      toast('已解除钉住，恢复就近自动排样');
      return;
    }
    const pl = (state.lastLayout || E.layoutPage(page())).placements[id];
    if (!pl || pl.edge === 'page-end') {
      toast('页末顺延的批语没有纸边钉位，请先调整到某条纸边');
      return;
    }
    n.pin = { edge: pl.edge, start: pl.start };
    state.keepPin[id] = false;
    commit('pin');
    toast(`已钉在${locLabel(pl)}；之后缩小纸张若放不下会报冲突`);
  }

  function releasePin(id) {
    const n = findNote(id);
    if (!n) return;
    n.pin = null;
    state.keepPin[id] = false;
    commit('pin');
    toast('已释放钉住并按当前纸边空间重新排版');
  }

  function keepPin(id) {
    state.keepPin[id] = true;
    renderPaper();
    refreshListStatus();
    toast('保留原来的钉住意图；红色冲突仍在，可随时点「释放钉住」');
  }

  function deleteNote(id) {
    const p = page();
    p.notes = p.notes.filter((n) => n.id !== id);
    if (state.focusId === id) state.focusId = null;
    commit('structure');
    toast('已删除旁注，其余批语重新排样');
  }

  function delReservation(id) {
    const p = page();
    p.reservations = p.reservations.filter((r) => r.id !== id);
    commit('reserve');
    toast('已移除预留地，纸边空间重新开放');
  }

  function resetPage() {
    const fresh = E.createWorkspace().pages.find((x) => x.id === state.currentId);
    const idx = state.ws.pages.indexOf(page());
    state.ws.pages[idx] = E.clone(fresh);
    state.diff = null;
    state.draft = null;
    state.focusId = null;
    state.keepPin = {};
    $('#selectBar').hidden = true;
    renderAll();
    toast('本页已恢复为内置初始样例');
  }

  function changeRows(rows, reason) {
    const prev = E.placementMap(state.lastLayout || E.layoutPage(page()));
    page().rows = Math.max(3, Math.min(20, rows));
    commit(reason, prev);
  }

  function scenarioReserve() {
    const p = page();
    if (p.kind !== 'scenario') setCurrent('scenario');
    E.reserveLeftTwoLines(page());
    state.flashIds['sc-b'] = true;
    commit('reserve');
    setTimeout(() => { delete state.flashIds['sc-b']; renderPaper(); }, 2400);
    toast('已在左边预留 2 行：观察后一条是否顺到页末');
  }
  function scenarioRemoveReserve() {
    const p = page();
    p.reservations = (p.reservations || []).filter((r) => r.id !== 'sc-seal-l');
    commit('reserve');
    toast('已撤销左边 2 行预留');
  }
  function scenarioReset() {
    const idx = state.ws.pages.indexOf(page());
    state.ws.pages[idx] = E.createScenarioPage();
    state.diff = null;
    state.keepPin = {};
    renderAll();
    toast('题设样例已重置为初始状态（左右边各 3 行）');
  }

  /** 一键复现要求 5：重置 → 初始排布 → 左边预留 2 行 → 自检断言。 */
  async function reproReq5() {
    setCurrent('scenario');
    const idx = state.ws.pages.indexOf(page());
    state.ws.pages[idx] = E.createScenarioPage();
    state.diff = null;
    renderAll();
    const status = $('#reproStatus');
    status.textContent = '步骤 1/3：初始样例 —— 右边排第一条（2 行），左边排后一条（2 行），页末为空。';
    await wait(1200);
    E.reserveLeftTwoLines(page());
    state.flashIds['sc-b'] = true;
    commit('reserve');
    status.textContent = '步骤 2/3：左边被预留 2 行后只剩 1 槽，后一条（sc-b）占 2 行放不下 → 挪到页末；第一条仍在右边。';
    await wait(1300);
    const checks = runChecks(false);
    const r5 = checks.find((c) => c.id === 'req5');
    status.textContent = r5.ok
      ? '步骤 3/3：断言通过 ✓ 预留后页末恰好只有后一条（sc-b），与要求 5 完全一致。完整报告见下方。'
      : '步骤 3/3：自检发现偏差，请查看报告中的失败项。';
    setTab('check');
    document.querySelector('.check-report').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    initChrome();
    initSelection();
    initActions();
    state.checks = E.runAllChecks();
    renderAll();
    renderChecks();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => drawLinks());
    // 供自动化 / 质检控制台调用
    window.Marginalia = {
      engine: E,
      state,
      page,
      layout: () => E.layoutPage(page()),
      runReq5: () => E.runReq5(),
      runChecks: () => runChecks(false),
      reproReq5,
      scenarioSnapshot() {
        const sp = E.createScenarioPage();
        const before = E.layoutPage(sp);
        E.reserveLeftTwoLines(sp);
        const after = E.layoutPage(sp);
        return { before, after, req5: E.runReq5() };
      },
    };
    // 控制台留一条结论，方便无头检查采集
    const summary = state.checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}:${c.id}`).join(' ');
    // eslint-disable-next-line no-console
    console.log(`[边批小样铺] 自检 ${state.checks.filter((c) => c.ok).length}/${state.checks.length} 通过 —— ${summary}`);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
