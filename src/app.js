/* global AssetEngine, SampleData */
(function () {
  'use strict';

  const E = window.AssetEngine;
  const { REGIONS, LANGUAGES, MATERIALS, RULES, LAYOUTS } = window.SampleData;

  const STATUS_LABEL = { ok: '可用', warning: '预警', blocked: '不可用' };
  const STATUS_ICON = { ok: '✓', warning: '!', blocked: '✕' };

  const state = {
    ctx: { region: 'CN', language: 'zh', date: '2026-11-30' },
    swapsByLayout: {}, // layoutId -> { refId: newMaterialId }
    search: '',
    pendingSwap: null,  // { layoutId, refId }
  };

  /* ---------------- 工具 ---------------- */

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function layoutById(id) { return LAYOUTS.find((l) => l.id === id); }
  function materialName(id) { return MATERIALS[id] ? MATERIALS[id].name : '(缺失素材)'; }
  function regionLabel(id) { const r = REGIONS.find((x) => x.id === id); return r ? r.label : id; }
  function languageLabel(id) { const l = LANGUAGES.find((x) => x.id === id); return l ? l.label : id; }

  function formatRange(m) {
    if (m.dateStart && m.dateEnd) return `${m.dateStart} ~ ${m.dateEnd}`;
    if (m.dateEnd) return `止于 ${m.dateEnd}`;
    if (m.dateStart) return `起于 ${m.dateStart}`;
    return '长期有效';
  }

  function formatRuleScope(rule) {
    const parts = [];
    parts.push(`素材：${materialName(rule.materialId)}`);
    parts.push(`地区：${rule.regions && rule.regions.length ? rule.regions.map(regionLabel).join('/') : '不限'}`);
    parts.push(`语言：${rule.languages && rule.languages.length ? rule.languages.map(languageLabel).join('/') : '不限'}`);
    parts.push(`版本：${rule.versions && rule.versions.length ? rule.versions.join('/') : '不限'}`);
    if (rule.dateStart || rule.dateEnd) {
      parts.push(`日期：${rule.dateStart || '…'} ~ ${rule.dateEnd || '…'}`);
    }
    return parts.join('　');
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /* ---------------- 渲染：素材库 ---------------- */

  function renderMaterials() {
    const list = $('material-list');
    $('materials-count').textContent = `${Object.keys(MATERIALS).length} 个素材`;
    list.innerHTML = Object.values(MATERIALS).map((m) => {
      const chips = [];
      chips.push(`<span class="chip">${esc(m.kind)}</span>`);
      if (m.regions && m.regions.length) {
        chips.push(`<span class="chip chip-danger">地区：${m.regions.map(regionLabel).join('/')}</span>`);
      }
      if (m.languages && m.languages.length) {
        chips.push(`<span class="chip chip-danger">语言：${m.languages.map(languageLabel).join('/')}</span>`);
      }
      const hasDate = m.dateStart || m.dateEnd;
      chips.push(`<span class="chip ${hasDate ? 'chip-warn' : ''}">${formatRange(m)}</span>`);
      return `
        <div class="material-card" data-material="${esc(m.id)}" title="点击在预览中定位该素材的所有引用">
          <div class="material-card-head">
            <span class="swatch" style="background:${esc(m.color)}">${esc(m.kind.slice(0, 1))}</span>
            <strong>${esc(m.name)}</strong>
            <span class="material-kind">${esc(m.id)}</span>
          </div>
          <p class="material-note">${esc(m.note)}</p>
          <div class="material-meta">${chips.join('')}</div>
        </div>`;
    }).join('');
  }

  /* ---------------- 渲染：规则 ---------------- */

  function renderRules() {
    $('rule-list').innerHTML = RULES.map((r) => `
      <div class="rule-card">
        <div class="rule-card-head">
          <span class="rule-type ${r.type}">${r.type === 'allow' ? '放行' : '拦截'}</span>
          <strong>${esc(r.name)}</strong>
        </div>
        <p class="rule-scope">${esc(formatRuleScope(r))}</p>
        <p class="rule-reason">${esc(r.reason)}</p>
        <span class="rule-id">${esc(r.id)}</span>
      </div>`).join('');
  }

  /* ---------------- 渲染：状态徽标 / 原因 / 标签 ---------------- */

  function reasonsHtml(evalResult) {
    if (!evalResult.reasons.length) {
      return `<li class="info"><span class="src-label">通过</span>无限制条件命中</li>`;
    }
    return evalResult.reasons.map((reason) => {
      const cls = reason.severity === 'blocked' ? 'blocked'
        : reason.severity === 'warning' ? 'warning' : 'info';
      const src = reason.source === 'material' ? '素材' : '规则';
      return `<li class="${cls}"><span class="src-label">${src}</span>${esc(reason.message)}</li>`;
    }).join('');
  }

  function tagsHtml(tags) {
    if (!tags || !tags.length) return '';
    const clsMap = {
      material: 'tag-material',
      rule: 'tag-rule',
      'rule-allow': 'tag-rule-allow',
      ref: 'tag-ref',
    };
    const stateText = { active: '', resolved: '（已解除）', info: '' };
    return `<div class="slot-tags">${tags.map((t) =>
      `<span class="tag ${clsMap[t.key]} ${t.state === 'resolved' ? 'resolved' : ''}">${esc(t.label)}${stateText[t.state] || ''}</span>`
    ).join('')}</div>`;
  }

  function slotHtml({ materialId, evalResult, clickable, note, searchHit, tags }) {
    const m = MATERIALS[materialId];
    const color = m ? m.color : '#9aa3b0';
    const cls = [
      'slot',
      `status-${evalResult.status}`,
      clickable ? 'slot-clickable' : '',
      searchHit ? 'search-hit' : '',
    ].filter(Boolean).join(' ');
    const attrs = clickable ? 'data-swap="1"' : '';
    const noteHtml = note ? `<div class="${note.cls}">${esc(note.text)}</div>` : '';
    return `
      <div class="${cls}" ${attrs}>
        <div class="slot-head">
          <span class="slot-placeholder" style="background:${esc(color)}">${esc(m ? m.kind : '缺')}</span>
          <span>
            <span class="slot-material">${esc(materialName(materialId))}</span><br />
            <span class="slot-name">${esc(materialId)}</span>
          </span>
          <span class="slot-status-icon" title="${STATUS_LABEL[evalResult.status]}">${STATUS_ICON[evalResult.status]}</span>
        </div>
        <ul class="slot-reasons">${reasonsHtml(evalResult)}</ul>
        ${tagsHtml(tags)}
        ${noteHtml}
      </div>`;
  }

  /* ---------------- 渲染：并排版面 ---------------- */

  function isSearchHit(term, layout, ref, origMaterialId, draftMaterialId) {
    if (!term) return false;
    const hay = [
      ref.slotName, ref.slotId, ref.id,
      origMaterialId, draftMaterialId,
      materialName(origMaterialId), materialName(draftMaterialId),
      layout.name, layout.version,
    ].join(' ').toLowerCase();
    return hay.includes(term);
  }

  function renderLayouts() {
    const term = state.search.trim().toLowerCase();
    $('layout-wrap').innerHTML = LAYOUTS.map((layout) => {
      const swaps = state.swapsByLayout[layout.id] || {};
      const cmp = E.compareLayout(layout, MATERIALS, RULES, state.ctx, swaps);

      const origSlots = cmp.rows.map((row) => slotHtml({
        materialId: row.origMaterialId,
        evalResult: row.origEval,
        clickable: false,
        searchHit: isSearchHit(term, layout, row.ref, row.origMaterialId, row.draftMaterialId),
      })).join('');

      const draftSlots = cmp.rows.map((row) => {
        const changed = row.changed;
        const note = layout.locked
          ? { cls: 'slot-locked-note', text: '🔒 已确认锁定，引用保持原样' }
          : changed
            ? { cls: 'slot-swap-note', text: `↻ 草稿替换：原 ${materialName(row.origMaterialId)}` }
            : null;
        return slotHtml({
          materialId: row.draftMaterialId,
          evalResult: row.draftEval,
          clickable: !layout.locked,
          note,
          tags: row.tags,
          searchHit: isSearchHit(term, layout, row.ref, row.origMaterialId, row.draftMaterialId),
        }).replace('data-swap="1"', `data-swap="1" data-layout="${esc(layout.id)}" data-ref="${esc(row.ref.id)}"`);
      }).join('');

      const draftPill = layout.locked ? cmp.origStatus : cmp.draftStatus;
      return `
        <div class="layout-block">
          <div class="layout-title">
            <strong>${esc(layout.name)}</strong>
            <span class="layout-badge ${layout.locked ? 'locked' : 'draft'}">
              ${layout.locked ? '🔒 已确认锁定' : '✎ 草稿可编辑'}
            </span>
            <span class="muted">版本 ${esc(layout.version)} · 版面语言 ${esc(languageLabel(layout.language))} · ${layout.refs.length} 次引用 · 草稿替换 ${Object.keys(swaps).length} 处</span>
            <span class="status-pill ${draftPill}">${STATUS_LABEL[draftPill]}</span>
          </div>
          <div class="compare-cols">
            <div class="compare-col">
              <div class="compare-col-title">原版（已发布引用）· ${STATUS_LABEL[cmp.origStatus]}</div>
              ${origSlots}
            </div>
            <div class="compare-col">
              <div class="compare-col-title">草稿（当前上下文评估）· ${STATUS_LABEL[cmp.draftStatus]}</div>
              ${draftSlots}
            </div>
          </div>
        </div>`;
    }).join('');
  }

  /* ---------------- 渲染：汇总 ---------------- */

  function renderSummary() {
    const totals = E.summarize(LAYOUTS, MATERIALS, RULES, state.ctx, state.swapsByLayout);
    $('summary-line').innerHTML =
      `当前上下文 ${esc(regionLabel(state.ctx.region))} / ${esc(languageLabel(state.ctx.language))} / ${esc(state.ctx.date)}` +
      `　共 ${totals.layouts} 个版面、${totals.refs} 次引用：` +
      `<b class="blocked">${totals.blocked} 不可用</b> · ` +
      `<b class="warning">${totals.warning} 预警</b> · ` +
      `<b class="ok">${totals.ok} 可用</b>`;
  }

  function renderAll() {
    renderMaterials();
    renderRules();
    renderLayouts();
    renderSummary();
  }

  /* ---------------- 替换弹层 ---------------- */

  function openSwap(layoutId, refId) {
    const layout = layoutById(layoutId);
    if (layout.locked) return;
    state.pendingSwap = { layoutId, refId };
    const ref = layout.refs.find((r) => r.id === refId);
    const swaps = state.swapsByLayout[layoutId] || {};
    const currentId = E.effectiveMaterialId(ref, swaps);

    $('swap-context').textContent =
      `${layout.name}（${layout.version}）· ${ref.slotName} · 当前素材：${materialName(currentId)}`;

    const select = $('sel-swap-material');
    select.innerHTML = Object.values(MATERIALS)
      .filter((m) => m.id !== currentId)
      .map((m) => `<option value="${esc(m.id)}">${esc(m.name)}（${esc(m.id)}）</option>`).join('');

    document.querySelector('input[name="swap-scope"][value="single"]').checked = true;
    updateSwapPreview();
    $('swap-modal').hidden = false;
  }

  function closeSwap() {
    state.pendingSwap = null;
    $('swap-modal').hidden = true;
  }

  function updateSwapPreview() {
    const { layoutId, refId } = state.pendingSwap;
    if (!layoutId) return;
    const layout = layoutById(layoutId);
    const swaps = state.swapsByLayout[layoutId] || {};
    const scope = document.querySelector('input[name="swap-scope"]:checked').value;
    const newId = $('sel-swap-material').value;

    const nextSwaps = E.applySwap(layout, swaps, refId, newId, scope);
    const layoutCtx = {
      region: state.ctx.region,
      language: state.ctx.language,
      date: state.ctx.date,
      version: layout.version,
      layoutId: layout.id,
    };
    const affectedCount = layout.refs
      .filter((r) => E.effectiveMaterialId(r, nextSwaps) !== E.effectiveMaterialId(r, swaps))
      .length;
    const trial = E.evaluateReference(MATERIALS[newId], RULES, layoutCtx);

    const affectedText = scope === 'version-all'
      ? `本版所有同素材引用（${affectedCount} 处槽位）`
      : `选中的 1 处槽位${affectedCount === 0 ? '（将撤销已有替换）' : ''}`;
    $('swap-preview').innerHTML =
      `应用范围：${esc(affectedText)}<br/>` +
      `替换后「${esc(materialName(newId))}」在当前上下文的状态：` +
      `<b class="${trial.status}">${STATUS_LABEL[trial.status]}</b>` +
      (trial.reasons.length ? `（${esc(trial.reasons.map((r) => r.message).join('；'))}）` : '（无限制命中）');
  }

  function confirmSwap() {
    const { layoutId, refId } = state.pendingSwap;
    if (!layoutId) return;
    const layout = layoutById(layoutId);
    const scope = document.querySelector('input[name="swap-scope"]:checked').value;
    const newId = $('sel-swap-material').value;
    const swaps = state.swapsByLayout[layoutId] || {};
    state.swapsByLayout[layoutId] = E.applySwap(layout, swaps, refId, newId, scope);
    closeSwap();
    renderLayouts();
    renderSummary();
  }

  /* ---------------- 检查报告 ---------------- */

  function openReport() {
    const report = E.buildReport(LAYOUTS, MATERIALS, RULES, state.ctx, state.swapsByLayout);
    $('report-meta').textContent =
      `生成于 ${new Date(report.generatedAt).toLocaleString('zh-CN')} · ` +
      `上下文：${regionLabel(report.context.region)} / ${languageLabel(report.context.language)} / ${report.context.date}`;

    $('report-body').innerHTML = report.layouts.map((layout) => {
      const rows = layout.slots.map((slot) => {
        const reasonHtml = slot.reasons.length
          ? slot.reasons.map((r) => {
            const cls = r.severity === 'blocked' ? 'report-reason'
              : r.severity === 'warning' ? 'report-reason warn' : 'report-reason info';
            const src = r.source === 'material' ? '素材' : '规则';
            return `<div class="${cls}">[${src}] ${esc(r.message)}</div>`;
          }).join('')
          : '<span class="muted">—</span>';
        const suppressed = slot.suppressed.length
          ? slot.suppressed.map((r) =>
              `<div class="report-reason resolved">放行：${esc(r.message)}（规则 ${esc(r.byRuleIds.join(','))} 压制）</div>`).join('')
          : '';
        return `
          <tr>
            <td>${esc(slot.slotName)}<br /><span class="material-id">${esc(slot.refId)}</span></td>
            <td>${esc(slot.materialName)}<br /><span class="material-id">${esc(slot.materialId)}</span></td>
            <td><span class="status-pill ${slot.status}">${STATUS_LABEL[slot.status]}</span></td>
            <td>${reasonHtml}${suppressed}</td>
          </tr>`;
      }).join('');
      return `
        <div class="report-layout">
          <div class="report-layout-title">
            ${esc(layout.layoutName)}
            <span class="layout-badge ${layout.locked ? 'locked' : 'draft'}">${layout.locked ? '已锁定' : '草稿'}</span>
            <span class="muted">版本 ${esc(layout.version)} · 状态 ${STATUS_LABEL[layout.status]} · 草稿替换 ${layout.swapCount} 处</span>
          </div>
          <table class="report-table">
            <thead><tr><th>槽位 / 引用</th><th>实际素材</th><th>状态</th><th>命中与放行记录</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`;
    }).join('');
    $('report-modal').hidden = false;
  }

  /* ---------------- 导出 ---------------- */

  function exportJSON() {
    const report = E.buildReport(LAYOUTS, MATERIALS, RULES, state.ctx, state.swapsByLayout);
    const stamp = state.ctx.date;
    download(`layout-asset-report-${state.ctx.region}-${stamp}.json`,
      JSON.stringify(report, null, 2), 'application/json');
  }

  function exportCSV() {
    const report = E.buildReport(LAYOUTS, MATERIALS, RULES, state.ctx, state.swapsByLayout);
    download(`layout-asset-report-${state.ctx.region}-${state.ctx.date}.csv`,
      E.toCSV(report), 'text/csv;charset=utf-8');
  }

  /* ---------------- 事件与初始化 ---------------- */

  function initSelectors() {
    $('sel-region').innerHTML = REGIONS.map((r) =>
      `<option value="${esc(r.id)}"${r.id === state.ctx.region ? ' selected' : ''}>${esc(r.label)}（${esc(r.id)}）</option>`).join('');
    $('sel-language').innerHTML = LANGUAGES.map((l) =>
      `<option value="${esc(l.id)}"${l.id === state.ctx.language ? ' selected' : ''}>${esc(l.label)}（${esc(l.id)}）</option>`).join('');
    $('inp-date').value = state.ctx.date;
  }

  let searchTimer = null;
  function bindEvents() {
    $('sel-region').addEventListener('change', (e) => {
      state.ctx.region = e.target.value;
      renderLayouts();
      renderSummary();
    });
    $('sel-language').addEventListener('change', (e) => {
      state.ctx.language = e.target.value;
      renderLayouts();
      renderSummary();
    });
    $('inp-date').addEventListener('change', (e) => {
      state.ctx.date = e.target.value;
      renderLayouts();
      renderSummary();
    });
    $('inp-search').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = e.target.value;
        renderLayouts();
      }, 120);
    });

    // 素材卡片点击 -> 以素材 ID 作为定位关键字
    $('material-list').addEventListener('click', (e) => {
      const card = e.target.closest('.material-card');
      if (!card) return;
      state.search = card.dataset.material;
      $('inp-search').value = state.search;
      renderLayouts();
      document.querySelectorAll('.material-card').forEach((c) =>
        c.classList.toggle('highlight', c === card));
    });

    // 事件委托：草稿侧槽位点击替换
    $('layout-wrap').addEventListener('click', (e) => {
      const slot = e.target.closest('[data-swap="1"]');
      if (!slot) return;
      openSwap(slot.dataset.layout, slot.dataset.ref);
    });

    $('btn-swap-cancel').addEventListener('click', closeSwap);
    $('btn-swap-confirm').addEventListener('click', confirmSwap);
    $('sel-swap-material').addEventListener('change', updateSwapPreview);
    document.querySelectorAll('input[name="swap-scope"]').forEach((radio) =>
      radio.addEventListener('change', updateSwapPreview));

    $('btn-report').addEventListener('click', openReport);
    $('btn-report-close').addEventListener('click', () => { $('report-modal').hidden = true; });
    $('btn-export-json').addEventListener('click', exportJSON);
    $('btn-export-csv').addEventListener('click', exportCSV);
    $('btn-reset').addEventListener('click', () => {
      state.swapsByLayout = {};
      renderLayouts();
      renderSummary();
    });

    [['swap-modal', closeSwap], ['report-modal', () => { $('report-modal').hidden = true; }]]
      .forEach(([id, fn]) => $(id).addEventListener('click', (e) => {
        if (e.target.id === id) fn();
      }));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSwap();
        $('report-modal').hidden = true;
      }
    });
  }

  initSelectors();
  bindEvents();
  renderAll();
})();
