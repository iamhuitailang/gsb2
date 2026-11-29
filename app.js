/* UI 逻辑: 并排预览、范围切换、引用处理、冻结/比较、撤销、导出与验证。 */
(function () {
  'use strict';

  const state = {
    doc: buildSampleDoc(),
    decisions: {},        // refKey -> 'remove'
    history: [],          // {label, scopeChanges:[{id,prev}], decisionChanges:[{key,prev}]}
    frozen: null,         // {time, lines}
    lastSectionTarget: null,
  };

  const $ = function (id) { return document.getElementById(id); };
  const esc = Core.escapeHtml;

  /* ---------- 历史 / 撤销 ---------- */

  function pushHistory(entry) {
    state.history.push(entry);
    $('btn-undo').disabled = false;
    setStatus('已记录: ' + entry.label + ' (可撤销)');
  }

  function undo() {
    const entry = state.history.pop();
    if (!entry) return;
    (entry.scopeChanges || []).forEach(function (c) {
      const found = Core.findAny(state.doc, c.id);
      if (found) found.node.scope = c.prev;
    });
    (entry.decisionChanges || []).forEach(function (c) {
      if (c.prev == null) delete state.decisions[c.key];
      else state.decisions[c.key] = c.prev;
    });
    $('btn-undo').disabled = state.history.length === 0;
    setStatus('已撤销: ' + entry.label);
    renderAll();
  }

  /* ---------- 内部稿树 ---------- */

  function scopeBadge(eff, explicit) {
    const cls = eff === 'internal' ? 'internal' : 'public';
    const label = eff === 'internal' ? '内部' : '公开';
    return '<span class="badge ' + cls + '">' + label + '</span>' +
      (explicit ? '<span class="badge explicit">单独设置</span>' : '');
  }

  function scopeSelect(id, current) {
    return '<select class="scope-select" data-id="' + id + '">' +
      ['inherit', 'public', 'internal'].map(function (v) {
        const label = v === 'inherit' ? '跟随章节' : (v === 'public' ? '公开' : '内部');
        return '<option value="' + v + '"' + (v === current ? ' selected' : '') + '>' + label + '</option>';
      }).join('') + '</select>';
  }

  function renderInternal() {
    const scopes = Core.resolveScopes(state.doc);
    let html = '';
    Core.walkSections(state.doc, function (sec) {
      const eff = scopes.get(sec.id);
      const isRoot = sec.id === state.doc.id;
      html += '<div class="sec">';
      html += '<div class="sec-head">' +
        '<span class="sec-title">' + esc(sec.title) + '</span>' +
        scopeBadge(eff, sec.scope !== 'inherit') +
        (isRoot ? '' : '<button class="mini" data-switch="' + sec.id + '">整体切换范围…</button>') +
        '</div>';
      (sec.blocks || []).forEach(function (b) {
        const beff = scopes.get(b.id);
        html += '<div class="block scope-' + beff + (b.type === 'aside' ? ' aside' : '') + '">' +
          '<p>' + esc(b.text) + '</p>' +
          '<div class="meta">' + scopeBadge(beff, b.scope !== 'inherit') + scopeSelect(b.id, b.scope) + '</div>' +
          '</div>';
      });
      (sec.footnotes || []).forEach(function (f) {
        const feff = scopes.get(f.id);
        html += '<div class="block scope-' + feff + '">' +
          '<p>脚注: ' + esc(f.text) + '</p>' +
          '<div class="meta">' + scopeBadge(feff, f.scope !== 'inherit') + scopeSelect(f.id, f.scope) + '</div>' +
          '</div>';
      });
      html += '</div>';
    });
    $('internal-tree').innerHTML = html;

    document.querySelectorAll('#internal-tree .scope-select').forEach(function (sel) {
      sel.addEventListener('change', function () {
        const id = sel.dataset.id;
        const found = Core.findAny(state.doc, id);
        if (!found) return;
        const prev = found.node.scope;
        found.node.scope = sel.value;
        pushHistory({
          label: Core.nodeLabel(state.doc, id) + ' 范围改为 ' + sel.value,
          scopeChanges: [{ id: id, prev: prev }],
        });
        renderAll();
      });
    });
    document.querySelectorAll('[data-switch]').forEach(function (btn) {
      btn.addEventListener('click', function () { openSectionSwitch(btn.dataset.switch); });
    });
  }

  /* ---------- 章节整体切换 (预览 + 应用 + 逐项改回) ---------- */

  function openSectionSwitch(sectionId) {
    const sec = Core.findSection(state.doc, sectionId);
    const cur = sec.scope === 'inherit' ? Core.resolveScopes(state.doc).get(sectionId) : sec.scope;
    const target = cur === 'internal' ? 'public' : 'internal';
    showSectionPreview(sectionId, target);
  }

  function showSectionPreview(sectionId, target) {
    const sec = Core.findSection(state.doc, sectionId);
    const pv = Core.previewSectionScope(state.doc, sectionId, target);
    const targetLabel = target === 'internal' ? '内部' : '公开';

    let html = '<h3>将章节「' + esc(sec.title) + '」整体切换为 ' + targetLabel + '</h3>';
    html += '<p>切换后随动的子段 (' + pv.affected.length + ' 项):</p>';
    html += '<ul class="list-affected">' +
      (pv.affected.length ? pv.affected.map(function (a) {
        return '<li>' + esc(a.title) + ' — ' + a.from + ' → ' + a.to + '</li>';
      }).join('') : '<li>(无)</li>') + '</ul>';
    html += '<p>已有单独设置、不受影响的子段 (' + pv.pinned.length + ' 项):</p>';
    html += '<ul class="list-pinned">' +
      (pv.pinned.length ? pv.pinned.map(function (p) {
        return '<li>' + esc(p.title) + ' — 固定为 ' + (p.scope === 'internal' ? '内部' : '公开') + '</li>';
      }).join('') : '<li>(无)</li>') + '</ul>';
    html += '<div class="modal-actions">' +
      '<button id="sw-cancel">取消</button>' +
      '<button id="sw-apply">应用切换</button>' +
      '</div>';

    openModal(html);
    $('sw-cancel').addEventListener('click', closeModal);
    $('sw-apply').addEventListener('click', function () {
      const prev = sec.scope;
      sec.scope = target;
      pushHistory({
        label: '章节「' + sec.title + '」整体切换为 ' + targetLabel,
        scopeChanges: [{ id: sectionId, prev: prev }],
      });
      renderAll();
      showRevertPanel(sectionId, pv.affected);
    });
  }

  /* 应用后: 列出被带动的项, 允许逐项改回 (写入显式设置) */
  function showRevertPanel(sectionId, affected) {
    const sec = Core.findSection(state.doc, sectionId);
    let html = '<h3>「' + esc(sec.title) + '」已切换 — 可逐项改回</h3>';
    if (!affected.length) {
      html += '<p>没有随动的子段。</p>';
    } else {
      html += '<ul class="list-affected">' + affected.map(function (a) {
        return '<li>' + esc(a.title) + ' — 现为 ' + a.to +
          ' <button class="mini" data-revert="' + a.id + '" data-prev="' + a.from + '">改回 ' + a.from + '</button></li>';
      }).join('') + '</ul>';
    }
    html += '<div class="modal-actions"><button id="rv-close">完成</button></div>';
    openModal(html);
    $('rv-close').addEventListener('click', closeModal);
    document.querySelectorAll('[data-revert]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const id = btn.dataset.revert;
        const found = Core.findAny(state.doc, id);
        if (!found) return;
        const prev = found.node.scope;
        found.node.scope = btn.dataset.prev; // 显式固定为切换前的有效范围
        pushHistory({
          label: Core.nodeLabel(state.doc, id) + ' 改回 ' + btn.dataset.prev,
          scopeChanges: [{ id: id, prev: prev }],
        });
        btn.disabled = true;
        btn.textContent = '已改回';
        renderAll();
      });
    });
  }

  /* ---------- 外发版预览 + 引用警告 ---------- */

  function renderExternal() {
    const ext = Core.buildExternal(state.doc, state.decisions);

    let html = '';
    ext.sections.forEach(function (sec) {
      if (sec.number) {
        html += '<h3><span class="sec-num">' + esc(sec.number) + '</span>' + esc(sec.title) + '</h3>';
      }
      sec.blocks.forEach(function (b) {
        const text = highlightDangling(esc(b.text));
        if (b.type === 'aside') html += '<aside>' + text + '</aside>';
        else html += '<p>' + text + '</p>';
      });
    });
    if (ext.footnotes.length) {
      html += '<div class="footnotes"><strong>脚注</strong><ol>' +
        ext.footnotes.map(function (f) { return '<li>' + esc(f.text) + '</li>'; }).join('') +
        '</ol></div>';
    }
    $('external-view').innerHTML = html;

    renderWarnings(ext);
    applySearchHighlight();
  }

  function highlightDangling(escapedText) {
    return escapedText.replace(/⟦(未处理的引用: .*?)⟧/g, function (_, inner) {
      return '<span class="dangling" title="该引用指向内部内容, 需在左侧警告面板处理">⟦' + inner + '⟧</span>';
    });
  }

  function renderWarnings(ext) {
    const panel = $('warnings-panel');
    if (!ext.warnings.length) {
      panel.classList.add('hidden');
      panel.innerHTML = '';
      return;
    }
    panel.classList.remove('hidden');
    let html = '<h3>⚠ 公开内容引用了内部目标 (' + ext.warnings.length + ' 处)</h3>';
    ext.warnings.forEach(function (w, i) {
      const block = Core.findAny(state.doc, w.blockId);
      html += '<div class="warn-item">' +
        '<div>位置: ' + esc(block ? Core.nodeLabel(state.doc, w.blockId) : w.blockId) + '</div>' +
        '<div>引用目标: ' + esc(w.targetLabel) + '</div>' +
        '<div class="actions">' +
        (w.targetExists
          ? '<button class="mini" data-retarget="' + i + '">改为公开指向 (目标设为公开)</button>'
          : '') +
        '<button class="mini" data-removeref="' + i + '">从外发版移除此引用</button>' +
        '</div></div>';
    });
    panel.innerHTML = html;

    panel.querySelectorAll('[data-retarget]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const w = ext.warnings[Number(btn.dataset.retarget)];
        const found = Core.findAny(state.doc, w.targetId);
        if (!found) return;
        const prev = found.node.scope;
        found.node.scope = 'public';
        pushHistory({
          label: '引用目标 ' + Core.nodeLabel(state.doc, w.targetId) + ' 设为公开',
          scopeChanges: [{ id: w.targetId, prev: prev }],
        });
        renderAll();
      });
    });
    panel.querySelectorAll('[data-removeref]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const w = ext.warnings[Number(btn.dataset.removeref)];
        const prev = state.decisions[w.refKey] == null ? null : state.decisions[w.refKey];
        state.decisions[w.refKey] = 'remove';
        pushHistory({
          label: '从外发版移除指向 ' + w.targetLabel + ' 的引用',
          decisionChanges: [{ key: w.refKey, prev: prev }],
        });
        renderAll();
      });
    });
  }

  /* ---------- 冻结 / 比较 ---------- */

  function freeze() {
    const ext = Core.buildExternal(state.doc, state.decisions);
    if (ext.warnings.length) {
      if (!confirm('还有 ' + ext.warnings.length + ' 处未处理的内部引用, 仍要冻结吗?')) return;
    }
    state.frozen = { time: new Date().toLocaleString(), lines: ext.lines };
    $('btn-diff').disabled = false;
    $('frozen-badge').textContent = '已冻结 @ ' + state.frozen.time;
    $('frozen-badge').classList.remove('hidden');
    setStatus('外发版已冻结 (' + ext.lines.length + ' 行)。后续编辑内部稿后可点 "与冻结版比较"。');
  }

  function showDiff() {
    if (!state.frozen) return;
    const ext = Core.buildExternal(state.doc, state.decisions);
    const diff = Core.diffLines(state.frozen.lines, ext.lines);
    let html = '<h3>与冻结版 (' + esc(state.frozen.time) + ') 的差异</h3>';
    const changed = diff.some(function (d) { return d.type !== 'same'; });
    if (!changed) html += '<p>当前外发版与冻结版一致。</p>';
    html += '<div>' + diff.map(function (d) {
      const cls = d.type === 'add' ? ' diff-add' : d.type === 'del' ? ' diff-del' : '';
      const sign = d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : '  ';
      return '<div class="diff-line' + cls + '">' + esc(sign + d.text) + '</div>';
    }).join('') + '</div>';
    html += '<div class="modal-actions"><button id="df-close">关闭</button></div>';
    openModal(html);
    $('df-close').addEventListener('click', closeModal);
  }

  /* ---------- 导出 / 重新打开 / 验证 ---------- */

  function doExport() {
    const ext = Core.buildExternal(state.doc, state.decisions);
    if (ext.warnings.length &&
        !confirm('还有 ' + ext.warnings.length + ' 处未处理的内部引用, 仍要导出吗?')) return;
    const html = Core.generateExport(state.doc, state.decisions);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'GX-200-说明书-外发版.html';
    a.click();
    URL.revokeObjectURL(a.href);
    setStatus('已导出外发版 HTML (仅含公开内容)。');
  }

  function reopenExport(file) {
    const reader = new FileReader();
    reader.onload = function () {
      const payload = Core.parseExport(String(reader.result));
      if (!payload) { setStatus('无法识别该文件: 不是本工具导出的外发版。'); return; }
      let html = '<h3>已重新打开外发版: ' + esc(payload.title) + '</h3>' +
        '<p>导出时间: ' + esc(payload.exportedAt) + '</p>';
      payload.sections.forEach(function (sec) {
        if (sec.number) html += '<h4>' + esc(sec.number + ' ' + sec.title) + '</h4>';
        sec.blocks.forEach(function (b) {
          html += b.type === 'aside' ? '<p><em>' + esc(b.text) + '</em></p>' : '<p>' + esc(b.text) + '</p>';
        });
      });
      if (payload.footnotes.length) {
        html += '<p><strong>脚注</strong></p><ol>' +
          payload.footnotes.map(function (f) { return '<li>' + esc(f.text) + '</li>'; }).join('') + '</ol>';
      }
      html += '<div class="modal-actions"><button id="ro-close">关闭</button></div>';
      openModal(html);
      $('ro-close').addEventListener('click', closeModal);
    };
    reader.readAsText(file);
  }

  /* 需求 5 的自动验证: 可重新打开、编号连续、无内部内容泄漏、脚注引用完整 */
  function validateExport() {
    const html = Core.generateExport(state.doc, state.decisions);
    const checks = [];

    // 1. 可重新打开 (round-trip)
    const payload = Core.parseExport(html);
    checks.push({ name: '导出的外发版可重新打开 (内嵌数据可解析)', pass: !!payload });

    // 2. 章节编号连续
    let numberingOk = true;
    if (payload) {
      const byDepth = {};
      payload.sections.forEach(function (sec) {
        if (!sec.number) return;
        const parts = sec.number.split('.').map(Number);
        const key = parts.slice(0, -1).join('.');
        byDepth[key] = byDepth[key] || 0;
        byDepth[key] += 1;
        if (parts[parts.length - 1] !== byDepth[key]) numberingOk = false;
      });
    }
    checks.push({ name: '章节编号连续 (无跳号)', pass: numberingOk });

    // 3. 内部内容零泄漏: 所有内部段落/脚注文本均不出现在导出中
    const scopes = Core.resolveScopes(state.doc);
    const leaked = [];
    Core.walkSections(state.doc, function (sec) {
      (sec.blocks || []).forEach(function (b) {
        if (scopes.get(b.id) === 'internal' && html.indexOf(b.text.slice(0, 20)) !== -1) leaked.push(b.id);
      });
      (sec.footnotes || []).forEach(function (f) {
        if (scopes.get(f.id) === 'internal' && html.indexOf(f.text.slice(0, 20)) !== -1) leaked.push(f.id);
      });
      if (scopes.get(sec.id) === 'internal' && sec.id !== state.doc.id && html.indexOf(sec.title + '</h') !== -1) {
        leaked.push(sec.id);
      }
    });
    checks.push({ name: '内部段落/脚注/章节标题零泄漏 (搜索与复制只能得到外发内容)', pass: leaked.length === 0,
                  detail: leaked.length ? '泄漏: ' + leaked.join(', ') : '' });

    // 4. 无未处理引用
    const ext = Core.buildExternal(state.doc, state.decisions);
    checks.push({ name: '无未处理的内部引用', pass: ext.warnings.length === 0,
                  detail: ext.warnings.length ? ext.warnings.length + ' 处待处理' : '' });

    // 5. 脚注编号与正文引用一致
    let fnOk = true;
    if (payload) {
      const nums = payload.footnotes.map(function (f) { return f.num; });
      for (let i = 0; i < nums.length; i++) if (nums[i] !== i + 1) fnOk = false;
    }
    checks.push({ name: '脚注连续重编号', pass: fnOk });

    const allPass = checks.every(function (c) { return c.pass; });
    let htmlOut = '<h3>外发版验证: ' + (allPass ? '全部通过 ✓' : '存在问题 ✗') + '</h3><ul>' +
      checks.map(function (c) {
        return '<li class="' + (c.pass ? 'check-pass' : 'check-fail') + '">' +
          (c.pass ? '✓ ' : '✗ ') + esc(c.name) +
          (c.detail ? ' — ' + esc(c.detail) : '') + '</li>';
      }).join('') + '</ul>';
    htmlOut += '<div class="modal-actions"><button id="va-close">关闭</button></div>';
    openModal(htmlOut);
    $('va-close').addEventListener('click', closeModal);
  }

  /* ---------- 搜索 (仅外发内容) ---------- */

  function applySearchHighlight() {
    const q = $('search-input').value.trim();
    const view = $('external-view');
    view.querySelectorAll('mark').forEach(function (mk) {
      mk.replaceWith(document.createTextNode(mk.textContent));
    });
    view.normalize();
    if (!q) { $('search-count').textContent = ''; return; }
    let count = 0;
    const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      const idx = node.textContent.indexOf(q);
      if (idx === -1) return;
      const after = node.splitText(idx);
      after.splitText(q.length);
      const mark = document.createElement('mark');
      mark.textContent = after.textContent;
      after.replaceWith(mark);
      count += 1;
    });
    $('search-count').textContent = count + ' 处 (仅外发版)';
  }

  /* ---------- 模态框 / 状态 ---------- */

  function openModal(html) {
    $('modal').innerHTML = html;
    $('modal-backdrop').classList.remove('hidden');
  }
  function closeModal() { $('modal-backdrop').classList.add('hidden'); }
  function setStatus(msg) { $('status-bar').textContent = msg; }

  /* ---------- 主流程 ---------- */

  function renderAll() {
    renderInternal();
    renderExternal();
    const ext = Core.buildExternal(state.doc, state.decisions);
    const scopes = Core.resolveScopes(state.doc);
    let pubCount = 0, intCount = 0;
    Core.walkSections(state.doc, function (sec) {
      (sec.blocks || []).forEach(function (b) {
        if (scopes.get(b.id) === 'internal') intCount++; else pubCount++;
      });
    });
    setStatus('段落统计: 公开 ' + pubCount + ' / 内部 ' + intCount +
      (ext.warnings.length ? ' · ⚠ ' + ext.warnings.length + ' 处引用待处理' : ' · 引用均已处理'));
  }

  function init() {
    $('btn-export').addEventListener('click', doExport);
    $('btn-validate').addEventListener('click', validateExport);
    $('btn-freeze').addEventListener('click', freeze);
    $('btn-diff').addEventListener('click', showDiff);
    $('btn-undo').addEventListener('click', undo);
    $('btn-copy').addEventListener('click', function () {
      const ext = Core.buildExternal(state.doc, state.decisions);
      navigator.clipboard.writeText(ext.lines.join('\n')).then(function () {
        setStatus('已复制外发版全文 (' + ext.lines.length + ' 行, 仅公开内容)。');
      });
    });
    $('search-input').addEventListener('input', applySearchHighlight);
    $('file-reopen').addEventListener('change', function (e) {
      if (e.target.files[0]) reopenExport(e.target.files[0]);
      e.target.value = '';
    });
    $('modal-backdrop').addEventListener('click', function (e) {
      if (e.target === $('modal-backdrop')) closeModal();
    });
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
