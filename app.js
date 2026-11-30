/* 界面与状态管理。
 * 关键设计：
 * - 编辑区修改的是「编辑中规则」(editing)，试填区实时按 editing 渲染；
 *   点「保存规则」且校验通过后才写入「已保存规则」(saved)，失败不影响 saved。
 * - 编辑区与试填区共用同一份答案草稿 (drafts)，刷新后从 localStorage 恢复。
 */
const LS_KEYS = {
  saved: 'qcform.v1.saved',
  editing: 'qcform.v1.editing',
  drafts: 'qcform.v1.drafts',
  active: 'qcform.v1.active',
};
const FORM_ORDER = ['paper', 'fabric', 'film'];

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function freshDraft() { return { values: {}, stash: {}, invalid: [] }; }

function loadJSON(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}

function loadState() {
  const saved = loadJSON(LS_KEYS.saved) || {};
  const editing = loadJSON(LS_KEYS.editing) || {};
  const drafts = loadJSON(LS_KEYS.drafts) || {};
  FORM_ORDER.forEach((id) => {
    if (!saved[id]) saved[id] = Logic.clone(BUILTIN_SAMPLES[id]);
    if (!editing[id]) editing[id] = Logic.clone(saved[id]);
    if (!drafts[id]) drafts[id] = freshDraft();
    if (!drafts[id].invalid) drafts[id].invalid = [];
  });
  let active = loadJSON(LS_KEYS.active);
  if (!FORM_ORDER.includes(active)) active = 'paper';
  return { saved, editing, drafts, active, demoLog: [] };
}

let state = loadState();

const cur = () => state.editing[state.active];
const draft = () => state.drafts[state.active];

function persist() {
  localStorage.setItem(LS_KEYS.saved, JSON.stringify(state.saved));
  localStorage.setItem(LS_KEYS.editing, JSON.stringify(state.editing));
  localStorage.setItem(LS_KEYS.drafts, JSON.stringify(state.drafts));
  localStorage.setItem(LS_KEYS.active, JSON.stringify(state.active));
}

let bannerTimer = null;
function banner(msg, kind) {
  const el = $('#banner');
  el.hidden = false;
  el.className = kind || '';
  el.textContent = msg;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { el.hidden = true; }, 8000);
}

/* ================= 编辑区 ================= */

function fieldRefs(form) {
  // 字段 key -> 引用它的条件名列表（「相关字段/条件」展示）
  const m = {};
  (form.conditions || []).forEach((c) => (c.clauses || []).forEach((cl) => {
    if (cl.kind === 'field') (m[cl.field] = m[cl.field] || []).push(c.name || c.id);
  }));
  return m;
}

function condUsedBy(form, cid) {
  return (form.fields || [])
    .filter((f) => f.visibleWhen === cid || f.requiredWhen === cid)
    .map((f) => f.label || f.key);
}

function renderTabs() {
  $('#tabs').innerHTML = FORM_ORDER.map((id) =>
    `<button data-tab="${id}" class="${id === state.active ? 'active' : ''}">${esc(state.editing[id].name)}</button>`
  ).join('');
}

function condOptionsHtml(form, selected, emptyLabel) {
  return `<option value="">${esc(emptyLabel)}</option>` + (form.conditions || []).map((c) =>
    `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name || c.id)}</option>`
  ).join('');
}

