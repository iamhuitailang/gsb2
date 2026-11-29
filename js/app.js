/* 分区审核页 UI 编排。所有业务规则都在 core.js，本文件只负责渲染与交互 */
(function () {
  'use strict';

  const C = window.ZRCore;
  const S = window.ZRStorage;
  const seed = window.ZRSeed;

  let state = null;

  // ---------- 基础工具 ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function now() {
    return new Date().toISOString();
  }

  function persist() {
    S.save(state);
  }

  function commit(next) {
    state = next;
    persist();
    render();
  }

  let toastTimer = null;
  function toast(msg, action) {
    const el = $('#toast');
    el.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = msg;
    el.appendChild(span);
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'toast-btn';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        action.run();
        hideToast();
      });
      el.appendChild(btn);
    }
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 6000 : 3200);
  }
  function hideToast() {
    $('#toast').classList.remove('show');
  }

  // ---------- 初始化 ----------
  function init() {
    const stored = S.load();
    state = stored || C.createInitialState(seed);
    bindStaticEvents();
    bindModalEvents();
    render();
  }

  // ---------- 双栏锁定与选中 ----------

  function toggleLock(paneIdx) {
    const pane = state.panes[paneIdx];
    const other = state.panes[paneIdx ^ 1];
    const next = structuredClone(state);
    const target = next.panes[paneIdx];
    if (target.locked) {
      target.locked = false;
      target.lockedMaterialId = null;
    } else {
      const lockId = target.selectedMaterialId || (C.visibleRows(next, target)[0] || {}).materialId || null;
      if (!lockId) return;
      target.locked = true;
      target.lockedMaterialId = lockId;
      // 开启锁定的同时，把另一边带到同一张材料
      if (C.isMember(next, other.zoneId, lockId)) {
        next.panes[paneIdx ^ 1].selectedMaterialId = lockId;
      }
    }
    commit(next);
  }

  function selectMaterial(paneIdx, materialId) {
    const next = structuredClone(state);
    const pane = next.panes[paneIdx];
    const prevId = pane.selectedMaterialId;
    pane.selectedMaterialId = materialId;
    if (pane.locked) pane.lockedMaterialId = materialId;
    // 锁定状态下把另一栏带到同一张材料；另一边筛选由其自身视图状态保持不变
    if (pane.locked) {
      const other = next.panes[paneIdx ^ 1];
      if (C.isMember(next, other.zoneId, materialId)) other.selectedMaterialId = materialId;
    }
    if (prevId !== materialId) commit(next);
  }

  function changeZone(paneIdx, zoneId) {
    const next = structuredClone(state);
    const pane = next.panes[paneIdx];
    pane.zoneId = zoneId;
    // 锁定的材料若仍属于新分区则保持焦点，否则退回该分区第一条
    const lockId = pane.locked ? pane.lockedMaterialId : pane.selectedMaterialId;
    if (lockId && C.isMember(next, zoneId, lockId)) {
      pane.selectedMaterialId = lockId;
    } else {
      pane.selectedMaterialId = (next.memberships[zoneId] || [])[0] || null;
      if (pane.locked) {
        pane.locked = false;
        pane.lockedMaterialId = null;
      }
    }
    pane.scrollTop = 0;
    commit(next);
  }

  function changeFilter(paneIdx, patch) {
    const next = structuredClone(state);
    Object.assign(next.panes[paneIdx].filter, patch);
    // 筛选不改变另一边；焦点材料 id 原样保留，被过滤隐藏时在详情区给出提示
    commit(next);
  }

  // ---------- 勾选与批量确认 ----------

  function toggleCheck(paneIdx, key, checked) {
    const next = structuredClone(state);
    const set = new Set(next.panes[paneIdx].checked);
    if (checked) set.add(key);
    else set.delete(key);
    next.panes[paneIdx].checked = [...set];
    state = next;
    persist();
    renderBatchBar();
    updateRowCheckbox(key, checked);
    updateHeaderCheckbox(paneIdx);
  }

  function toggleCheckVisible(paneIdx, checked) {
    const next = structuredClone(state);
    const pane = next.panes[paneIdx];
    const rows = C.visibleRows(next, pane);
    const set = new Set(pane.checked);
    rows.forEach((r) => {
      const k = C.recKey(pane.zoneId, r.materialId);
      if (checked) set.add(k);
      else set.delete(k);
    });
    pane.checked = [...set];
    state = next;
    persist();
    render();
  }

  function checkedKeys() {
    return [...new Set(state.panes.flatMap((p) => p.checked))];
  }

  function openBatchModal() {
    const keys = checkedKeys();
    if (!keys.length) {
      toast('还没有勾选任何材料');
      return;
    }
    const plan = C.buildBatchPlan(state, keys);
    renderBatchModal(plan);
    openModal('batch-modal');
  }

  function confirmBatch() {
    const keys = checkedKeys();
    const plan = C.buildBatchPlan(state, keys);
    const { state: next, updated } = C.applyBatchPlan(state, plan, now());
    next.panes.forEach((p) => (p.checked = []));
    commit(next);
    closeModal('batch-modal');
    const parts = [`已确认 ${updated.length} 条审核通过`];
    if (plan.counts.invalid) parts.push(`${plan.counts.invalid} 条失效项未处理`);
    toast(parts.join('，'));
  }

  function clearChecked() {
    const next = structuredClone(state);
    next.panes.forEach((p) => (p.checked = []));
    commit(next);
  }

  // ---------- 单条编辑 / 移出分区 ----------

  function saveDetail(paneIdx, zoneId, materialId) {
    const status = $(`#detail-status-${paneIdx}`).value;
    const annotation = $(`#detail-annotation-${paneIdx}`).value;
    commit(C.updateRecord(state, zoneId, materialId, { status, annotation }, now()));
    toast('批注与状态已保存');
  }

  function removeFromZone(zoneId, materialId) {
    const zone = state.zones.find((z) => z.id === zoneId);
    const material = state.materials.find((m) => m.id === materialId);
    if (!confirm(`确认把「${material.title}」移出「${zone.name}」？审核记录会保留，批量确认中将作为失效项提示。`)) return;
    const next = C.removeMembership(state, zoneId, materialId);
    // 提供撤销，方便演示“移出后重新加入”
    commit(next);
    toast(`已将 ${material.id} 移出${zone.name}`, {
      label: '撤销',
      run: () => {
        const undo = structuredClone(state);
        undo.memberships[zoneId] = [...(undo.memberships[zoneId] || []), materialId];
        undo.panes.forEach((p) => {
          if (p.zoneId === zoneId && !p.selectedMaterialId) p.selectedMaterialId = materialId;
        });
        commit(undo);
      },
    });
  }

  // ---------- 导入 / 导出 ----------

  function triggerImportFile() {
    $('#import-file').click();
  }

  function handleImportFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let entries;
      try {
        entries = C.parseImportPayload(reader.result);
      } catch (e) {
        toast('导入失败：' + e.message);
        return;
      }
      const preview = C.buildImportPreview(state, entries);
      renderImportModal(preview);
      openModal('import-modal');
    };
    reader.readAsText(file);
  }

  function confirmImport() {
    const preview = window.__lastImportPreview;
    if (!preview) return;
    const { state: next } = C.applyImportResolution(state, preview, now());
    closeModal('import-modal');
    commit(next);
    const s = preview.suspendedCount;
    toast(s ? `已导入 ${preview.appliedCount} 条，${s} 条挂起待确认` : `已导入 ${preview.appliedCount} 条审核进度`);
  }

  function exportProgress() {
    const payload = C.buildExport(state, now());
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `审核进度-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已按实际分区导出审核状态');
  }

  function resetAll() {
    if (!confirm('恢复预置的分区、材料与审核状态？当前本地修改将被清除。')) return;
    S.clear();
    state = C.createInitialState(seed);
    render();
    toast('已恢复预置数据');
  }

  // ---------- 挂起条目 ----------

  function resolveOneSuspended(id) {
    const zoneId = $(`#s-zone-${id}`).value;
    const materialId = $(`#s-mat-${id}`).value;
    const result = C.resolveSuspended(state, id, { zoneId, materialId }, now());
    if (result.error) {
      toast('挂载失败：' + result.error);
      return;
    }
    commit(result.state);
    toast('挂起批注已挂载并写入审核记录');
  }

  function discardOneSuspended(id) {
    commit(C.discardSuspended(state, id));
  }

  function discardAllSuspendedItems() {
    if (!confirm('清空全部挂起批注？此操作不可恢复。')) return;
    commit(C.discardAllSuspended(state));
  }

  // ================= 渲染 =================

  function render() {
    renderHeader();
    state.panes.forEach((pane, idx) => renderPane(idx, pane));
    renderDetail();
    renderBatchBar();
    renderSuspendedPanel();
  }

  function renderHeader() {
    const n = state.suspended.length;
    $('#suspended-count').textContent = n ? String(n) : '';
    $('#suspended-count').classList.toggle('hidden', !n);
    $('#suspended-nav').classList.toggle('badge-dot', !!n);
  }

  function statusChip(status) {
    const meta = C.STATUS_META[status] || C.STATUS_META.unreviewed;
    return `<span class="chip chip-${meta.tone}">${esc(meta.label)}</span>`;
  }

  function statusOptions(current) {
    return C.STATUSES.map((s) => `<option value="${s}" ${s === current ? 'selected' : ''}>${esc(C.STATUS_META[s].label)}</option>`).join('');
  }

  function renderPane(idx, pane) {
    const root = $(`#pane-${idx}`);
    const zone = state.zones.find((z) => z.id === pane.zoneId);
    const rows = C.visibleRows(state, pane);
    const allKeys = rows.map((r) => C.recKey(pane.zoneId, r.materialId));
    const checkedSet = new Set(pane.checked);
    const visibleChecked = allKeys.filter((k) => checkedSet.has(k));
    const headerCheckState = allKeys.length && visibleChecked.length === allKeys.length;

    root.innerHTML = `
      <div class="pane-head">
        <div class="pane-title-row">
          <label class="pane-label">${idx === 0 ? '左栏' : '右栏'}</label>
          <select class="zone-select" data-action="zone" data-pane="${idx}">
            ${state.zones.map((z) => `<option value="${z.id}" ${z.id === pane.zoneId ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}
          </select>
          <button class="lock-btn ${pane.locked ? 'is-locked' : ''}" data-action="lock" data-pane="${idx}"
            title="${pane.locked ? '取消同材料锁定' : '锁定到当前材料，双栏对照'}">
            ${pane.locked ? '🔒 已锁定 ' + esc(pane.lockedMaterialId) : '🔓 锁定同材料'}
          </button>
        </div>
        <p class="zone-desc">${esc(zone.desc)}</p>
        <div class="pane-filters">
          <select class="filter-select" data-action="filter-status" data-pane="${idx}">
            <option value="all" ${pane.filter.status === 'all' ? 'selected' : ''}>全部状态</option>
            ${C.STATUSES.map((s) => `<option value="${s}" ${pane.filter.status === s ? 'selected' : ''}>${esc(C.STATUS_META[s].label)}</option>`).join('')}
          </select>
          <input class="filter-search" type="search" placeholder="搜索编号 / 名称 / 类型"
            data-action="filter-q" data-pane="${idx}" value="${esc(pane.filter.q)}">
        </div>
        ${pane.locked && !rows.some((r) => r.materialId === pane.lockedMaterialId) ? lockNotice(pane) : ''}
      </div>
      <div class="mat-list" data-action-zone="${esc(pane.zoneId)}" data-list-pane="${idx}">
        <label class="mat-row mat-row-head">
          <input type="checkbox" data-action="check-all" data-pane="${idx}" ${headerCheckState ? 'checked' : ''} ${allKeys.length ? '' : 'disabled'}>
          <span class="col-code">编号</span>
          <span class="col-title">材料</span>
          <span class="col-status">状态</span>
        </label>
        ${rows.length ? rows.map((r) => matRow(idx, pane, r, checkedSet)).join('') : `<p class="empty-hint">当前筛选下没有材料</p>`}
      </div>`;

    const listEl = $('.mat-list', root);
    listEl.scrollTop = pane.scrollTop || 0;
  }

  function lockNotice(pane) {
    const inZone = C.isMember(state, pane.zoneId, pane.lockedMaterialId);
    const msg = inZone
      ? `锁定材料 ${esc(pane.lockedMaterialId)} 被当前筛选隐藏，调整筛选即可恢复对照`
      : `锁定材料 ${esc(pane.lockedMaterialId)} 不在「${esc(state.zones.find((z) => z.id === pane.zoneId).name)}」，本栏无法对照`;
    return `<p class="lock-notice">⚠️ ${msg}</p>`;
  }

  function matRow(idx, pane, row, checkedSet) {
    const key = C.recKey(pane.zoneId, row.materialId);
    const active = pane.selectedMaterialId === row.materialId;
    return `
      <div class="mat-row ${active ? 'active' : ''}" data-action="select" data-pane="${idx}" data-material="${esc(row.materialId)}">
        <input type="checkbox" data-action="check" data-key="${esc(key)}" data-pane="${idx}"
          ${checkedSet.has(key) ? 'checked' : ''} onclick="event.stopPropagation()">
        <span class="col-code">${esc(row.material.code)}</span>
        <span class="col-title">
          <span class="mat-name">${esc(row.material.title)}</span>
          <span class="mat-type">${esc(row.material.type)}</span>
        </span>
        <span class="col-status">${statusChip(row.status)}</span>
      </div>`;
  }

  function renderDetail() {
    const el = $('#detail-panel');
    const blocks = state.panes.map((pane, idx) => detailBlock(idx, pane));
    el.innerHTML = blocks.join('');
  }

  function detailBlock(idx, pane) {
    const zone = state.zones.find((z) => z.id === pane.zoneId);
    const materialId = pane.selectedMaterialId;
    if (!materialId) {
      return `
        <section class="detail-card detail-card-${idx}">
          <header><span class="pane-label">${idx === 0 ? '左栏' : '右栏'}</span><h3>${esc(zone.name)}</h3></header>
          <p class="empty-hint">请选择一张材料查看批注</p>
        </section>`;
    }
    if (!C.isMember(state, pane.zoneId, materialId)) {
      return `
        <section class="detail-card detail-card-${idx}">
          <header><span class="pane-label">${idx === 0 ? '左栏' : '右栏'}</span><h3>${esc(zone.name)}</h3></header>
          <p class="empty-hint">材料 ${esc(materialId)} 不在该分区，焦点 id 已保留</p>
        </section>`;
    }
    const visibleIds = C.visibleRows(state, pane).map((r) => r.materialId);
    const hiddenByFilter = !visibleIds.includes(materialId);
    const material = state.materials.find((m) => m.id === materialId);
    const rec = C.getRecord(state, pane.zoneId, materialId);
    const lockedHere = pane.locked && pane.lockedMaterialId === materialId;
    return `
      <section class="detail-card detail-card-${idx}">
        <header>
          <div class="detail-head-row">
            <span class="pane-label">${idx === 0 ? '左栏' : '右栏'}</span>
            ${lockedHere ? '<span class="lock-tag">🔒 锁定对照中</span>' : ''}
          </div>
          ${hiddenByFilter ? '<p class="lock-notice">该材料被本栏当前筛选隐藏，焦点已保留；调整筛选即可在列表中重新定位</p>' : ''}
          <h3>${esc(material.title)}</h3>
          <p class="detail-meta">${esc(material.code)} · ${esc(material.type)} · ${esc(zone.name)}</p>
          <p class="detail-summary">${esc(material.summary)}</p>
        </header>
        <div class="detail-form">
          <label class="field-label">审核状态（仅作用于本分区）
            <select id="detail-status-${idx}" data-detail-pane="${idx}">${statusOptions(rec.status)}</select>
          </label>
          <label class="field-label">批注
            <textarea id="detail-annotation-${idx}" rows="4" placeholder="写下与本分区相关的批注…" data-detail-pane="${idx}">${esc(rec.annotation)}</textarea>
          </label>
          <div class="detail-actions">
            <button class="btn btn-primary" data-action="save-detail" data-pane="${idx}">保存本分区审核</button>
            <button class="btn btn-ghost" data-action="remove" data-pane="${idx}">移出该分区</button>
          </div>
          <p class="detail-updated">${rec.updatedAt ? '最近更新：' + esc(new Date(rec.updatedAt).toLocaleString('zh-CN')) : '尚无审核记录'}</p>
        </div>
      </section>`;
  }

  function renderBatchBar() {
    const bar = $('#batch-bar');
    const keys = checkedKeys();
    if (!keys.length) {
      bar.classList.remove('show');
      return;
    }
    const plan = C.buildBatchPlan(state, keys);
    const zones = [...new Set(keys.map((k) => C.parseRecKey(k).zoneId))]
      .map((zid) => state.zones.find((z) => z.id === zid)?.name)
      .filter(Boolean);
    bar.classList.add('show');
    bar.innerHTML = `
      <div class="batch-info">
        已选 <strong>${plan.counts.total}</strong> 项 ·
        涉及分区 <strong>${zones.map(esc).join('、')}</strong>
        ${plan.counts.invalid ? ` · <span class="batch-warn">失效 ${plan.counts.invalid}</span>` : ''}
      </div>
      <div class="batch-actions">
        <button class="btn btn-ghost" data-action="clear-check">清空选择</button>
        <button class="btn btn-primary" data-action="open-batch">预览批量确认…</button>
      </div>`;
  }

  function renderBatchModal(plan) {
    const body = $('#batch-modal-body');
    const validHtml = plan.validGroups
      .map(
        (g) => `
        <div class="plan-group">
          <h4>${esc(g.zoneName)}<span class="plan-count">${g.items.length} 项</span></h4>
          <ul class="plan-list">
            ${g.items
              .map(
                (it) => `
              <li class="${it.willChange ? '' : 'is-unchanged'}">
                <span class="plan-mat">${esc(it.materialId)} ${esc(it.materialTitle)}</span>
                <span class="plan-arrow">${statusChip(it.currentStatus)} → ${statusChip('approved')}</span>
                ${it.willChange ? '' : '<em class="plan-note">已是通过，状态不变</em>'}
              </li>`
              )
              .join('')}
          </ul>
        </div>`
      )
      .join('');

    const invalidHtml = plan.invalid.length
      ? `
      <div class="plan-invalid">
        <h4>⚠️ 失效项（不会被更新，需单独处理）<span class="plan-count">${plan.invalid.length} 项</span></h4>
        <ul class="plan-list">
          ${plan.invalid
            .map(
              (it) => `
            <li>
              <span class="plan-mat">${esc(it.materialId || '?')} ${esc(it.materialTitle || '')}</span>
              <span class="plan-arrow"><span class="chip chip-bad">${esc(it.zoneName)} · ${esc(it.reasonText)}</span></span>
            </li>`
            )
            .join('')}
        </ul>
      </div>`
      : '';

    body.innerHTML = `
      <p class="plan-summary">
        将更新 <strong>${plan.counts.changing}</strong> 条记录（另有 ${plan.counts.unchanged} 条已是通过），
        覆盖 <strong>${plan.validGroups.length}</strong> 个分区；失效项 ${plan.counts.invalid} 条保持不动。
      </p>
      ${validHtml || '<p class="empty-hint">没有可更新的合法项</p>'}
      ${invalidHtml}`;
    $('#batch-confirm-btn').disabled = plan.counts.valid === 0;
  }

  function renderImportModal(preview) {
    window.__lastImportPreview = preview;
    const applied = preview.results.filter((r) => r.outcome === 'applied');
    const suspended = preview.results.filter((r) => r.outcome === 'suspended');
    $('#import-modal-body').innerHTML = `
      <div class="import-cols">
        <div>
          <h4>可导入 ${applied.length} 条 <span class="plan-count">同材料 × 同分区精确匹配</span></h4>
          <ul class="plan-list import-list">
            ${applied
              .map(
                (r) => `
              <li>
                <span class="plan-mat">${esc(r.zoneName)} / ${esc(r.materialId)} ${esc(r.materialTitle)}</span>
                <span class="plan-arrow">${statusChip(r.status)}</span>
              </li>`
              )
              .join('') || '<li class="empty-hint">无</li>'}
          </ul>
        </div>
        <div>
          <h4 class="${suspended.length ? 'import-warn' : ''}">挂起 ${suspended.length} 条 <span class="plan-count">无法定位，先保存再人工确认</span></h4>
          <ul class="plan-list import-list">
            ${suspended
              .map(
                (r) => `
              <li>
                <span class="plan-mat">${esc(r.entry.zoneRef || '（缺分区）')} / ${esc(r.entry.materialRef || '（缺材料）')}</span>
                <span class="plan-arrow"><span class="chip chip-warn">${esc(r.reasonText)}</span></span>
              </li>`
              )
              .join('') || '<li class="empty-hint">无</li>'}
          </ul>
        </div>
      </div>`;
  }

  function renderSuspendedPanel() {
    const el = $('#suspended-list');
    const items = state.suspended;
    $('#suspended-panel-count').textContent = String(items.length);
    if (!items.length) {
      el.innerHTML = '<p class="empty-hint">没有挂起批注。导入旧进度时无法定位的条目会出现在这里。</p>';
      return;
    }
    el.innerHTML = items
      .map((it) => {
        const zoneOptions = state.zones
          .map((z) => `<option value="${z.id}" ${z.id === it.zoneId ? 'selected' : ''}>${esc(z.name)}</option>`)
          .join('');
        const memberIds = new Set(state.memberships[it.zoneId] || []);
        const matOptions = state.materials
          .filter((m) => !it.zoneId || memberIds.has(m.id))
          .map((m) => `<option value="${m.id}" ${m.id === it.materialId ? 'selected' : ''}>${esc(m.id)} ${esc(m.title)}</option>`)
          .join('');
        return `
        <div class="suspended-item" data-sid="${esc(it.id)}">
          <div class="suspended-origin">
            <span class="chip chip-warn">${esc(it.reasonText)}</span>
            <code>${esc(it.zoneRef || '（缺分区）')} / ${esc(it.materialRef || '（缺材料）')}</code>
            <span class="suspended-status">原状态：${esc(it.status || '（空）')}</span>
          </div>
          <p class="suspended-annotation">“${esc(it.annotation || '（无批注）')}”</p>
          <div class="suspended-fix">
            <label>挂载到分区
              <select id="s-zone-${esc(it.id)}" data-action="suspended-zone" data-sid="${esc(it.id)}">${zoneOptions}</select>
            </label>
            <label>材料
              <select id="s-mat-${esc(it.id)}">${matOptions || '<option value="">（该分区暂无材料）</option>'}</select>
            </label>
            <button class="btn btn-primary btn-sm" data-action="suspended-apply" data-sid="${esc(it.id)}">挂载并写入</button>
            <button class="btn btn-ghost btn-sm" data-action="suspended-discard" data-sid="${esc(it.id)}">丢弃</button>
          </div>
        </div>`;
      })
      .join('');
  }

  // ---------- 模态框 ----------
  function openModal(id) {
    $('#' + id).classList.add('open');
  }
  function closeModal(id) {
    $('#' + id).classList.remove('open');
  }

  // ---------- 事件绑定 ----------

  function bindStaticEvents() {
    document.addEventListener('change', (e) => {
      const t = e.target;
      const action = t.dataset.action;
      if (!action) return;
      const paneIdx = t.dataset.pane != null ? Number(t.dataset.pane) : null;

      if (action === 'zone') changeZone(paneIdx, t.value);
      else if (action === 'filter-status') changeFilter(paneIdx, { status: t.value });
      else if (action === 'filter-q') changeFilter(paneIdx, { q: t.value });
      else if (action === 'check-all') toggleCheckVisible(paneIdx, t.checked);
      else if (action === 'check') toggleCheck(paneIdx, t.dataset.key, t.checked);
      else if (action === 'suspended-zone') {
        // 切换挂起条目的目标分区时，局部刷新材料下拉
        const sid = t.dataset.sid;
        refreshSuspendedMaterialOptions(sid, t.value);
      }
    });

    // 搜索输入用 input 事件即时筛选（下拉筛选走 change 事件）
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.action === 'filter-q') changeFilter(Number(t.dataset.pane), { q: t.value });
    });

    document.addEventListener('click', (e) => {
      const row = e.target.closest('[data-action="select"]');
      if (row) {
        selectMaterial(Number(row.dataset.pane), row.dataset.material);
        return;
      }
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      const paneIdx = btn.dataset.pane != null ? Number(btn.dataset.pane) : null;
      switch (action) {
        case 'lock':
          toggleLock(paneIdx);
          break;
        case 'save-detail': {
          const pane = state.panes[paneIdx];
          saveDetail(paneIdx, pane.zoneId, pane.selectedMaterialId);
          break;
        }
        case 'remove': {
          const pane = state.panes[paneIdx];
          removeFromZone(pane.zoneId, pane.selectedMaterialId);
          break;
        }
        case 'clear-check':
          clearChecked();
          break;
        case 'open-batch':
          openBatchModal();
          break;
        case 'import':
          triggerImportFile();
          break;
        case 'export':
          exportProgress();
          break;
        case 'reset':
          resetAll();
          break;
        case 'open-suspended':
          openModal('suspended-modal');
          break;
        case 'suspended-apply':
          resolveOneSuspended(btn.dataset.sid);
          break;
        case 'suspended-discard':
          discardOneSuspended(btn.dataset.sid);
          break;
        case 'suspended-discard-all':
          discardAllSuspendedItems();
          break;
      }
    });

    // 记录列表滚动位置，渲染后恢复（保留焦点位置的一部分）
    document.addEventListener(
      'scroll',
      (e) => {
        const list = e.target.closest?.('.mat-list');
        if (!list || !state) return;
        const idx = Number(list.dataset.listPane);
        if (!Number.isNaN(idx)) state.panes[idx].scrollTop = list.scrollTop;
      },
      true
    );

    $('#import-file').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) handleImportFile(file);
      e.target.value = '';
    });
  }

  function refreshSuspendedMaterialOptions(sid, zoneId) {
    const item = state.suspended.find((s) => s.id === sid);
    if (!item) return;
    const select = $(`#s-mat-${sid}`);
    const ids = state.memberships[zoneId] || [];
    select.innerHTML =
      ids
        .map((mid) => {
          const m = state.materials.find((x) => x.id === mid);
          return `<option value="${mid}" ${mid === item.materialId ? 'selected' : ''}>${esc(m.id)} ${esc(m.title)}</option>`;
        })
        .join('') || '<option value="">（该分区暂无材料）</option>';
  }

  function bindModalEvents() {
    $('#batch-confirm-btn').addEventListener('click', confirmBatch);
    $('#import-confirm-btn').addEventListener('click', confirmImport);
    $$('.modal').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target.dataset.close != null) modal.classList.remove('open');
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') $$('.modal.open').forEach((m) => m.classList.remove('open'));
    });
  }

  function updateRowCheckbox(key, checked) {
    const el = $(`input[data-action="check"][data-key="${CSS.escape(key)}"]`);
    if (el) el.checked = checked;
  }

  function updateHeaderCheckbox(paneIdx) {
    const pane = state.panes[paneIdx];
    const rows = C.visibleRows(state, pane);
    const allKeys = rows.map((r) => C.recKey(pane.zoneId, r.materialId));
    const set = new Set(pane.checked);
    const head = $(`#pane-${paneIdx} input[data-action="check-all"]`);
    if (head && allKeys.length) head.checked = allKeys.every((k) => set.has(k));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
