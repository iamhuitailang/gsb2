/*
 * app.js — 界面装配与交互
 * 数据流向: state(store) -> 全量重渲染; 所有编辑走 store, 由 store 负责撤销栈与持久化。
 */
(function () {
  'use strict';

  const { ThemeTokens: T, ThemeEngine: E, ThemeState: S } = window;
  const store = S.createStore();

  // 弹层取消不会触碰撤销栈; 只有真正落库的编辑才 pushHistory(见 state.js)
  let activeLayerId = null;          // 角色编辑默认写入的层
  let lastAffected = null;           // { roleIds:[], compIds:[], at:number }
  let sampleBaseline = null;         // 样例页本地对照(修改警告文字前的快照)
  let sampleTweaked = false;

  const $ = (sel) => document.querySelector(sel);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const cssVarName = (role) => '--token-' + role.replace(/\./g, '-');
  const entryText = (entry) =>
    !entry ? '—' : entry.type === 'ref' ? '引用 ' + entry.value : entry.value;

  function toast(msg, ms) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, ms || 2600);
  }

  // ---------- 预览组件模板(两套主题共用同一份 DOM 结构) ----------

  function componentTemplate() {
    return `
      <div class="demo-comp" data-comp="page-header">
        <div class="demo-header">
          <h3>季度业务评审</h3>
          <p>2026 Q4 · 演示稿统一页头</p>
        </div>
      </div>
      <div class="demo-comp" data-comp="alert-info">
        <div class="demo-alert alert-info">
          <div class="a-title">提示 · 信息</div>
          <p class="a-body">本轮主题切换后, 请核对信息类提示与正文之间的层级是否清晰。</p>
        </div>
      </div>
      <div class="demo-comp" data-comp="alert-warning">
        <div class="demo-alert alert-warning">
          <div class="a-title">提示 · 警告</div>
          <p class="a-body">警告文字与普通正文当前使用同一颜色值, 但它们属于不同语义角色。</p>
        </div>
      </div>
      <div class="demo-comp" data-comp="alert-danger">
        <div class="demo-alert alert-danger">
          <div class="a-title">提示 · 危险</div>
          <p class="a-body">删除操作不可恢复, 请确认对比度在暗色与高对比主题下依然达标。</p>
        </div>
      </div>
      <div class="demo-comp" data-comp="form-card">
        <form class="demo-form" onsubmit="return false">
          <div>
            <label class="f-label" for="f-title">演示标题</label>
            <input id="f-title" class="f-input" type="text" placeholder="请输入演示标题">
            <p class="f-helper">标题会同步显示在页头与导出文件中。</p>
          </div>
          <div>
            <label class="f-label" for="f-email">联系人邮箱</label>
            <input id="f-email" class="f-input" type="text" value="owner@example.com">
            <p class="f-error">错误示例: 邮箱后缀不在组织域名内。</p>
          </div>
          <div class="f-row">
            <button type="button" class="btn-demo-primary">保存主题</button>
            <button type="button" class="btn-demo-secondary">次要操作</button>
            <span class="demo-link">使用默认值重置</span>
          </div>
        </form>
      </div>`;
  }

  function setPreviewVars(pane, resolved) {
    const rules = T.ROLE_NAMES.map((role) => {
      const r = resolved[role];
      // 解析失败的角色不写变量, 让样式回退并在角色列表/问题面板里暴露错误
      return r && r.color ? cssVarName(role) + ':' + r.color : '';
    }).filter(Boolean);
    pane.style.cssText = rules.join(';') + ';';
  }

  function markPreview(pane, resolved, baselineResolved) {
    T.COMPONENTS.forEach((comp) => {
      const el = pane.querySelector('[data-comp="' + comp.id + '"]');
      if (!el) return;
      el.classList.remove('comp-affected', 'comp-diff');
      // 受影响(仅工作区)
      if (lastAffected && lastAffected.compIds.includes(comp.id)) el.classList.add('comp-affected');
      // 与对照组存在最终颜色差异
      if (baselineResolved) {
        const changed = comp.roles.some((role) => {
          const a = baselineResolved[role] && baselineResolved[role].color;
          const b = resolved[role] && resolved[role].color;
          return a !== b;
        });
        if (changed) el.classList.add('comp-diff');
      }
    });
  }

  function renderPreview(paneEl, baseTheme, layers, baselineResolved) {
    const report = E.validate(baseTheme, layers);
    paneEl.innerHTML = '<div class="preview-inner" style="background:var(--token-surface-base);color:var(--token-text-main)">'
      + componentTemplate() + '</div>';
    setPreviewVars(paneEl, report.resolved);
    markPreview(paneEl, report.resolved, baselineResolved);
    return report;
  }

  // ---------- 主渲染 ----------

  function render() {
    const state = store.getState();
    renderLayerList(state);
    renderRoleList(state);
    renderPreviews(state);
    renderIssues(state);
    renderDiff(state);
    renderChrome(state);
  }

  function renderChrome(state) {
    $('#base-theme-select').value = state.baseTheme;
    $('#btn-undo').disabled = !store.canUndo();
    $('#btn-redo').disabled = !store.canRedo();
    $('#draft-count').textContent = state.drafts.length;
    const report = E.validate(state.baseTheme, state.layers);
    const exportBtn = $('#btn-export');
    exportBtn.disabled = report.errors.length > 0;
    exportBtn.title = report.errors.length
      ? '存在 ' + report.errors.length + ' 个阻断性问题(循环/缺失/格式), 修复后才能导出有效主题'
      : '导出当前覆盖层及三套主题解析快照';
  }

  function renderLayerList(state) {
    const el = $('#layer-list');
    if (!state.layers.length) {
      el.innerHTML = '<div class="layer-empty">还没有覆盖层。<br>新建一层后才能对语义角色加覆盖值。</div>';
      activeLayerId = null;
      return;
    }
    if (!state.layers.some((l) => l.id === activeLayerId)) activeLayerId = state.layers[state.layers.length - 1].id;
    el.innerHTML = state.layers.map((layer, i) => {
      const count = Object.keys(layer.entries).length;
      const active = layer.id === activeLayerId;
      return `
      <div class="layer-card ${active ? 'active' : ''}" data-layer="${layer.id}">
        <div class="layer-title">
          <span class="layer-order">第 ${i + 1} 层(越靠上优先级越高)</span>
          <span class="spacer"></span>
        </div>
        <input class="layer-name" data-rename="${layer.id}" value="${esc(layer.name)}" aria-label="覆盖层名称">
        <div class="layer-meta">${count} 个角色覆盖 ${active ? '· 当前编辑层' : ''}</div>
        <div class="layer-ops">
          <button class="btn btn-small" data-act="activate" data-id="${layer.id}">${active ? '✓ 编辑中' : '设为编辑层'}</button>
          <button class="btn btn-small" data-act="batch" data-id="${layer.id}">批量替换</button>
          <button class="btn btn-small" data-act="up" data-id="${layer.id}" ${i === 0 ? 'disabled' : ''}>上移</button>
          <button class="btn btn-small" data-act="down" data-id="${layer.id}" ${i === state.layers.length - 1 ? 'disabled' : ''}>下移</button>
          <button class="btn btn-small btn-danger" data-act="remove" data-id="${layer.id}">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderRoleList(state) {
    const el = $('#role-list');
    const report = E.validate(state.baseTheme, state.layers);
    const groups = {};
    T.ROLES.forEach((r) => { (groups[r.group] = groups[r.group] || []).push(r); });
    el.innerHTML = Object.entries(groups).map(([group, roles]) => `
      <div class="panel-subhead" style="padding:6px 9px 2px">${group}</div>
      ${roles.map((r) => {
        const res = report.resolved[r.name];
        let tagHtml;
        if (res.error) tagHtml = '<span class="kind-tag kind-error">错误</span>';
        else {
          const overridden = state.layers.some((l) => l.entries[r.name] !== undefined);
          const kind = res.type === 'ref' ? 'kind-ref' : (overridden ? 'kind-literal' : 'kind-base');
          const label = res.type === 'ref' ? '引用' : (overridden ? '覆盖' : '基础');
          tagHtml = `<span class="kind-tag ${kind}">${label}</span>`;
        }
        const swatch = res.color
          ? `<span class="swatch" style="background:${res.color}" title="${esc(res.color)}"></span>`
          : '<span class="swatch" style="background:repeating-linear-gradient(45deg,#f2f4f7,#f2f4f7 4px,#fff 4px,#fff 8px)"></span>';
        return `
        <div class="role-row" data-role="${r.name}" title="${res.source ? esc(res.source.layerName) : '无来源'}">
          <div>
            <div class="r-label">${esc(r.label)} ${tagHtml}</div>
            <div class="r-name">${r.name} · ${res.color ? esc(res.color) : '未解析'} · ${res.source ? esc(res.source.layerName) : ''}</div>
          </div>
          ${swatch}
        </div>`;
      }).join('')}
    `).join('');
  }

  function renderPreviews(state) {
    // 对照组: 锁定后始终用快照; 未锁定时与工作区同内容(提示先锁定)
    const basePane = $('#preview-baseline');
    const workPane = $('#preview-working');
    let baseResolved = null;

    if (state.baseline) {
      const baseReport = renderPreview(basePane, state.baseline.baseTheme, state.baseline.layers, null);
      baseResolved = baseReport.resolved;
      $('#baseline-meta').innerHTML =
        esc(state.baseline.label) + ' · ' + T.BUILTIN_THEMES[state.baseline.baseTheme].label +
        ' · 锁定于 ' + new Date(state.baseline.lockedAt).toLocaleTimeString() +
        ' <button class="btn btn-small" id="btn-reset-baseline">回到此版本</button>' +
        ' <button class="btn btn-small" id="btn-clear-baseline">解除锁定</button>';
    } else {
      basePane.innerHTML = '<div class="preview-inner empty-hint">尚未锁定对照版本。<br>编辑前点击下方「锁定当前为对照版本」，对照组就会停在那一刻，后续修改不会影响它。</div>';
      basePane.style.cssText = '';
      $('#baseline-meta').innerHTML = '<button class="btn btn-small" id="btn-lock-baseline">锁定当前为对照版本</button>';
    }
    const workReport = renderPreview(workPane, state.baseTheme, state.layers, baseResolved);
    $('#working-meta').innerHTML =
      T.BUILTIN_THEMES[state.baseTheme].label + ' · ' + state.layers.length + ' 个覆盖层 · '
      + (workReport.errors.length ? ('<b style="color:var(--app-danger)">' + workReport.errors.length + ' 错误</b> · ') : '')
      + (workReport.warnings.length ? ('<b style="color:#b54708">' + workReport.warnings.length + ' 对比度提醒</b> · ') : '校验通过 · ')
      + (state.baseline
        ? '<button class="btn btn-small" id="btn-relock-baseline">重新锁定对照</button>'
        : '<button class="btn btn-small" id="btn-lock-baseline-2">锁定当前为对照版本</button>');
  }

  function renderIssues(state) {
    const report = E.validate(state.baseTheme, state.layers);
    const sum = $('#issue-summary');
    sum.innerHTML = `
      <span class="summary-chip chip-err">阻断错误 ${report.errors.length}</span>
      <span class="summary-chip chip-warn">对比度提醒 ${report.warnings.length}</span>
      ${(!report.errors.length && !report.warnings.length) ? '<span class="summary-chip chip-ok">全部通过</span>' : ''}`;

    const list = $('#issue-list');
    const items = [];
    report.errors.forEach((err) => {
      items.push(`
      <div class="issue-item error" data-jump-role="${esc(err.role)}">
        <div class="i-title">${err.kind === 'cycle' ? '🔁 引用循环' : err.kind === 'malformed' ? '✎ 取值格式错误' : '⚠ 无法解析'} · ${esc(T.ROLE_LABELS[err.role] || err.role)}</div>
        <div class="i-chain">${esc(err.chain ? err.chain.join(' → ') : err.detail)}</div>
        <div class="i-loc">受影响组件: ${err.components.map((c) => esc(c.name)).join('、') || '无'}</div>
      </div>`);
    });
    report.warnings.forEach((w) => {
      items.push(`
      <div class="issue-item warning" data-jump-role="${esc(w.role)}" data-jump-comp="${esc(w.component)}">
        <div class="i-title">◐ 对比度不足 · ${esc(T.ROLE_LABELS[w.role])}</div>
        <div>${esc(w.detail)}</div>
        <div class="i-loc">位置: ${esc(T.COMPONENTS.find((c) => c.id === w.component).name)} / ${esc(w.slot)}
          · 前景 ${esc(w.fg)} / 背景 ${esc(w.bg)} (${w.large ? '大字 3:1' : '正文 4.5:1'})</div>
      </div>`);
    });
    list.innerHTML = items.join('') || '<div class="empty-hint">没有问题。对比度按 WCAG AA 校验: 正文 4.5:1, 大字 3:1。</div>';
  }

  function renderDiff(state) {
    const el = $('#diff-list');
    if (!state.baseline) { el.innerHTML = '<div class="empty-hint">锁定对照版本后, 这里列出角色最终颜色的逐行差异。</div>'; return; }
    const before = E.resolveAll(state.baseline.baseTheme, state.baseline.layers);
    const after = E.resolveAll(state.baseTheme, state.layers);
    const diffs = E.diffResolved(before, after);
    if (!diffs.length) { el.innerHTML = '<div class="empty-hint">与对照组完全一致。</div>'; return; }
    el.innerHTML = diffs.map((d) => `
      <div class="diff-item">
        <div>${esc(T.ROLE_LABELS[d.role])}<br><span class="r-name">${d.role}</span></div>
        <div class="diff-color">
          <span class="swatch" style="background:${d.before || 'transparent'}"></span>${esc(d.before || '空')}
          <span class="diff-arrow">→</span>
          <span class="swatch" style="background:${d.after || 'transparent'}"></span>${esc(d.after || '空')}
        </div>
      </div>`).join('');
  }

  // ---------- 角色编辑弹层 ----------

  let roleEditCtx = null;

  function openRoleModal(role) {
    const state = store.getState();
    if (!state.layers.length) store.addLayer('覆盖层 1');
    const st = store.getState();
    const layerId = activeLayerId && st.layers.some((l) => l.id === activeLayerId)
      ? activeLayerId : st.layers[st.layers.length - 1].id;
    activeLayerId = layerId;
    const layer = st.layers.find((l) => l.id === layerId);
    const existing = layer.entries[role] ? E.normalizeEntry(layer.entries[role]) : null;
    roleEditCtx = { role, layerId, draft: existing ? JSON.parse(JSON.stringify(existing)) : { type: 'literal', value: '#000000' } };

    const resolved = E.resolveAll(st.baseTheme, st.layers)[role];
    const affected = E.affectedComponents(role, st.baseTheme, st.layers);

    $('#role-modal-title').textContent = '编辑角色 · ' + T.ROLE_LABELS[role] + '（' + role + '）';
    $('#role-modal-body').innerHTML = `
      <div class="form-block">
        <label>写入覆盖层</label>
        <select id="role-layer-select">
          ${st.layers.map((l) => `<option value="${l.id}" ${l.id === layerId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
        </select>
      </div>
      <div class="form-block">
        <label>取值方式</label>
        <div class="radio-line">
          <label><input type="radio" name="entry-kind" value="literal" ${roleEditCtx.draft.type === 'literal' ? 'checked' : ''}> 直接指定颜色</label>
          <label><input type="radio" name="entry-kind" value="ref" ${roleEditCtx.draft.type === 'ref' ? 'checked' : ''}> 引用其他角色</label>
        </div>
      </div>
      <div class="form-block" id="literal-block">
        <label>颜色值 (#rrggbb)</label>
        <div class="hex-line">
          <input type="color" id="role-color" value="${roleEditCtx.draft.type === 'literal' ? roleEditCtx.draft.value : '#000000'}">
          <input type="text" id="role-hex" value="${roleEditCtx.draft.type === 'literal' ? roleEditCtx.draft.value : ''}" placeholder="#1f2937">
        </div>
      </div>
      <div class="form-block" id="ref-block" hidden>
        <label>引用角色</label>
        <select id="role-ref-select">
          ${T.ROLE_NAMES.filter((n) => n !== role).map((n) =>
            `<option value="${n}" ${roleEditCtx.draft.type === 'ref' && roleEditCtx.draft.value === n ? 'selected' : ''}>${esc(T.ROLE_LABELS[n])} (${n})</option>`).join('')}
        </select>
      </div>
      <div class="form-block ref-chain" id="role-chain"></div>
      <div class="form-block affected-box">
        <b>保存后受影响范围</b>
        <div style="margin-top:4px">传递依赖角色:
          ${affected.roles.map((r) => `<span class="role-pill">${esc(T.ROLE_LABELS[r])}</span>`).join('')}
        </div>
        <ul>${affected.components.map((c) => `<li>${esc(c.name)} <span style="color:#b54708">（经由 ${[...new Set(c.via)].map((r) => esc(T.ROLE_LABELS[r])).join('、')}）</span></li>`).join('')}</ul>
      </div>`;
    $('#role-delete').style.visibility = existing ? 'visible' : 'hidden';
    bindRoleModalInputs(st);
    updateRoleChainPreview(st);
    openModal('#modal-role');
  }

  function bindRoleModalInputs(st) {
    document.querySelectorAll('input[name="entry-kind"]').forEach((radio) => {
      radio.onchange = () => {
        roleEditCtx.draft.type = radio.value;
        $('#literal-block').hidden = radio.value !== 'literal';
        $('#ref-block').hidden = radio.value !== 'ref';
        updateRoleChainPreview(store.getState());
      };
    });
    $('#role-color').oninput = (ev) => { $('#role-hex').value = ev.target.value; roleEditCtx.draft.value = ev.target.value; updateRoleChainPreview(store.getState()); };
    $('#role-hex').oninput = (ev) => {
      roleEditCtx.draft.value = ev.target.value.trim();
      if (E.isHex(ev.target.value.trim())) $('#role-color').value = ev.target.value.trim();
      updateRoleChainPreview(store.getState());
    };
    $('#role-ref-select').onchange = (ev) => { roleEditCtx.draft.value = ev.target.value; updateRoleChainPreview(store.getState()); };
    $('#role-layer-select').onchange = (ev) => {
      roleEditCtx.layerId = ev.target.value;
      activeLayerId = ev.target.value;
    };
  }

  // 弹层内实时解析: 显示引用链 / 循环 / 对比度
  function updateRoleChainPreview(st) {
    const { role, layerId, draft } = roleEditCtx;
    const trialLayers = JSON.parse(JSON.stringify(st.layers));
    const layer = trialLayers.find((l) => l.id === layerId);
    layer.entries[role] = { type: draft.type, value: draft.value };
    const res = E.resolveRole(role, E.buildStack(st.baseTheme, trialLayers));
    const box = $('#role-chain');
    let html = '<b>解析预览</b><br>';
    if (res.error) {
      html += '<span style="color:var(--app-danger)">' + esc(res.error.detail) + '</span>';
      if (res.error.chain) html += '<br><span class="chain">' + esc(res.error.chain.join(' → ')) + '</span>';
    } else {
      html += '<span class="chain">' + esc(res.refChain.join(' → ')) + '</span><br>'
        + '最终颜色: <b>' + esc(res.color) + '</b> · 来源层: ' + esc(res.source.layerName)
        + ' · 类型: ' + (res.type === 'ref' ? '角色引用' : '直接指定');
      // 该角色参与的对比度检查即时反馈
      const checks = T.CONTRAST_CHECKS.filter((c) => c.role === role);
      const full = E.validate(st.baseTheme, trialLayers);
      const warns = full.warnings.filter((w) => w.role === role);
      if (checks.length) {
        html += '<br>对比度: ' + checks.map((c) => {
          const w = warns.find((x) => x.slot === c.slot && x.component === c.component);
          const fg = full.resolved[c.role], bg = full.resolved[c.bg];
          if (!fg.color || !bg.color) return esc(c.slot) + ': 未解析';
          const ratio = Math.round(E.contrastRatio(fg.color, bg.color) * 100) / 100;
          return esc(c.slot) + ' ' + ratio + ':1 ' + (w ? '⚠ 低于 ' + c.minimum + ':1' : '✓');
        }).join('；');
      }
    }
    box.innerHTML = html;
  }

  function saveRoleEdit() {
    const st = store.getState();
    const { role, layerId, draft } = roleEditCtx;
    if (draft.type === 'literal' && !E.isHex(draft.value)) { toast('颜色必须是 #rrggbb 六位十六进制'); return; }
    if (draft.type === 'ref' && (!T.ROLE_NAMES.includes(draft.value) || draft.value === role)) { toast('请选择有效的引用角色'); return; }
    store.setRoleEntry(layerId, role, { type: draft.type, value: draft.value });
    const affected = E.affectedComponents(role, st.baseTheme, st.layers);
    lastAffected = { roleIds: affected.roles, compIds: affected.components.map((c) => c.id), at: Date.now() };
    closeModal('#modal-role');
    render();
    setTimeout(() => { lastAffected = null; render(); }, 2600);
    toast('已更新「' + T.ROLE_LABELS[role] + '」，橙色描边标出受影响组件');
  }

  // ---------- 批量替换弹层 ----------

  let batchCtx = null;

  function openBatchModal(layerId) {
    const layer = store.getState().layers.find((l) => l.id === layerId);
    if (!layer) return;
    batchCtx = { layerId, parsed: null };
    $('#batch-modal-title').textContent = '批量替换覆盖层 · ' + layer.name;
    $('#batch-input').value = JSON.stringify(layer.entries, null, 2);
    $('#batch-parse-msg').textContent = '';
    $('#batch-preview').innerHTML = '';
    $('#batch-apply').disabled = true;
    openModal('#modal-batch');
  }

  function parseBatch() {
    const state = store.getState();
    const layer = state.layers.find((l) => l.id === batchCtx.layerId);
    let record;
    try { record = JSON.parse($('#batch-input').value || '{}'); }
    catch (err) {
      $('#batch-parse-msg').className = 'batch-msg err';
      $('#batch-parse-msg').textContent = 'JSON 解析失败: ' + err.message;
      $('#batch-preview').innerHTML = '';
      $('#batch-apply').disabled = true;
      return;
    }
    const parsed = E.parseEntries(record);
    const diff = E.diffEntries(layer.entries, parsed.entries);
    batchCtx.parsed = parsed.ok ? parsed.entries : null;
    const msg = $('#batch-parse-msg');
    msg.className = 'batch-msg ' + (parsed.ok ? 'ok' : 'err');
    msg.textContent = (parsed.ok ? '解析通过。' : '部分条目被忽略: ') + parsed.errors.join('；') + (parsed.ok ? '确认后整层替换, 可在本次会话内撤销。' : '');
    renderBatchPreview(diff);
    $('#batch-apply').disabled = !parsed.ok || !(diff.added.length || diff.removed.length || diff.changed.length);
  }

  function renderBatchPreview(diff) {
    const row = (d, mode) => {
      const label = T.ROLE_LABELS[d.role] || d.role;
      const cell = (e) => e ? (e.type === 'ref' ? '引用 → ' + esc(e.value) : esc(e.value)) : '（无）';
      return `<tr>
        <td>${esc(label)}<br><span class="r-name">${d.role}</span></td>
        <td>${cell(d.before)}</td>
        <td>${cell(d.after)}</td>
        <td class="chg-${mode}">${mode === 'added' ? '新增' : mode === 'removed' ? '删除' : '修改'}</td>
      </tr>`;
    };
    const rows = [
      ...diff.added.map((d) => row(d, 'added')),
      ...diff.removed.map((d) => row(d, 'removed')),
      ...diff.changed.map((d) => row(d, 'changed'))
    ].join('');
    $('#batch-preview').innerHTML = rows ? `<table><thead><tr><th>角色</th><th>替换前</th><th>替换后</th><th>差异</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<div class="empty-hint">与当前层内容一致, 没有差异。</div>';
  }

  // ---------- 草稿 ----------

  function openDrafts() {
    const state = store.getState();
    const el = $('#drafts-list');
    if (!state.drafts.length) { el.innerHTML = '<div class="empty-hint">还没有草稿。存在循环或对比度问题时也可以先存草稿, 问题会随草稿一起记录。</div>'; openModal('#modal-drafts'); return; }
    el.innerHTML = state.drafts.map((d) => `
      <div class="draft-card">
        <div class="draft-head">
          <strong>${esc(d.name)}</strong>
          <span class="draft-time">${new Date(d.savedAt).toLocaleString()} · ${T.BUILTIN_THEMES[d.baseTheme].label}</span>
        </div>
        <div class="draft-issues">
          ${d.errors.length ? `<span class="badge badge-err">错误 ${d.errors.length}</span>` : ''}
          ${d.warnings.length ? `<span class="badge badge-warn">对比度 ${d.warnings.length}</span>` : ''}
          ${!d.errors.length && !d.warnings.length ? '<span class="badge badge-ok">无问题</span>' : ''}
        </div>
        <div class="draft-detail">
          ${d.errors.slice(0, 3).map((e) => '• ' + esc(e.detail)).join('<br>')}
          ${d.warnings.slice(0, 3).map((w) => '• ' + esc(w.detail)).join('<br>')}
        </div>
        <div class="draft-ops">
          <button class="btn btn-small btn-primary" data-draft-load="${d.id}">载入到工作区</button>
          <button class="btn btn-small btn-danger" data-draft-del="${d.id}">删除草稿</button>
        </div>
      </div>`).join('');
    openModal('#modal-drafts');
  }

  // ---------- 导入 / 导出 ----------

  function doExportPayload() {
    const state = store.getState();
    return E.exportTheme(state.layers, { baseTheme: state.baseTheme });
  }

  function downloadExport() {
    const report = E.validate(store.getState().baseTheme, store.getState().layers);
    if (report.errors.length) { toast('存在阻断性错误, 不能导出有效主题'); return; }
    const payload = doExportPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'theme-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出有效主题文件');
  }

  function handleImportFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let payload;
      try { payload = JSON.parse(reader.result); }
      catch (err) { toast('文件不是合法 JSON'); return; }
      const result = E.importTheme(payload);
      if (!result.layers.length) { toast('导入失败: ' + result.errors.join('；')); return; }
      store.importLayers(result.layers);
      render();
      toast('已导入 ' + result.layers.length + ' 个覆盖层' + (result.errors.length ? '，但有条目被忽略: ' + result.errors.join('；') : ''), 4000);
    };
    reader.readAsText(file);
  }

  // ---------- Tab 2: 同色不同角色 ----------

  function renderSampleTab() {
    const state = store.getState();
    $('#sample-note').textContent = T.SAME_COLOR_SAMPLE.note;
    const hasSample = state.layers.some((l) => l.id === state.sampleLayerId);
    $('#btn-load-sample').disabled = hasSample;
    $('#btn-tweak-warning').disabled = !hasSample || sampleTweaked;
    $('#btn-clear-sample').disabled = !hasSample;

    const beforePane = $('#sample-before');
    const afterPane = $('#sample-after');
    if (!hasSample) {
      beforePane.innerHTML = '<div class="preview-inner empty-hint">点击「载入样例覆盖层」开始。</div>';
      afterPane.innerHTML = '<div class="preview-inner empty-hint">修改后的效果会显示在这里。</div>';
      beforePane.style.cssText = afterPane.style.cssText = '';
      $('#sample-status').innerHTML = '';
      return;
    }
    // 修改前: 用本地对照快照; 修改后: 当前工作区
    const beforeLayers = sampleBaseline ? sampleBaseline.layers : state.layers;
    const beforeTheme = sampleBaseline ? sampleBaseline.baseTheme : state.baseTheme;
    renderPreview(beforePane, beforeTheme, beforeLayers, null);
    renderPreview(afterPane, state.baseTheme, state.layers, null);

    const res = E.resolveAll(state.baseTheme, state.layers);
    const warn = res['alert.warning.text'];
    const main = res['text.main'];
    const pass = sampleTweaked && warn.color === T.SAME_COLOR_SAMPLE.tweak.entry.value && main.color === T.SAME_COLOR_SAMPLE.entries['text.main'].value;
    $('#sample-status').innerHTML = `
      <div>当前最终值 — 警告提示文字: <b>${esc(warn.color)}</b>（来源 ${esc(warn.source.layerName)}）
        ｜ 正文文字: <b>${esc(main.color)}</b>（来源 ${esc(main.source.layerName)}）</div>
      ${sampleTweaked ? (pass
        ? '<p class="ok">✓ 验证通过: 只修改了 alert.warning.text, text.main 保持 ' + esc(main.color) + ' 没有跟随变化——颜色相同不等于角色相同。</p>'
        : '<p class="bad">✗ 验证未通过, 请检查两个角色的覆盖值。</p>')
        : '<p>样例层已载入, 两个角色当前同为 ' + esc(main.color) + '。点击「只修改警告提示文字角色」观察差异。</p>'}`;
  }

  function loadSample() {
    store.setBaseTheme('light');
    const layer = store.addLayer(T.SAME_COLOR_SAMPLE.layerName);
    store.replaceLayerEntries(layer.id, JSON.parse(JSON.stringify(T.SAME_COLOR_SAMPLE.entries)));
    store.markSampleLayer(layer.id);
    sampleBaseline = null;
    sampleTweaked = false;
    render(); renderSampleTab();
    toast('样例层已载入: 警告文字与正文是两个角色, 恰好同色');
  }

  function tweakWarning() {
    const state = store.getState();
    if (!state.sampleLayerId) return;
    if (!sampleBaseline) sampleBaseline = { baseTheme: state.baseTheme, layers: S.clone(state.layers) };
    store.setRoleEntry(state.sampleLayerId, T.SAME_COLOR_SAMPLE.tweak.role,
      JSON.parse(JSON.stringify(T.SAME_COLOR_SAMPLE.tweak.entry)));
    sampleTweaked = true;
    render(); renderSampleTab();
  }

  function clearSample() {
    const state = store.getState();
    if (state.sampleLayerId) store.clearSampleLayer();
    sampleBaseline = null;
    sampleTweaked = false;
    render(); renderSampleTab();
  }

  // ---------- Tab 3: 导出 → 载入 → 核对 ----------

  function runRoundtrip() {
    const state = store.getState();
    const report = E.validate(state.baseTheme, state.layers);
    if (report.errors.length) {
      $('#roundtrip-status').innerHTML = '<p class="bad">当前主题存在 ' + report.errors.length + ' 个阻断性错误, 不是有效主题, 请先修复(或先存草稿)。</p>';
      $('#roundtrip-table').innerHTML = '';
      return;
    }
    const payload = E.exportTheme(state.layers, { baseTheme: state.baseTheme, roundtrip: true });
    const text = JSON.stringify(payload);
    const reloaded = E.importTheme(JSON.parse(text));
    if (!reloaded.ok && reloaded.errors.length) {
      $('#roundtrip-status').innerHTML = '<p class="bad">重载校验报警: ' + esc(reloaded.errors.join('；')) + '</p>';
    }

    const rows = [];
    let allPass = true;
    Object.keys(T.BUILTIN_THEMES).forEach((themeName) => {
      const resolved = E.resolveAll(themeName, reloaded.layers);
      const snapshot = payload.resolvedSnapshot[themeName];
      T.ROLE_NAMES.forEach((role) => {
        const expected = snapshot.colors[role];
        const actual = resolved[role].color;
        const ok = expected === actual;
        if (!ok) allPass = false;
        rows.push(`<tr>
          <td>${esc(T.BUILTIN_THEMES[themeName].label)}</td>
          <td>${esc(T.ROLE_LABELS[role])}<br><span class="r-name">${role}</span></td>
          <td>${esc(expected || '空')}</td>
          <td>${esc(actual || '空')}</td>
          <td class="${ok ? 'pass' : 'fail'}">${ok ? '✓ 一致' : '✗ 不一致'}</td>
        </tr>`);
      });
    });
    $('#roundtrip-status').innerHTML = allPass
      ? '<p class="ok">✓ 导出后重新载入, 三套主题 × ' + T.ROLE_NAMES.length + ' 个角色的最终颜色与导出快照完全一致, 对照结果一致。</p>'
      : '<p class="bad">✗ 存在不一致的角色, 见下表标红行。</p>';
    $('#roundtrip-table').innerHTML = `<table><thead><tr><th>主题</th><th>角色</th><th>导出时快照</th><th>重载后解析</th><th>结果</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }

  // ---------- 弹层工具 ----------

  function openModal(sel) { $(sel).hidden = false; }
  function closeModal(sel) { $(sel).hidden = true; }

  function locateIssue(role, comp) {
    switchTab('debug');
    const row = document.querySelector('[data-role="' + role + '"]');
    if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); row.style.background = '#fffaeb'; setTimeout(() => (row.style.background = ''), 1600); }
    if (comp) {
      const el = document.querySelector('#preview-working [data-comp="' + comp + '"]');
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('comp-affected'); setTimeout(() => el.classList.remove('comp-affected'), 2000); }
    }
  }

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
    if (name === 'sample') renderSampleTab();
  }

  // ---------- 事件绑定 ----------

  function bind() {
    // 顶部
    const themeSelect = $('#base-theme-select');
    themeSelect.innerHTML = Object.entries(T.BUILTIN_THEMES).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    themeSelect.onchange = (e) => store.setBaseTheme(e.target.value);
    $('#btn-undo').onclick = () => { store.undo(); render(); };
    $('#btn-redo').onclick = () => { store.redo(); render(); };
    $('#btn-save-draft').onclick = () => {
      const name = prompt('草稿名称（可带循环/对比度提醒保存）:', '草稿 ' + new Date().toLocaleString());
      if (name === null) return;
      const d = store.saveDraft(name);
      toast('已保存草稿, 记录 ' + d.issueCount + ' 个待处理问题');
    };
    $('#btn-drafts').onclick = openDrafts;
    $('#btn-export').onclick = downloadExport;
    $('#btn-import').onclick = () => $('#import-file').click();
    $('#import-file').onchange = (e) => { if (e.target.files[0]) handleImportFile(e.target.files[0]); e.target.value = ''; };

    // tab
    document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => switchTab(t.dataset.tab); });

    // 左栏: 层操作(事件委托)
    $('#layer-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const id = btn.dataset.id;
      switch (btn.dataset.act) {
        case 'activate': activeLayerId = id; renderLayerList(store.getState()); break;
        case 'batch': openBatchModal(id); break;
        case 'up': store.moveLayer(id, -1); break;
        case 'down': store.moveLayer(id, 1); break;
        case 'remove':
          if (confirm('删除该覆盖层? 本次会话内可撤销。')) store.removeLayer(id);
          break;
      }
    });
    $('#layer-list').addEventListener('change', (e) => {
      const id = e.target.dataset.rename;
      if (id) store.renameLayer(id, e.target.value);
    });
    $('#btn-add-layer').onclick = () => {
      const layer = store.addLayer('覆盖层 ' + (store.getState().layers.length + 1));
      activeLayerId = layer.id;
      render();
    };

    // 角色行
    $('#role-list').addEventListener('click', (e) => {
      const row = e.target.closest('.role-row');
      if (row) openRoleModal(row.dataset.role);
    });

    // 工作区/对照 meta 按钮(动态节点, 委托)
    document.body.addEventListener('click', (e) => {
      if (e.target.id === 'btn-lock-baseline' || e.target.id === 'btn-lock-baseline-2' || e.target.id === 'btn-relock-baseline') {
        store.lockBaseline(); render(); toast('对照组已锁定, 后续编辑不会改变它');
      } else if (e.target.id === 'btn-reset-baseline') {
        if (confirm('工作区回到对照版本? 本次会话内可撤销。')) { store.resetToBaseline(); render(); }
      } else if (e.target.id === 'btn-clear-baseline') {
        store.clearBaseline(); render();
      }
    });

    // 问题定位
    $('#issue-list').addEventListener('click', (e) => {
      const item = e.target.closest('.issue-item');
      if (item) locateIssue(item.dataset.jumpRole, item.dataset.jumpComp);
    });

    // 角色弹层
    $('#role-save').onclick = saveRoleEdit;
    $('#role-delete').onclick = () => {
      const { role, layerId } = roleEditCtx;
      store.setRoleEntry(layerId, role, null);
      closeModal('#modal-role');
      render();
      toast('已删除该角色在本层的覆盖');
    };

    // 批量弹层
    $('#batch-input').oninput = parseBatch;
    $('#batch-apply').onclick = () => {
      if (!batchCtx.parsed) return;
      const layer = store.getState().layers.find((l) => l.id === batchCtx.layerId);
      const diff = E.diffEntries(layer.entries, batchCtx.parsed);
      store.replaceLayerEntries(batchCtx.layerId, batchCtx.parsed);
      closeModal('#modal-batch');
      render();
      toast('已整层替换: 新增 ' + diff.added.length + ' / 修改 ' + diff.changed.length + ' / 删除 ' + diff.removed.length + '，可撤销');
    };

    // 草稿箱内操作
    $('#drafts-list').addEventListener('click', (e) => {
      const loadId = e.target.dataset.draftLoad;
      const delId = e.target.dataset.draftDel;
      if (loadId) { store.loadDraft(loadId); closeModal('#modal-drafts'); render(); toast('草稿已载入工作区'); }
      if (delId && confirm('删除该草稿?')) { store.deleteDraft(delId); openDrafts(); }
    });

    // 通用取消 / 遮罩 / Esc
    document.querySelectorAll('.modal-cancel').forEach((b) => {
      b.onclick = () => closeModal(b.closest('.modal-mask').id ? '#' + b.closest('.modal-mask').id : '');
    });
    document.querySelectorAll('.modal-mask').forEach((mask) => {
      mask.addEventListener('click', (e) => { if (e.target === mask) mask.hidden = true; });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') document.querySelectorAll('.modal-mask').forEach((m) => (m.hidden = true));
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); store.undo(); render(); }
      if ((e.metaKey || e.ctrlKey) && (e.key === 'y' || (e.shiftKey && e.key === 'Z'))) { e.preventDefault(); store.redo(); render(); }
    });

    // 样例页
    $('#btn-load-sample').onclick = loadSample;
    $('#btn-tweak-warning').onclick = tweakWarning;
    $('#btn-clear-sample').onclick = clearSample;

    // 核对页
    $('#btn-roundtrip').onclick = runRoundtrip;
    $('#btn-download-file').onclick = downloadExport;

    store.subscribe(() => render());
  }

  bind();
  render();
})();