function renderEditor() {
  const form = cur();
  const errors = Logic.validateForm(form);

  $('#errors').innerHTML = errors.length
    ? `<div class="err-box"><b>规则存在 ${errors.length} 个问题（保存已被阻止，已保存的规则不受影响）：</b><ul>${
        errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`
    : '<div class="ok-box">规则校验通过</div>';

  const refs = fieldRefs(form);
  $('#fields').innerHTML = form.fields.map((f, i) => {
    const relConds = (refs[f.key] || []).map((n) => `「${n}」`).join('、');
    return `<div class="frow">
      <div class="frow-main">
        <input class="grow" data-path="f.${i}.label" value="${esc(f.label)}" placeholder="字段名称">
        <input class="key" data-path="f.${i}.key" value="${esc(f.key)}" placeholder="key" title="字段标识，条件通过它引用此字段">
        <select data-path="f.${i}.type">${Logic.TYPES.map((t) =>
          `<option value="${t}" ${f.type === t ? 'selected' : ''}>${Logic.TYPE_LABEL[t]}</option>`).join('')}</select>
        ${f.type === 'select'
          ? `<input class="grow" data-path="f.${i}.options" value="${esc((f.options || []).join(', '))}" placeholder="选项，逗号分隔">`
          : `<input class="unit" data-path="f.${i}.unit" value="${esc(f.unit || '')}" placeholder="单位">`}
        <button class="small danger" data-act="del-field" data-i="${i}">删除</button>
      </div>
      <div class="frow-sub">
        可见 <select data-path="f.${i}.visibleWhen">${condOptionsHtml(form, f.visibleWhen || '', '（始终可见）')}</select>
        必填 <select data-path="f.${i}.requiredMode">
          <option value="optional" ${f.requiredMode === 'optional' ? 'selected' : ''}>可选</option>
          <option value="always" ${f.requiredMode === 'always' ? 'selected' : ''}>总是必填</option>
          <option value="condition" ${f.requiredMode === 'condition' ? 'selected' : ''}>按条件</option>
        </select>
        ${f.requiredMode === 'condition'
          ? `<select data-path="f.${i}.requiredWhen">${condOptionsHtml(form, f.requiredWhen || '', '（选择条件）')}</select>`
          : ''}
        <span class="type-tag">${Logic.TYPE_LABEL[f.type] || f.type}</span>
        ${relConds ? `<span class="rel-note">被条件 ${relConds} 引用</span>` : ''}
      </div>
    </div>`;
  }).join('') + '<button class="small" data-act="add-field">+ 添加字段</button>';

  $('#conditions').innerHTML = form.conditions.map((c, ci) => {
    const usedBy = condUsedBy(form, c.id);
    return `<div class="crow">
      <div class="crow-head">
        <input class="grow" data-path="c.${ci}.name" value="${esc(c.name)}" placeholder="条件名称">
        <input class="key" data-path="c.${ci}.id" value="${esc(c.id)}" placeholder="id" title="条件 id，字段与其他条件通过它引用此条件">
        <select data-path="c.${ci}.combinator">
          <option value="all" ${c.combinator === 'all' ? 'selected' : ''}>同时满足 (AND)</option>
          <option value="any" ${c.combinator === 'any' ? 'selected' : ''}>任一满足 (OR)</option>
        </select>
        <button class="small danger" data-act="del-cond" data-i="${ci}">删除</button>
      </div>
      ${(c.clauses || []).map((cl, li) => clauseRowHtml(form, c, ci, cl, li)).join('')}
      <button class="small" data-act="add-clause" data-i="${ci}">+ 子句</button>
      ${usedBy.length ? `<div class="rel-note">被字段引用：${esc(usedBy.join('、'))}</div>` : ''}
    </div>`;
  }).join('') + '<button class="small" data-act="add-cond">+ 添加条件</button>';
}

function clauseRowHtml(form, c, ci, cl, li) {
  const fieldOpts = form.fields.map((f) =>
    `<option value="${esc(f.key)}" ${cl.field === f.key ? 'selected' : ''}>${esc(f.label || f.key)}</option>`).join('');
  const condOpts = form.conditions.map((x) =>
    `<option value="${esc(x.id)}" ${cl.ref === x.id ? 'selected' : ''}>${esc(x.name || x.id)}</option>`).join('');
  return `<div class="clrow">
    <select data-path="cl.${ci}.${li}.kind">
      <option value="field" ${cl.kind === 'field' ? 'selected' : ''}>字段值</option>
      <option value="condition" ${cl.kind === 'condition' ? 'selected' : ''}>条件结果</option>
    </select>
    ${cl.kind === 'condition'
      ? `<select data-path="cl.${ci}.${li}.ref"><option value="">（选择条件）</option>${condOpts}</select>`
      : `<select data-path="cl.${ci}.${li}.field"><option value="">（选择字段）</option>${fieldOpts}</select>
         <select data-path="cl.${ci}.${li}.op">${Logic.OPS.map(([op, label]) =>
           `<option value="${op}" ${cl.op === op ? 'selected' : ''}>${label}</option>`).join('')}</select>
         ${cl.op !== 'truthy' ? `<input data-path="cl.${ci}.${li}.value" value="${esc(cl.value ?? '')}" placeholder="比较值">` : ''}`}
    <button class="small danger" data-act="del-clause" data-c="${ci}" data-l="${li}">×</button>
  </div>`;
}

