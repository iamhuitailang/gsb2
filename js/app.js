/* 浏览器交互层：检索、收藏、定位、修订核对、草稿持久化 */
(function () {
  'use strict';
  const E = window.RefEngine;
  const SAMPLE = window.RefData;
  const STORE_KEY = 'ref-finder-draft-v1';

  /* ---------- 状态 ---------- */
  const state = {
    doc: null,
    entries: SAMPLE.entries.map((x) => ({ ...x })),
    synonyms: SAMPLE.synonyms.map((g) => [...g]),
    revisions: SAMPLE.revisions.map((r) => ({ ...r, applied: false })),
    favorites: [], // {id, entryId, entryName, locator:{...}, status, reason, candidates, globalCandidates}
    hits: [],
    activeEntryId: null,
    query: '',
    highlightKey: null, // 当前高亮的 paragraphId:start:end
  };

  const $ = (sel) => document.querySelector(sel);

  function save() {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({
        doc: state.doc,
        synonyms: state.synonyms,
        favorites: state.favorites,
        appliedRevisions: state.revisions.filter((r) => r.applied).map((r) => r.id),
      })
    );
  }

  function load() {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      state.doc = data.doc || JSON.parse(JSON.stringify(SAMPLE.doc));
      state.synonyms = data.synonyms || state.synonyms;
      state.favorites = data.favorites || [];
      const applied = new Set(data.appliedRevisions || []);
      state.revisions.forEach((r) => (r.applied = applied.has(r.id)));
      return true;
    }
    state.doc = JSON.parse(JSON.stringify(SAMPLE.doc));
    return false;
  }

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    })[c]);
  }

  function locationLabel(paragraphId) {
    const p = E.findParagraph(state.doc, paragraphId);
    if (!p) return '(段落已删除)';
    return `${p.chapterTitle} · ${p.sectionNumber} ${p.sectionTitle}`;
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function favoriteCount(entryId) {
    return state.favorites.filter((f) => f.entryId === entryId).length;
  }

  /* ---------- 收藏 ---------- */
  function isFaved(hit) {
    return state.favorites.some(
      (f) =>
        f.locator.paragraphId === hit.paragraphId &&
        f.locator.start === hit.start &&
        f.locator.end === hit.end
    );
  }

  function addFavorite(hit) {
    if (isFaved(hit)) return;
    state.favorites.push({
      id: 'f' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      entryId: state.activeEntryId || 'manual',
      entryName:
        state.entries.find((x) => x.id === state.activeEntryId)?.name || '手动检索',
      locator: {
        paragraphId: hit.paragraphId,
        surface: hit.surface,
        start: hit.start,
        end: hit.end,
        before: hit.before,
        after: hit.after,
      },
      status: 'confirmed',
      reason: 'manual',
      candidates: [],
      globalCandidates: [],
    });
    save();
    renderFavorites();
    renderEntries();
    toast('已收藏该位置');
  }

  function removeFavorite(id) {
    state.favorites = state.favorites.filter((f) => f.id !== id);
    save();
    renderFavorites();
    renderEntries();
  }

  // 全量重新核对：文档被修改后调用
  function reverifyAll(silent) {
    for (const fav of state.favorites) {
      const r = E.verifyFavorite(state.doc, fav);
      fav.status = r.status;
      fav.reason = r.reason;
      fav.candidates = r.candidates || [];
      fav.globalCandidates = r.globalCandidates || [];
      if (r.status === 'confirmed') {
        const c = r.candidate;
        fav.locator = {
          paragraphId: c.paragraphId,
          surface: c.surface,
          start: c.start,
          end: c.end,
          before: c.before,
          after: c.after,
          resolvedByUser: fav.locator.resolvedByUser === true || r.reason === 'user-resolved',
        };
      }
    }
    save();
    renderFavorites();
    if (!silent) {
      const pending = state.favorites.filter((f) => f.status !== 'confirmed').length;
      const ok = state.favorites.filter((f) => f.status === 'confirmed').length;
      toast(pending ? `核对完成：${ok} 条已定位，${pending} 条待确认` : `核对完成：${ok} 条收藏全部自动定位`);
    }
  }

  function confirmCandidate(favId, cand) {
    const fav = state.favorites.find((f) => f.id === favId);
    if (!fav) return;
    fav.locator = {
      paragraphId: cand.paragraphId,
      surface: cand.surface,
      start: cand.start,
      end: cand.end,
      before: cand.before,
      after: cand.after,
      resolvedByUser: true,
    };
    fav.status = 'confirmed';
    fav.reason = 'user-pick';
    fav.candidates = [];
    fav.globalCandidates = [];
    save();
    renderFavorites();
    toast('已按你的选择重新锚定');
  }

  function pendingCount() {
    return state.favorites.filter((f) => f.status !== 'confirmed').length;
  }

  /* ---------- 渲染：引用条目 ---------- */
  function renderEntries() {
    $('#entryList').innerHTML = state.entries
      .map((en) => {
        const sameName = state.entries.filter((x) => x.name === en.name).length > 1;
        const n = favoriteCount(en.id);
        return `
        <button class="entry ${state.activeEntryId === en.id ? 'active' : ''}" data-entry="${en.id}">
          <span class="entry-name">${esc(en.name)}${sameName ? `<span class="dup-tag" title="同名条目，按 id 区分"> ${esc(en.id)}</span>` : ''}</span>
          <span class="entry-query">${esc(en.query)}</span>
          <span class="entry-count">${n > 0 ? `★ ${n}` : ''}</span>
        </button>`;
      })
      .join('');
  }

  /* ---------- 渲染：检索结果 ---------- */
  function renderResults() {
    const host = $('#resultList');
    if (!state.query) {
      host.innerHTML = '<p class="hint">在上方输入检索词，或点击左侧引用条目。</p>';
      return;
    }
    if (!state.hits.length) {
      host.innerHTML = `<p class="hint">未找到与「${esc(state.query)}」匹配的文字。</p>`;
      return;
    }
    host.innerHTML = state.hits
      .map((h, i) => {
        const syn = h.matchType === 'synonym';
        return `
        <div class="hit" data-hit="${i}">
          <div class="hit-head">
            <span class="hit-loc">${esc(locationLabel(h.paragraphId))} · 第 ${h.sentenceIndex} 句 · 字符 ${h.start}–${h.end}</span>
            ${
              syn
                ? `<span class="badge badge-syn">同义词命中：检索词「${esc(h.queryTerm)}」→ 原文实际为「${esc(h.surface)}」</span>`
                : `<span class="badge badge-exact">整词/字面命中</span>`
            }
          </div>
          <p class="ctx">${h.before ? `<span class="ctx-side">${esc(h.before)}</span>` : ''}<mark>${esc(h.hitSentence)}</mark>${h.after ? `<span class="ctx-side">${esc(h.after)}</span>` : ''}</p>
          <div class="hit-actions">
            <button data-goto="${i}">定位原文</button>
            <button data-fav="${i}" ${isFaved(h) ? 'disabled' : ''}>${isFaved(h) ? '已收藏' : '收藏此位置'}</button>
          </div>
        </div>`;
      })
      .join('');
  }

  /* ---------- 渲染：收藏 ---------- */
  function candidateBlock(fav, cand, kind) {
    return `
      <div class="cand">
        <p class="ctx small">${cand.before ? `<span class="ctx-side">${esc(cand.before)}</span>` : ''}<mark>${esc(cand.hitSentence)}</mark>${cand.after ? `<span class="ctx-side">${esc(cand.after)}</span>` : ''}</p>
        <div class="cand-meta">
          <span>${esc(locationLabel(cand.paragraphId))} · 字符 ${cand.start}–${cand.end}${kind === 'global' ? '（其他段落）' : ''}</span>
          <button data-pick="${fav.id}" data-cand='${esc(JSON.stringify(cand))}'>选这里</button>
        </div>
      </div>`;
  }

  function renderFavorites() {
    $('#favCount').textContent = state.favorites.length;
    $('#pendingCount').textContent = pendingCount();
    $('#pendingCountPillNum').textContent = pendingCount();
    $('#recoveryBanner').hidden = pendingCount() === 0;

    const host = $('#favList');
    if (!state.favorites.length) {
      host.innerHTML = '<p class="hint">还没有收藏。在检索结果上点"收藏此位置"，换词后收藏仍会保留。</p>';
      return;
    }
    host.innerHTML = state.favorites
      .map((fav) => {
        const statusBadge = {
          confirmed: '<span class="badge badge-ok">已定位</span>',
          ambiguous: '<span class="badge badge-warn">待确认：两个候选</span>',
          missing: '<span class="badge badge-bad">待确认：目标消失</span>',
        }[fav.status];
        let body;
        if (fav.status === 'confirmed') {
          body = `<p class="ctx small">${fav.locator.before ? `<span class="ctx-side">${esc(fav.locator.before)}</span>` : ''}<mark>${esc(fav.locator.surface)}</mark>${fav.locator.after ? `<span class="ctx-side">${esc(fav.locator.after)}</span>` : ''}</p>`;
        } else if (fav.status === 'ambiguous') {
          body = `
            <p class="warn-text">段落修订后出现两个并列候选，上下文不足以自动区分，请确认：</p>
            ${fav.candidates.map((c) => candidateBlock(fav, c, 'local')).join('')}`;
        } else {
          body = `
            <p class="warn-text">原文字「${esc(fav.locator.surface)}」在原段落中已消失。可在下面的全局候选中重新锚定，或解除收藏：</p>
            ${fav.globalCandidates.length ? fav.globalCandidates.map((c) => candidateBlock(fav, c, 'global')).join('') : '<p class="hint">全文也未找到相同文字。</p>'}`;
        }
        return `
        <div class="fav ${fav.status}">
          <div class="fav-head">
            <span class="fav-entry">${esc(fav.entryName)}</span>
            ${statusBadge}
            <span class="fav-loc">${esc(locationLabel(fav.locator.paragraphId))}</span>
          </div>
          ${body}
          <div class="hit-actions">
            ${fav.status === 'confirmed' ? `<button data-fav-goto="${fav.id}">定位原文</button>` : ''}
            <button class="ghost" data-drop="${fav.id}">解除收藏</button>
          </div>
        </div>`;
      })
      .join('');
  }

  /* ---------- 渲染：原文 ---------- */
  function renderDoc() {
    $('#docTitle').textContent = state.doc.title;
    $('#docView').innerHTML = state.doc.chapters
      .map(
        (ch) => `
      <section class="chapter">
        <h2>${esc(ch.title)}</h2>
        ${ch.sections
          .map(
            (sec) => `
          <div class="section">
            <h3><span class="sec-num">${esc(sec.number)}</span> ${esc(sec.title)}</h3>
            ${sec.paragraphs
              .map(
                (p) => `
              <div class="para" id="para-${esc(p.id)}" data-pid="${esc(p.id)}">
                <span class="pid">${esc(p.id)}</span>
                <div class="para-text" contenteditable="true" spellcheck="false" data-pid="${esc(p.id)}">${esc(p.text)}</div>
              </div>`
              )
              .join('')}
          </div>`
          )
          .join('')}
      </section>`
      )
      .join('');
  }

  /* ---------- 渲染：同义词与修订 ---------- */
  function renderSynonyms() {
    $('#synList').innerHTML = state.synonyms
      .map(
        (group, gi) => `
      <div class="syn-group">
        ${group.map((w, wi) => `<span class="syn-chip">${esc(w)}<button data-syn-del="${gi}:${wi}" title="删除">×</button></span>`).join('')}
      </div>`
      )
      .join('');
  }

  function renderRevisions() {
    $('#revisionList').innerHTML = state.revisions
      .map(
        (r) => `
      <div class="revision ${r.applied ? 'applied' : ''}">
        <div class="rev-title">${esc(r.title)} ${r.applied ? '<span class="badge badge-ok">已应用</span>' : ''}</div>
        <p class="rev-expect">${esc(r.expect)}</p>
        <button data-rev="${r.id}" ${r.applied ? 'disabled' : ''}>${r.applied ? '已应用' : '应用此修订'}</button>
      </div>`
      )
      .join('');
  }

  /* ---------- 定位与高亮 ---------- */
  function clearHighlight() {
    document.querySelectorAll('mark.tmp').forEach((m) => {
      const parent = m.parentNode;
      parent.replaceChild(document.createTextNode(m.textContent), m);
      parent.normalize();
    });
    state.highlightKey = null;
  }

  function highlightRange(paragraphId, start, end) {
    clearHighlight();
    const paraText = document.querySelector(`.para-text[data-pid="${CSS.escape(paragraphId)}"]`);
    if (!paraText) return null;
    const node = paraText.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return paraText;
    try {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const mark = document.createElement('mark');
      mark.className = 'tmp';
      range.surroundContents(mark);
      state.highlightKey = `${paragraphId}:${start}:${end}`;
      return mark;
    } catch (err) {
      return paraText;
    }
  }

  function jumpTo(paragraphId, start, end) {
    const el = document.getElementById('para-' + paragraphId);
    if (!el) {
      toast('目标段落已不存在');
      return;
    }
    const mark = highlightRange(paragraphId, start, end) || el;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }

  /* ---------- 检索 ---------- */
  function runSearch(query, entryId) {
    state.query = String(query || '').trim();
    state.activeEntryId = entryId || null;
    $('#searchInput').value = state.query;
    state.hits = state.query ? E.search(state.doc, state.query, state.synonyms) : [];
    renderEntries();
    renderResults();
  }

  /* ---------- 事件 ---------- */
  function bind() {
    let debounce;
    $('#searchInput').addEventListener('input', (e) => {
      clearTimeout(debounce);
      debounce = setTimeout(() => runSearch(e.target.value, null), 200);
    });
    $('#searchBtn').addEventListener('click', () => runSearch($('#searchInput').value, null));

    $('#entryList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-entry]');
      if (!btn) return;
      const en = state.entries.find((x) => x.id === btn.dataset.entry);
      runSearch(en.query, en.id);
    });

    $('#resultList').addEventListener('click', (e) => {
      const gotoBtn = e.target.closest('[data-goto]');
      const favBtn = e.target.closest('[data-fav]');
      if (gotoBtn) {
        const h = state.hits[Number(gotoBtn.dataset.goto)];
        jumpTo(h.paragraphId, h.start, h.end);
      } else if (favBtn) {
        addFavorite(state.hits[Number(favBtn.dataset.fav)]);
      }
    });

    $('#favList').addEventListener('click', (e) => {
      const drop = e.target.closest('[data-drop]');
      const pick = e.target.closest('[data-pick]');
      const goto = e.target.closest('[data-fav-goto]');
      if (drop) removeFavorite(drop.dataset.drop);
      else if (pick) confirmCandidate(pick.dataset.pick, JSON.parse(pick.dataset.cand));
      else if (goto) {
        const fav = state.favorites.find((f) => f.id === goto.dataset.favGoto);
        if (fav) jumpTo(fav.locator.paragraphId, fav.locator.start, fav.locator.end);
      }
    });

    // 原文段落可直接编辑；失焦后保存并重新核对全部收藏
    $('#docView').addEventListener('blur', (e) => {
      const t = e.target.closest('.para-text');
      if (!t) return;
      const pid = t.dataset.pid;
      const newText = t.textContent;
      let target = null;
      for (const ch of state.doc.chapters)
        for (const sec of ch.sections)
          for (const p of sec.paragraphs) if (p.id === pid) target = p;
      if (target && target.text !== newText) {
        target.text = newText;
        save();
        reverifyAll(false);
        if (state.query) {
          state.hits = E.search(state.doc, state.query, state.synonyms);
          renderResults();
        }
      }
    }, true);

    // 编辑段落时只保留纯文本，避免粘贴带样式内容破坏定位
    $('#docView').addEventListener('paste', (e) => {
      const t = e.target.closest('.para-text');
      if (!t) return;
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, text);
    });

    $('#revisionList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rev]');
      if (!btn) return;
      const rev = state.revisions.find((r) => r.id === btn.dataset.rev);
      if (!rev || rev.applied) return;
      state.doc = E.applyOverrides(state.doc, [{ paragraphId: rev.paragraphId, newText: rev.newText }]);
      rev.applied = true;
      save();
      renderDoc();
      renderRevisions();
      reverifyAll(false);
      if (state.query) {
        state.hits = E.search(state.doc, state.query, state.synonyms);
        renderResults();
      }
    });

    $('#applyAllRev').addEventListener('click', () => {
      const pending = state.revisions.filter((r) => !r.applied);
      if (!pending.length) return toast('修订已全部应用');
      state.doc = E.applyOverrides(
        state.doc,
        pending.map((r) => ({ paragraphId: r.paragraphId, newText: r.newText }))
      );
      pending.forEach((r) => (r.applied = true));
      save();
      renderDoc();
      renderRevisions();
      reverifyAll(false);
      if (state.query) {
        state.hits = E.search(state.doc, state.query, state.synonyms);
        renderResults();
      }
    });

    $('#resetBtn').addEventListener('click', () => {
      if (!confirm('清空草稿（含修订与收藏），恢复内置示例？')) return;
      localStorage.removeItem(STORE_KEY);
      location.reload();
    });

    $('#reverifyBtn').addEventListener('click', () => reverifyAll(false));

    $('#synAddBtn').addEventListener('click', () => {
      const raw = prompt('输入一组同义词，用逗号或顿号分隔，例如：停机，停止运行');
      if (!raw) return;
      const group = raw.split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
      if (group.length < 2) return toast('至少需要两个词');
      state.synonyms.push(group);
      save();
      renderSynonyms();
      if (state.query) runSearch(state.query, state.activeEntryId);
    });

    $('#synList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-syn-del]');
      if (!btn) return;
      const [gi, wi] = btn.dataset.synDel.split(':').map(Number);
      state.synonyms[gi].splice(wi, 1);
      if (state.synonyms[gi].length < 2) state.synonyms.splice(gi, 1);
      save();
      renderSynonyms();
      if (state.query) runSearch(state.query, state.activeEntryId);
    });
  }

  /* ---------- 启动 ---------- */
  const restored = load();
  renderDoc();
  renderEntries();
  renderResults();
  renderFavorites();
  renderSynonyms();
  renderRevisions();
  bind();
  if (restored) {
    reverifyAll(true); // 草稿恢复后继续处理待确认引用
    toast('已恢复上次草稿，可继续处理待确认收藏');
  }
})();