function setByPath(path, raw) {
  const parts = path.split('.');
  const form = cur();
  if (parts[0] === 'f') {
    const f = form.fields[+parts[1]];
    const prop = parts[2];
    if (!f) return;
    if (prop === 'options') f.options = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    else if (prop === 'type') {
      f.type = raw;
      if (raw === 'select' && !Array.isArray(f.options)) f.options = ['选项1', '选项2'];
    } else if (prop === 'visibleWhen' || prop === 'requiredWhen') f[prop] = raw || null;
    else f[prop] = raw;
  } else if (parts[0] === 'c') {
    const c = form.conditions[+parts[1]];
    if (c) c[parts[2]] = raw;
  } else if (parts[0] === 'cl') {
    const cl = form.conditions[+parts[1]].clauses[+parts[2]];
    const prop = parts[3];
    if (!cl) return;
    if (prop === 'kind') {
      cl.kind = raw;
      delete cl.field; delete cl.ref; delete cl.op; delete cl.value;
      if (raw === 'field') { cl.op = 'eq'; cl.value = ''; }
    } else cl[prop] = raw;
  }
}

function onEditorInput(e) {
  const p = e.target.dataset && e.target.dataset.path;
  if (!p) return;
  setByPath(p, e.target.value);
  persist();
  renderPreview();
  // 结构性变化（下拉选择、key/id 改名失焦）才重绘编辑区，避免输入中丢焦点
  const isSelect = e.target.tagName === 'SELECT';
  const isRenameBlur = e.type === 'change' && /\.(key|id)$/.test(p);
  if (isSelect || isRenameBlur) renderEditor();
}

function onEditorClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const form = cur();
  const i = +btn.dataset.i;
  switch (btn.dataset.act) {
    case 'add-field':
      form.fields.push({ key: 'field' + (form.fields.length + 1), label: '新字段', type: 'text', requiredMode: 'optional' });
      break;
    case 'del-field':
      form.fields.splice(i, 1);
      break;
    case 'add-cond':
      form.conditions.push({ id: 'c' + (form.conditions.length + 1), name: '新条件', combinator: 'all', clauses: [] });
      break;
    case 'del-cond':
      form.conditions.splice(i, 1);
      break;
    case 'add-clause':
      form.conditions[i].clauses.push({ kind: 'field', field: '', op: 'eq', value: '' });
      break;
    case 'del-clause':
      form.conditions[+btn.dataset.c].clauses.splice(+btn.dataset.l, 1);
      break;
    default:
      return;
  }
  persist();
  renderEditor();
  renderPreview();
}

/* ================= 保存 / 放弃 / 重置 ================= */

function saveRules() {
  const form = cur();
  const errors = Logic.validateForm(form);
  if (errors.length) {
    banner(`保存失败：规则存在 ${errors.length} 个问题（见编辑区顶部），已保存的规则未受影响。`, 'err');
    renderEditor();
    return;
  }
  const d = draft();
  const invalid = Logic.migrateDraft(state.saved[state.active], form, d);
  state.saved[state.active] = Logic.clone(form);
  Logic.reconcile(form, d);
  persist();
  renderAll();
  banner(invalid.length
    ? `已保存。${invalid.length} 个旧值无法沿用新类型，已在试填区原字段位置标出，请确认。`
    : '已保存。', 'ok');
}

function revertRules() {
  state.editing[state.active] = Logic.clone(state.saved[state.active]);
  persist();
  renderAll();
  banner('已放弃未保存的修改，恢复到已保存的规则。');
}

function resetBuiltin() {
  if (!confirm('恢复内置样例将覆盖当前表单已保存的规则并清空草稿，确定？')) return;
  state.saved[state.active] = Logic.clone(BUILTIN_SAMPLES[state.active]);
  state.editing[state.active] = Logic.clone(BUILTIN_SAMPLES[state.active]);
  state.drafts[state.active] = freshDraft();
  state.demoLog = [];
  persist();
  renderAll();
  banner('已恢复内置样例。');
}

/* ================= 试填区 ================= */

function inputHtml(f, v) {
  const k = `data-k="${esc(f.key)}"`;
  switch (f.type) {
    case 'number':
      return `<input type="number" step="any" ${k} value="${esc(v ?? '')}">`;
    case 'select':
      return `<select ${k}><option value="">（未选择）</option>${(f.options || []).map((o) =>
        `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    case 'boolean':
      return `<select ${k}>
        <option value="">（未选择）</option>
        <option value="true" ${v === true ? 'selected' : ''}>是</option>
        <option value="false" ${v === false ? 'selected' : ''}>否</option>
      </select>`;
    case 'date':
      return `<input type="date" ${k} value="${esc(v ?? '')}">`;
    default:
      return `<input ${k} value="${esc(v ?? '')}">`;
  }
}

function invalidMarkerHtml(iv) {
  return `<div class="invalid-marker">
    ⚠ 旧值 <code>${esc(JSON.stringify(iv.value))}</code>（原类型 ${esc(Logic.TYPE_LABEL[iv.fromType] || iv.fromType)}）
    无法沿用：${esc(iv.reason)}
    <button class="small" data-act="invalid-ok" data-idx="${iv.idx}">确认作废</button>
  </div>`;
}

function renderPreview() {
  const form = cur();
  const d = draft();
  Logic.reconcile(form, d); // 编辑中的规则变化可能改变可见性，先协调暂存
  persist();

  const { states, conds } = Logic.fieldStates(form, d.values);
  const condName = (id) => {
    const c = (form.conditions || []).find((x) => x.id === id);
    return c ? (c.name || c.id) : id;
  };

  const invalidByKey = {};
  d.invalid.forEach((iv, idx) => {
    (invalidByKey[iv.key] = invalidByKey[iv.key] || []).push({ ...iv, idx });
  });

  $('#tryfill').innerHTML = form.fields.map((f) => {
    const st = states[f.key] || { visible: true, required: false };
    const markers = (invalidByKey[f.key] || []).map(invalidMarkerHtml).join('');
    delete invalidByKey[f.key];
    const label = `<label>${esc(f.label)}${f.unit ? ` <span class="unit">(${esc(f.unit)})</span>` : ''}${
      st.required ? '<span class="req">*</span>' : ''}</label>`;
    if (st.visible) {
      const notes = [];
      if (f.visibleWhen) notes.push(`条件「${esc(condName(f.visibleWhen))}」成立，当前可见`);
      if (f.requiredMode === 'condition') notes.push(`条件「${esc(condName(f.requiredWhen))}」成立时必填`);
      return `<div class="pfield">${markers}${label}${inputHtml(f, d.values[f.key])}${
        notes.length ? `<div class="cond-note">${notes.join('；')}</div>` : ''}</div>`;
    }
    const hasStash = Object.prototype.hasOwnProperty.call(d.stash, f.key);
    return `<div class="pfield hidden">${markers}${label}
      <div class="hidden-note">已隐藏（条件「${esc(condName(f.visibleWhen))}」未满足）${
        hasStash
          ? ` — 暂存值 <code>${esc(JSON.stringify(d.stash[f.key]))}</code> 仍保留：条件恢复后自动回填，但不会包含在导出中`
          : ' — 无暂存值'}</div>
    </div>`;
  }).join('');

  // 字段已删除的遗留旧值
  const leftover = Object.values(invalidByKey).flat();
  $('#leftover').innerHTML = leftover.length
    ? `<h3>遗留旧值（原字段已不存在）</h3>${leftover.map(invalidMarkerHtml).join('')}`
    : '';

  renderExport();
}

function renderExport() {
  const form = cur();
  const d = draft();
  const exp = Logic.exportAnswers(form, d);
  $('#export').innerHTML = `
    ${exp.missingRequired.length
      ? `<div class="warn">必填未填：${exp.missingRequired.map(esc).join('、')}</div>`
      : '<div class="ok">必填项均已填写</div>'}
    <pre>${esc(JSON.stringify(exp.answers, null, 2))}</pre>
    <div class="muted">导出内容与上方当前预览一致；已隐藏字段及其暂存值不包含在内。</div>`;
}

function onPreviewInput(e) {
  const k = e.target.dataset && e.target.dataset.k;
  if (!k) return;
  const form = cur();
  const f = form.fields.find((x) => x.key === k);
  const d = draft();
  let raw = e.target.value;
  if (raw === '') delete d.values[k];
  else if (f && f.type === 'number') d.values[k] = Number.isFinite(+raw) ? +raw : raw;
  else if (f && f.type === 'boolean') d.values[k] = raw === 'true';
  else d.values[k] = raw;
  persist();
  renderExport(); // 输入过程中只刷新导出，不整屏重绘，避免丢焦点
  if (e.type === 'change') renderPreview(); // 失焦/选择后协调可见性并重绘
}

function onPreviewClick(e) {
  const btn = e.target.closest('[data-act="invalid-ok"]');
  if (!btn) return;
  draft().invalid.splice(+btn.dataset.idx, 1);
  persist();
  renderPreview();
}

/* ================= 演示：透明膜两层联动 + 无效旧值 ================= */

function runDemo() {
  state.active = 'film';
  state.saved.film = Logic.clone(BUILTIN_SAMPLES.film);
  state.editing.film = Logic.clone(BUILTIN_SAMPLES.film);
  const d = state.drafts.film = freshDraft();
  const log = [];

  // 第一层联动：表面处理=电晕 → 电晕值出现
  Object.assign(d.values, { material: 'PET', transparency: 92.5, surface: '电晕' });
  Logic.reconcile(state.editing.film, d);
  log.push('① 填写「基材表面处理 = 电晕」→ 条件「电晕处理」成立，字段「电晕值」出现（第一层联动）');

  // 第二层联动：电晕值 ≥ 38 → 附着力等级出现
  d.values.corona = 40;
  Logic.reconcile(state.editing.film, d);
  d.values.adhesion = '优';
  log.push('② 填写「电晕值 = 40」→ 条件「高附着要求」（引用「电晕处理」且 电晕值 ≥ 38）成立，字段「附着力等级」出现（第二层联动）');

  // 类型修改：透明度 数字 → 单选，旧值 92.5 无法沿用
  const t = state.editing.film.fields.find((f) => f.key === 'transparency');
  t.type = 'select';
  t.options = ['≥90%', '80–90%', '<80%'];
  delete t.unit;
  Logic.migrateDraft(state.saved.film, state.editing.film, d);
  state.saved.film = Logic.clone(state.editing.film);
  log.push('③ 将「透明度」从 数字 改为 单选（≥90% / 80–90% / <80%）并保存 → 旧值 92.5 无法沿用，已在原字段位置标出待确认');

  log.push('提示：刷新页面后规则与草稿都会保留，可继续试填；导出只包含当前有效字段，与预览一致。');
  state.demoLog = log;
  persist();
  renderAll();
  banner('演示已就绪：透明膜表单已填入两层联动数据，并产生一个待确认的无效旧值。', 'ok');
}

/* ================= 总装 ================= */

function renderAll() {
  renderTabs();
  renderEditor();
  const logEl = $('#demo-log');
  if (state.demoLog.length) {
    logEl.hidden = false;
    logEl.innerHTML = state.demoLog.map((s) => `<div>${esc(s)}</div>`).join('');
  } else {
    logEl.hidden = true;
    logEl.innerHTML = '';
  }
  renderPreview();
}

$('#tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (!btn) return;
  state.active = btn.dataset.tab;
  persist();
  renderAll();
});
$('#editor').addEventListener('input', onEditorInput);
$('#editor').addEventListener('change', onEditorInput);
$('#editor').addEventListener('click', onEditorClick);
$('#preview').addEventListener('input', onPreviewInput);
$('#preview').addEventListener('change', onPreviewInput);
$('#preview').addEventListener('click', onPreviewClick);
$('#btn-save').addEventListener('click', saveRules);
$('#btn-revert').addEventListener('click', revertRules);
$('#btn-reset').addEventListener('click', resetBuiltin);
$('#btn-demo').addEventListener('click', runDemo);

renderAll();
