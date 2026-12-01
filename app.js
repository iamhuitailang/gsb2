/* ============================================================
 * 骨架工坊 —— 浏览器页面骨架编辑器
 * 零依赖原生 JS：单一树状文档模型，画布 / 结构树 / 属性面板同一份状态。
 *
 * 能力总览：
 *  - 预置条目（标题/正文/按钮/图片占位/占位框/留白/分割线/分组）增删与嵌套
 *  - 画布与结构树双向同步选中（Ctrl/⌘+点击多选）
 *  - 指针拖放：组前 / 组内 / 组后三落点，实时路径与层级提示，非法原因
 *  - 多组批量移动（保持各自子项与顺序），Esc / 区外松手取消且不改状态
 *  - 键盘移动（↑↓ 同级排序、→ 嵌入上一分组、← 移出层级）
 *  - 快照式撤销/重做，快照包含文档、折叠集合、选中项
 *  - localStorage 自动持久化；JSON 导出 / 导入（含文件拖入）
 * ============================================================ */
'use strict';

/* ---------------- 常量与类型元数据 ---------------- */

const STORAGE_KEY = 'skeleton-forge:v1';
const ROOT_ID = 'root';
const DRAG_THRESHOLD = 6; // 像素：超过才认定为拖动，否则按点击处理

const TYPE_META = {
  root:    { label: '页面根',   icon: '页', container: true,  hint: '整页画布' },
  group:   { label: '分组',     icon: '组', container: true,  hint: '可嵌套的容器，能把一组组件装进去' },
  heading: { label: '标题',     icon: 'H',  container: false, hint: '页面主标题 / 区块标题' },
  text:    { label: '正文',     icon: '文', container: false, hint: '说明段落，占位宽度与行高' },
  button:  { label: '按钮',     icon: '钮', container: false, hint: '主按钮 / 次按钮占位' },
  image:   { label: '图片占位', icon: '图', container: false, hint: '图片区域，虚线框占位比例' },
  box:     { label: '占位框',   icon: '框', container: false, hint: '任意内容的空白占位盒' },
  spacer:  { label: '留白',     icon: '距', container: false, hint: '固定高度的间距条' },
  divider: { label: '分割线',   icon: '线', container: false, hint: '区块之间的分隔线' },
};
const PALETTE_TYPES = ['group', 'heading', 'text', 'button', 'image', 'box', 'spacer', 'divider'];

const DEFAULT_CONTENT = {
  heading: '标题文字',
  text: '这是一段说明文字，用来占位段落的宽度、行高与留白。',
  button: '按钮文字',
  image: '图片占位',
  box: '占位框',
};
const DEFAULT_STATUS_HINT =
  '提示：Ctrl / ⌘ + 点击可同时选中两组，再拖动其中一组即可整体移动';

const $ = (id) => document.getElementById(id);

/* ---------------- 内置两层嵌套示例 ---------------- */

function createSeedDoc() {
  return {
    id: ROOT_ID,
    type: 'root',
    name: '示例页面',
    children: [
      {
        id: 'locked-nav', type: 'group', name: '顶部导航（锁定）', locked: true, layout: 'column',
        children: [
          { id: 'nav-brand', type: 'heading', name: '品牌字标', text: '骨架工坊' },
          { id: 'nav-link-products', type: 'button', name: '导航·产品', text: '产品', variant: 'ghost' },
          { id: 'nav-link-pricing', type: 'button', name: '导航·定价', text: '定价', variant: 'ghost' },
        ],
      },
      {
        id: 'hero', type: 'group', name: '首屏 Hero', layout: 'column',
        children: [
          { id: 'hero-title', type: 'heading', name: '主标题', text: '把说明、按钮和留白先摆好' },
          {
            id: 'hero-sub', type: 'text', name: '首屏说明',
            text: '真实组件上线前，先用预置占位确定每一块的位置、层级与间距；拖一拖就能调整结构。',
          },
          { id: 'hero-cta', type: 'button', name: '主行动按钮', text: '立即开始', variant: 'primary' },
        ],
      },
      {
        id: 'features', type: 'group', name: '功能卡片', layout: 'row',
        children: [
          {
            id: 'card-a', type: 'group', name: '卡片 A · 结构同步', layout: 'column',
            children: [
              { id: 'card-a-img', type: 'image', name: '卡片 A 配图', text: '图片占位 16:7' },
              { id: 'card-a-title', type: 'heading', name: '卡片 A 标题', text: '树与画布同步' },
              {
                id: 'card-a-text', type: 'text', name: '卡片 A 说明',
                text: '在画布或结构树任意一侧选中，另一侧立即高亮同一个节点。',
              },
            ],
          },
          {
            id: 'card-b', type: 'group', name: '卡片 B · 拖放分层', layout: 'column',
            children: [
              { id: 'card-b-img', type: 'image', name: '卡片 B 配图', text: '图片占位 16:7' },
              { id: 'card-b-title', type: 'heading', name: '卡片 B 标题', text: '落点清清楚楚' },
              {
                id: 'card-b-text', type: 'text', name: '卡片 B 说明',
                text: '组前、组内、组后三种落点，跟随光标提示完整路径与所在层级。',
              },
            ],
          },
        ],
      },
      {
        id: 'cta', type: 'group', name: '行动区', layout: 'column',
        children: [
          { id: 'cta-title', type: 'heading', name: '行动区标题', text: '准备好上线了吗？' },
          { id: 'cta-btn', type: 'button', name: '行动区按钮', text: '预约演示', variant: 'primary' },
        ],
      },
      {
        id: 'locked-footer', type: 'group', name: '页脚（锁定）', locked: true, layout: 'column',
        children: [
          { id: 'footer-copy', type: 'text', name: '版权说明', text: '© 2026 骨架工坊 · 占位内容，上线前替换为真实组件' },
          { id: 'footer-links', type: 'text', name: '页脚链接', text: '隐私政策 · 服务条款 · 联系我们' },
        ],
      },
    ],
  };
}

/* ---------------- 运行时状态 ---------------- */

let doc = createSeedDoc();
let selection = ['hero'];
let collapsed = Object.create(null); // 结构树折叠集合（仅视图状态，进历史快照）

let undoStack = []; // [{ label, state: snapshot }]
let redoStack = [];
let idSeq = 0;

/* ---------------- 通用工具 ---------------- */

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function genId(prefix) {
  idSeq += 1;
  return `${prefix || 'n'}-${Date.now().toString(36)}-${idSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function isContainerNode(node) {
  return !!node && (node.type === 'group' || node.type === 'root');
}

function walkAll(node, fn, parent) {
  fn(node, parent);
  if (Array.isArray(node.children)) node.children.forEach((c) => walkAll(c, fn, node));
}

function findNode(id, root = doc) {
  if (root.id === id) return root;
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      const hit = findNode(id, child);
      if (hit) return hit;
    }
  }
  return null;
}

function findParent(id, root = doc, parent = null) {
  if (root.id === id) return parent;
  if (Array.isArray(root.children)) {
    for (const child of root.children) {
      if (child.id === id) return root;
      const found = findParent(id, child, root);
      if (found) return found;
    }
  }
  return null;
}

function pathOf(id) {
  const path = [];
  let cur = findNode(id);
  if (!cur) return path;
  while (cur) {
    path.unshift(cur);
    if (cur.id === ROOT_ID) break;
    cur = findParent(cur.id);
  }
  return path;
}

function isAncestor(ancestorId, targetId) {
  if (ancestorId === targetId) return false;
  return pathOf(targetId).some((n) => n.id === ancestorId);
}

/** 多选集合中去掉“被其他选中项包含”的节点，得到真正要一起拖动的顶层集合 */
function topmostIds(ids) {
  const set = new Set(ids);
  return ids.filter((id) => {
    if (id === ROOT_ID) return false;
    return !pathOf(id).some((n) => n.id !== id && set.has(n.id));
  });
}

function countGroups(root = doc) {
  let n = 0;
  walkAll(root, (node) => { if (node.type === 'group') n += 1; });
  return n;
}

function makeNode(type) {
  if (type === 'group') {
    return { id: genId('group'), type: 'group', name: `新分组 ${countGroups() + 1}`, layout: 'column', children: [] };
  }
  const node = { id: genId(type), type, name: TYPE_META[type].label };
  if (type === 'spacer') { node.height = 48; node.text = ''; }
  else if (type === 'button') { node.text = DEFAULT_CONTENT.button; node.variant = 'primary'; }
  else if (DEFAULT_CONTENT[type]) { node.text = DEFAULT_CONTENT[type]; }
  return node;
}

/* ---------------- 历史快照（文档 + 折叠 + 选中） ---------------- */

function snapshot() {
  return {
    doc: JSON.parse(JSON.stringify(doc)),
    selection: selection.slice(),
    collapsed: { ...collapsed },
  };
}

function restoreSnapshot(snap) {
  doc = snap.doc;
  selection = Array.isArray(snap.selection) ? snap.selection.slice() : [];
  collapsed = { ...(snap.collapsed || {}) };
}

/** 执行一次可撤销操作；mutator 返回 false 表示没有实际改动（不占历史） */
function commit(label, mutator) {
  undoStack.push({ label, state: snapshot() });
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
  const result = mutator ? mutator() : true;
  if (result === false) {
    undoStack.pop();
    return false;
  }
  renderAll();
  persist();
  return true;
}

function undo() {
  const entry = undoStack.pop();
  if (!entry) { showToast('没有可撤销的操作', 'info'); return; }
  redoStack.push({ label: entry.label, state: snapshot() });
  restoreSnapshot(entry.state);
  renderAll();
  persist();
  showToast(`已撤销：${entry.label}`, 'info');
}

function redo() {
  const entry = redoStack.pop();
  if (!entry) { showToast('没有可重做的操作', 'info'); return; }
  undoStack.push({ label: entry.label, state: snapshot() });
  restoreSnapshot(entry.state);
  renderAll();
  persist();
  showToast(`已重做：${entry.label}`, 'info');
}

/* ---------------- 持久化与导入导出 ---------------- */

function setSaveState(kind, text) {
  const box = $('save-state');
  const txt = $('save-state-text');
  if (!box) return;
  box.classList.toggle('is-saving', kind === 'saving');
  box.classList.toggle('is-error', kind === 'error');
  if (text) txt.textContent = text;
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      app: 'skeleton-forge', version: 1, savedAt: new Date().toISOString(),
      doc, ui: { selection, collapsed },
    }));
    setSaveState('saved', '已自动保存');
  } catch (err) {
    setSaveState('error', '本地保存不可用');
  }
}

function sanitizeDoc(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('文件内容不是有效的 JSON 对象');
  const root = raw.doc && raw.doc.type ? raw.doc : raw;
  if (!root || !Array.isArray(root.children)) throw new Error('缺少 children 结构，不是骨架文档');

  const seen = new Set();
  let impSeq = 0;
  const walk = (node) => {
    if (!node || typeof node !== 'object') throw new Error('文档中存在非法节点');
    if (!TYPE_META[node.type]) node.type = 'box';
    if (typeof node.name !== 'string' || !node.name.trim()) node.name = TYPE_META[node.type].label;
    if (!node.id || typeof node.id !== 'string' || seen.has(node.id)) {
      node.id = `import-${impSeq++}-${Math.random().toString(36).slice(2, 7)}`;
    }
    seen.add(node.id);
    node.locked = !!node.locked;
    if (isContainerNode(node)) {
      if (!Array.isArray(node.children)) node.children = [];
      node.children.forEach(walk);
      if (node.type === 'group' && node.layout !== 'row') node.layout = 'column';
    } else {
      delete node.children;
      if (node.type === 'spacer') node.height = Math.max(8, Math.min(400, Number(node.height) || 48));
    }
    return node;
  };
  const cleaned = walk(root);
  cleaned.type = 'root';
  cleaned.id = ROOT_ID;
  if (typeof cleaned.name !== 'string' || !cleaned.name) cleaned.name = '导入页面';
  return cleaned;
}

function loadPersisted() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    const cleaned = sanitizeDoc(data);
    const ui = data.ui || {};
    const sel = Array.isArray(ui.selection) ? ui.selection.filter((id) => findNode(id, cleaned)) : [];
    const col = {};
    if (ui.collapsed && typeof ui.collapsed === 'object') {
      Object.keys(ui.collapsed).forEach((id) => {
        const n = findNode(id, cleaned);
        if (n && isContainerNode(n) && ui.collapsed[id]) col[id] = true;
      });
    }
    return { doc: cleaned, selection: sel.length ? sel : [ROOT_ID], collapsed: col };
  } catch (err) {
    return null;
  }
}

function buildExportJSON() {
  return JSON.stringify({
    app: 'skeleton-forge',
    format: 1,
    exportedAt: new Date().toISOString(),
    doc,
    ui: { selection, collapsed },
  }, null, 2);
}

function exportJSON() {
  try {
    const blob = new Blob([buildExportJSON()], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `skeleton-page-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('已导出 JSON：包含完整树结构、折叠与选中状态', 'success');
  } catch (err) {
    showToast('导出失败：' + err.message, 'error');
  }
}

function importFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try { importFromText(String(reader.result)); }
    catch (err) { showToast('导入失败：' + err.message, 'error'); }
  };
  reader.onerror = () => showToast('读取文件失败', 'error');
  reader.readAsText(file);
}

function importFromText(text) {
  let data;
  try { data = JSON.parse(text); }
  catch (err) { throw new Error('JSON 解析失败：' + err.message); }
  const incoming = sanitizeDoc(data);
  const ui = (data && data.ui) || null;
  commit('导入 JSON', () => {
    doc = incoming;
    collapsed = {};
    if (ui && ui.collapsed && typeof ui.collapsed === 'object') {
      Object.keys(ui.collapsed).forEach((id) => {
        const n = findNode(id, doc);
        if (n && isContainerNode(n) && ui.collapsed[id]) collapsed[id] = true;
      });
    }
    if (ui && Array.isArray(ui.selection)) {
      selection = ui.selection.filter((id) => findNode(id, doc));
    }
    if (!selection.length) selection = [ROOT_ID];
  });
  showToast('导入成功：结构树与画布已按同一份数据重绘，节点一一对应', 'success');
}

function resetToSeed() {
  commit('重置为两层示例', () => {
    doc = createSeedDoc();
    selection = ['hero'];
    collapsed = Object.create(null);
  });
  showToast('已重置为内置两层嵌套示例（Ctrl/⌘+Z 可恢复之前的内容）', 'success');
}

/* ---------------- 提示条 ---------------- */

let toastSeq = 0;
function showToast(message, type = 'info', duration = 3600) {
  const stack = $('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  const seq = ++toastSeq;
  el.dataset.toastSeq = String(seq);
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 240);
  }, duration);
}

function setStatusHint(text, kind) {
  const el = $('status-hint');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('is-active', 'is-error');
  if (kind === 'active') el.classList.add('is-active');
  if (kind === 'error') el.classList.add('is-error');
}

function resetStatusHint() {
  setStatusHint(DEFAULT_STATUS_HINT, 'normal');
}

/* ---------------- 渲染：组件库 ---------------- */

function renderPalette() {
  $('palette-list').innerHTML = PALETTE_TYPES.map((type) => {
    const m = TYPE_META[type];
    return `
      <button type="button" class="palette-tile" data-palette-type="${type}"
              title="点击添加到当前容器；也可以按住拖到画布落点">
        <span class="palette-ico" aria-hidden="true">${m.icon}</span>
        <span class="palette-text">
          <b>${m.label}</b>
          <small>${m.hint}</small>
        </span>
      </button>`;
  }).join('');
}

/* ---------------- 渲染：结构树 ---------------- */

function treeNodeHtml(node, depth) {
  const meta = TYPE_META[node.type] || TYPE_META.box;
  const container = isContainerNode(node);
  const isCollapsed = !!collapsed[node.id];
  const selected = selection.includes(node.id);
  const isPrimary = selection[selection.length - 1] === node.id;
  const padLeft = 8 + depth * 16;

  const chevron = container
    ? `<button type="button" class="tree-chevron ${isCollapsed ? 'is-collapsed' : ''}"
              data-action="toggle-collapse" data-node-id="${node.id}"
              title="${isCollapsed ? '展开' : '折叠'}该分组" aria-label="${isCollapsed ? '展开' : '折叠'}">
         ${isCollapsed ? '▶' : '▼'}
       </button>`
    : '<span class="tree-chevron tree-chevron-leaf" aria-hidden="true"></span>';

  const actions = node.id === ROOT_ID ? '' : `
    <span class="tree-row-actions">
      ${container ? `<button type="button" class="tree-act" data-action="add-child" data-node-id="${node.id}" title="在该分组内新建子分组">＋</button>` : ''}
      <button type="button" class="tree-act" data-action="delete-node" data-node-id="${node.id}" title="删除该组件">×</button>
    </span>`;

  return `
    <div class="tree-node" role="none">
      <div class="tree-row ${selected ? 'is-selected' : ''} ${isPrimary ? 'is-primary' : ''} ${node.locked ? 'is-locked' : ''}"
           data-node-id="${node.id}" role="treeitem" tabindex="0"
           aria-selected="${selected ? 'true' : 'false'}"
           style="padding-left:${padLeft}px"
           title="${esc(node.name)}${node.locked ? '（锁定区域）' : ''}">
        ${chevron}
        <span class="type-ico type-${node.type}" aria-hidden="true">${meta.icon}</span>
        <span class="tree-label">${esc(node.name)}</span>
        ${node.locked ? '<span class="lock-mini" title="锁定区域：不能放入或移动">🔒</span>' : ''}
        <span class="layer-tag" title="从页面根开始数的层级">L${depth + 1}</span>
        ${actions}
      </div>
      ${container && !isCollapsed
        ? `<div class="tree-children" role="group" style="--tree-guide-left:${18 + depth * 16}px">${node.children.map((c) => treeNodeHtml(c, depth + 1)).join('')}</div>`
        : ''}
    </div>`;
}

function renderTree() {
  $('tree-scroll').innerHTML = treeNodeHtml(doc, 0);
}

/* ---------------- 渲染：画布 ---------------- */

function canvasLeafHtml(node) {
  switch (node.type) {
    case 'heading':
      return `<h3 class="sk-heading">${esc(node.text || node.name || '标题文字')}</h3>`;
    case 'text':
      return `<p class="sk-text">${esc(node.text || DEFAULT_CONTENT.text)}</p>`;
    case 'button':
      return `<span class="sk-btn sk-btn-${node.variant || 'primary'}">${esc(node.text || DEFAULT_CONTENT.button)}</span>`;
    case 'image':
      return `<div class="sk-image"><span class="sk-image-ico" aria-hidden="true">🖼️</span><span>${esc(node.text || DEFAULT_CONTENT.image)}</span></div>`;
    case 'box':
      return `<div class="sk-box">${esc(node.text || DEFAULT_CONTENT.box)}</div>`;
    case 'spacer': {
      const h = Number(node.height) || 48;
      return `<div class="sk-spacer" style="height:${h}px"><span>留白 ${h}px</span></div>`;
    }
    case 'divider':
      return '<div class="sk-divider" aria-hidden="true"></div>';
    default:
      return `<div class="sk-box">${esc(node.name)}</div>`;
  }
}

function canvasNodeHtml(node, level) {
  const selected = selection.includes(node.id);
  const selCls = selected ? ' is-selected' : '';
  const lockCls = node.locked ? ' is-locked' : '';

  if (node.type === ROOT_ID || node.type === 'root') {
    // 根节点本身就是纸张，直接渲染其子项
    return node.children.map((c) => canvasNodeHtml(c, level + 1)).join('');
  }

  if (node.type === 'group') {
    const body = node.children.length
      ? node.children.map((c) => canvasNodeHtml(c, level + 1)).join('')
      : '<div class="cv-empty">空分组：从左侧组件库点条目加入，或把组件拖到这里</div>';
    return `
      <div class="cv-card cv-group${selCls}${lockCls}" data-node-id="${node.id}" data-kind="group">
        <div class="cv-card-head">
          <span class="cv-group-name">
            <span class="cv-group-ico" aria-hidden="true">组</span>
            ${esc(node.name)}
            ${node.locked ? '<span class="lock-badge">🔒 锁定</span>' : ''}
          </span>
          <span class="cv-head-right">
            <span class="layer-chip" title="该分组在页面中的层级">第 ${level} 层</span>
            <span class="cv-card-actions">
              <button type="button" class="cv-act" data-action="add-child" data-node-id="${node.id}" title="在组内新建子分组">＋</button>
              <button type="button" class="cv-act" data-action="delete-node" data-node-id="${node.id}" title="删除分组">🗑</button>
            </span>
          </span>
        </div>
        <div class="cv-card-body" data-layout="${node.layout === 'row' ? 'row' : 'column'}">${body}</div>
      </div>`;
  }

  return `
    <div class="cv-block cv-${node.type}${selCls}${lockCls}" data-node-id="${node.id}" data-kind="${node.type}">
      ${canvasLeafHtml(node)}
      <span class="cv-block-actions">
        <button type="button" class="cv-act" data-action="delete-node" data-node-id="${node.id}" title="删除该组件">🗑</button>
      </span>
      ${node.locked ? '<span class="cv-lock-tag" title="锁定区域">🔒</span>' : ''}
    </div>`;
}

function renderCanvas() {
  $('canvas-paper').innerHTML = canvasNodeHtml(doc, 1);
  let total = 0;
  let groups = 0;
  let maxLevel = 1;
  walkAll(doc, (n, parent) => {
    total += 1;
    if (n.type === 'group') groups += 1;
  });
  const depthOf = (n) => pathOf(n.id).length;
  walkAll(doc, (n) => { maxLevel = Math.max(maxLevel, depthOf(n)); });
  $('canvas-meta').textContent = `共 ${total} 个节点 · ${groups} 个分组 · 最深 ${maxLevel} 层`;
}

/* ---------------- 渲染：属性面板 ---------------- */

function contentField(node) {
  if (node.type === 'heading') {
    return `<label class="field"><span>画布显示的标题文字</span>
      <input type="text" data-field="text" maxlength="60" value="${esc(node.text || '')}" placeholder="标题文字"></label>`;
  }
  if (node.type === 'text') {
    return `<label class="field"><span>画布显示的说明文字</span>
      <textarea data-field="text" rows="3" placeholder="说明文字">${esc(node.text || '')}</textarea></label>`;
  }
  if (node.type === 'button') {
    return `<label class="field"><span>按钮文字</span>
      <input type="text" data-field="text" maxlength="20" value="${esc(node.text || '')}"></label>
      <label class="field"><span>按钮样式</span>
      <select data-field="variant">
        <option value="primary" ${node.variant === 'primary' ? 'selected' : ''}>主按钮（实心）</option>
        <option value="outline" ${node.variant === 'outline' ? 'selected' : ''}>次按钮（描边）</option>
        <option value="ghost" ${node.variant === 'ghost' ? 'selected' : ''}>文字按钮</option>
      </select></label>`;
  }
  if (node.type === 'image') {
    return `<label class="field"><span>占位说明</span>
      <input type="text" data-field="text" maxlength="30" value="${esc(node.text || '')}"></label>`;
  }
  if (node.type === 'box') {
    return `<label class="field"><span>占位框文字</span>
      <input type="text" data-field="text" maxlength="30" value="${esc(node.text || '')}"></label>`;
  }
  return '';
}

function renderInspector() {
  const box = $('inspector');
  const ids = selection.filter((id) => findNode(id));

  if (!ids.length) {
    box.dataset.nodeId = '';
    box.innerHTML = `
      <div class="inspector-title">属性</div>
      <div class="inspector-empty">
        还没有选中组件。<br>
        · 点画布卡片或结构树行进行选中，两侧同步高亮<br>
        · <b>Ctrl / ⌘ + 点击</b>可多选（例如同时选两组）<br>
        · 选中后可用 <b>↑ ↓ ← →</b> 键盘移动
      </div>`;
    return;
  }

  if (ids.length > 1) {
    box.dataset.nodeId = ids[ids.length - 1];
    box.innerHTML = `
      <div class="inspector-title">已选 ${ids.length} 个组件（可整体拖动）</div>
      <ul class="multi-list">
        ${ids.map((id) => {
          const n = findNode(id);
          const m = TYPE_META[n.type] || TYPE_META.box;
          return `<li><span class="type-ico type-${n.type}">${m.icon}</span><span>${esc(n.name)}</span></li>`;
        }).join('')}
      </ul>
      <div class="insp-actions">
        <button type="button" class="btn btn-small" data-action="inspect-up">↑ 整体上移</button>
        <button type="button" class="btn btn-small" data-action="inspect-down">↓ 整体下移</button>
        <button type="button" class="btn btn-small" data-action="inspect-right">→ 降级</button>
        <button type="button" class="btn btn-small" data-action="inspect-left">← 升级</button>
        <button type="button" class="btn btn-small btn-danger" data-action="delete-selection">删除所选</button>
      </div>
      <p class="insp-hint">在任意一个选中项上按下并拖动，整组会一起移动并保持各自子项与顺序；Esc 可取消。</p>`;
    return;
  }

  const node = findNode(ids[0]);
  const path = pathOf(node.id);
  const container = isContainerNode(node);
  box.dataset.nodeId = node.id;
  box.innerHTML = `
    <div class="inspector-title">属性 · ${TYPE_META[node.type].label}</div>
    <div class="insp-path">
      ${path.map((n, i) => `
        <button type="button" class="path-crumb" data-action="select-node" data-node-id="${n.id}"
                title="在画布与树中选中「${esc(n.name)}」">${esc(n.name)}</button>
        ${i < path.length - 1 ? '<span class="path-sep">/</span>' : ''}`).join('')}
    </div>
    <label class="field"><span>结构名称（结构树与分组标题显示）</span>
      <input type="text" data-field="name" maxlength="40" value="${esc(node.name)}"></label>
    ${contentField(node)}
    ${node.type === 'spacer' ? `<label class="field"><span>留白高度（px，8–400）</span>
      <input type="number" min="8" max="400" step="4" data-field="height" value="${Number(node.height) || 48}"></label>` : ''}
    ${node.type !== 'root' ? `
      <label class="switch-field">
        <input type="checkbox" data-field="locked" ${node.locked ? 'checked' : ''}>
        <span>锁定区域（禁止拖入、移动与删除）</span>
      </label>` : ''}
    <div class="insp-actions">
      ${node.type === 'group' ? `<button type="button" class="btn btn-small" data-action="add-child" data-node-id="${node.id}">＋ 子分组</button>` : ''}
      <button type="button" class="btn btn-small" data-action="inspect-up" title="同级上移 (↑)">↑ 上移</button>
      <button type="button" class="btn btn-small" data-action="inspect-down" title="同级下移 (↓)">↓ 下移</button>
      <button type="button" class="btn btn-small" data-action="inspect-right" title="嵌入上一个同级分组 (→)">→ 降级</button>
      <button type="button" class="btn btn-small" data-action="inspect-left" title="移出到父级之后 (←)">← 升级</button>
      ${node.id !== ROOT_ID ? `<button type="button" class="btn btn-small btn-danger" data-action="delete-node" data-node-id="${node.id}">删除</button>` : ''}
    </div>
    <p class="insp-hint">快捷键：↑/↓ 同级移动 · → 嵌入上一分组 · ← 移出层级 · Delete 删除 · Ctrl/⌘+Z 撤销</p>`;
}

function renderStatus() {
  const ids = selection.filter((id) => findNode(id));
  const sel = $('status-selection');
  if (!ids.length) {
    sel.textContent = '未选中组件';
  } else if (ids.length === 1) {
    const n = findNode(ids[0]);
    sel.innerHTML = `选中：<b>${esc(n.name)}</b> · ${TYPE_META[n.type].label} · 第 ${pathOf(n.id).length} 层`;
  } else {
    sel.textContent = `已选 ${ids.length} 个：${ids.map((id) => findNode(id).name).join('、')}`;
  }
  $('btn-undo').disabled = undoStack.length === 0;
  $('btn-redo').disabled = redoStack.length === 0;
}

function renderAll() {
  renderTree();
  renderCanvas();
  renderInspector();
  renderStatus();
}

/* ---------------- 选择与结构操作 ---------------- */

function selectOnly(id) {
  if (!findNode(id)) return;
  selection = [id];
  renderAll();
  resetStatusHint();
}

function toggleSelection(id) {
  if (!findNode(id)) return;
  const i = selection.indexOf(id);
  if (i >= 0) selection.splice(i, 1);
  else selection.push(id);
  renderAll();
  resetStatusHint();
}

function clearSelection() {
  if (!selection.length) return;
  selection = [];
  renderAll();
  resetStatusHint();
}

function toggleCollapsed(id) {
  if (!findNode(id)) return;
  if (collapsed[id]) delete collapsed[id];
  else collapsed[id] = true;
  renderTree();
  persist();
}

function addGroupChild(parentId) {
  const parent = findNode(parentId);
  if (!parent || !isContainerNode(parent)) {
    showToast('只有分组可以包含子分组', 'error');
    return;
  }
  if (parent.locked) {
    showToast(`「${parent.name}」是锁定区域，不能添加子项`, 'error');
    return;
  }
  const node = makeNode('group');
  commit('新建分组', () => {
    parent.children.push(node);
    collapsed[parent.id] = false;
    selection = [node.id];
  });
}

/** 组件库点击 / 顶部新建分组：按当前选中项决定落点 */
function addFromPaletteClick(type) {
  const primary = selection[selection.length - 1];
  if (!primary) {
    commitAddPalette(type, ROOT_ID, 'inside');
    return;
  }
  const node = findNode(primary);
  if (!node) { commitAddPalette(type, ROOT_ID, 'inside'); return; }
  if (isContainerNode(node)) commitAddPalette(type, node.id, 'inside');
  else commitAddPalette(type, node.id, 'after');
}

function commitAddPalette(type, targetId, position) {
  if (!TYPE_META[type]) return;
  const target = findNode(targetId);
  if (!target) { showToast('落点不存在，添加取消', 'error'); return; }
  const check = evaluateTarget(targetId, position, { paletteType: type });
  if (!check.ok) { showToast(check.reason, 'error'); return; }
  const node = makeNode(type);
  commit(`添加${TYPE_META[type].label}`, () => {
    insertNodeAt(node, targetId, position);
    if (position === 'inside' && isContainerNode(target)) collapsed[target.id] = false;
    selection = [node.id];
  });
  showToast(`已添加${TYPE_META[type].label}：${check.label}`, 'success');
}

function insertNodeAt(node, targetId, position) {
  const target = findNode(targetId);
  if (position === 'inside') {
    target.children.push(node);
    return;
  }
  const parent = findParent(targetId);
  const idx = parent.children.indexOf(target);
  parent.children.splice(position === 'before' ? idx : idx + 1, 0, node);
}

function deleteNodesByIds(ids) {
  const realIds = ids.filter((id) => id !== ROOT_ID && findNode(id));
  if (!realIds.length) return;
  const lockedId = realIds.find((id) => findNode(id).locked);
  if (lockedId) {
    showToast(`「${findNode(lockedId).name}」是锁定区域，请先在属性面板解除锁定`, 'error');
    return;
  }
  const top = topmostIds(realIds);
  const parentId = findParent(top[0]) ? findParent(top[0]).id : ROOT_ID;
  commit(top.length > 1 ? `删除 ${top.length} 个组件` : `删除「${findNode(top[0]).name}」`, () => {
    top.forEach((id) => {
      const p = findParent(id);
      const i = p.children.findIndex((c) => c.id === id);
      if (i >= 0) p.children.splice(i, 1);
    });
    selection = [parentId].filter((id) => findNode(id));
  });
  showToast(`已删除 ${top.length} 个组件（Ctrl/⌘+Z 可撤销）`, 'success');
}

function deleteSelection() {
  deleteNodesByIds(selection.slice());
}

function toggleLock(id) {
  const node = findNode(id);
  if (!node || node.type === ROOT_ID) return;
  commit(node.locked ? '解除锁定' : '锁定区域', () => { node.locked = !node.locked; });
}

/* ---------------- 移动：核心结构算法 ---------------- */

/**
 * 把一组节点移动到目标的 before / inside / after。
 * 先整体摘除（保持原始相对顺序），再按落点插入；批量移动顺序不变。
 */
function moveNodesInDoc(ids, targetId, position) {
  const ordered = ids.filter((id) => findNode(id));
  const removed = [];
  ordered.forEach((id) => {
    const node = findNode(id);
    const parent = findParent(id);
    const idx = parent.children.indexOf(node);
    if (idx >= 0) parent.children.splice(idx, 1);
    removed.push(node);
  });

  const target = findNode(targetId);
  if (position === 'inside') {
    target.children.push(...removed);
    return;
  }
  const parent = findParent(targetId);
  const idx = parent.children.indexOf(target);
  parent.children.splice(position === 'before' ? idx : idx + 1, 0, ...removed);
}

/** 落点校验：返回 { ok, reason, label, layer, pathText } */
function evaluateTarget(targetId, position, opts = {}) {
  const target = findNode(targetId);
  const fail = (reason) => ({ ok: false, targetId, position, reason });

  if (!target) return fail('目标位置不存在');
  if (target.locked) {
    return fail(`「${target.name}」是锁定区域，不能放入或移动到这里`);
  }

  if (opts.draggedIds) {
    for (const id of opts.draggedIds) {
      const n = findNode(id);
      if (n && n.locked) return fail(`组件「${n.name}」已锁定，不能移动（可先在属性面板解锁）`);
    }
    if (opts.draggedIds.includes(targetId)) {
      return fail('不能把组件放到它自己身上');
    }
    for (const did of opts.draggedIds) {
      if (isAncestor(did, targetId)) {
        const d = findNode(did);
        return fail(`不能把「${d.name}」拖进它自己的子分组「${target.name}」（层级不能成环）`);
      }
    }
  }

  if (position === 'inside' && !isContainerNode(target)) {
    return fail(`「${target.name}」是${TYPE_META[target.type].label}条目，不是分组，不能容纳子项；请选择它的前面或后面`);
  }
  if (targetId === ROOT_ID && position !== 'inside') {
    return fail(`「${target.name}」是页面根节点，只能把组件放入它内部`);
  }

  const path = pathOf(targetId);
  const layer = position === 'inside' ? path.length + 1 : path.length;
  const pathText = path.map((n) => n.name).join(' / ');
  const place = position === 'inside'
    ? `放入「${target.name}」组内`
    : position === 'before' ? `放到「${target.name}」前面` : `放到「${target.name}」后面`;
  const zoneText = position === 'inside' ? '组内' : position === 'before' ? '组前' : '组后';
  return {
    ok: true, targetId, position,
    pathText, layer, zoneText,
    label: `${place} · 第 ${layer} 层（${zoneText}）`,
  };
}

function commitMove(ids, targetId, position) {
  const set = topmostIds(ids);
  if (!set.length) return;
  const check = evaluateTarget(targetId, position, { draggedIds: set });
  if (!check.ok) { showToast(check.reason, 'error'); return; }
  commit(set.length > 1 ? `同时移动 ${set.length} 个分组` : `移动「${findNode(set[0]).name}」`, () => {
    moveNodesInDoc(set, targetId, position);
    if (position === 'inside') {
      const t = findNode(targetId);
      if (t && isContainerNode(t)) collapsed[t.id] = false;
    }
    selection = set.slice();
  });
  showToast(`已移动：${check.label}`, 'success');
}

/* ---------------- 键盘移动 ---------------- */

function nudgeBlock(ids, dir) {
  const groups = new Map();
  ids.forEach((id) => {
    const n = findNode(id);
    if (!n || id === ROOT_ID) return;
    const p = findParent(id);
    if (!groups.has(p.id)) groups.set(p.id, { parent: p, ids: [] });
    groups.get(p.id).ids.push(id);
  });
  let moved = 0;
  let boundaryReason = '';
  groups.forEach((g) => {
    const arr = g.parent.children;
    const set = new Set(g.ids);
    const ordered = g.ids
      .map((id) => ({ id, idx: arr.findIndex((c) => c.id === id) }))
      .filter((x) => x.idx >= 0)
      .sort((a, b) => (dir === -1 ? a.idx - b.idx : b.idx - a.idx));

    ordered.forEach(({ id }) => {
      const i = arr.findIndex((c) => c.id === id);
      if (dir === -1) {
        if (i <= 0) { boundaryReason = `「${findNode(id).name}」已经在同级最前面`; return; }
        if (set.has(arr[i - 1].id)) return; // 与相邻选中项一起移动
        [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        moved += 1;
      } else {
        if (i >= arr.length - 1) { boundaryReason = `「${findNode(id).name}」已经在同级最后面`; return; }
        if (set.has(arr[i + 1].id)) return;
        [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
        moved += 1;
      }
    });
  });
  return { moved, reason: boundaryReason };
}

function indentPrimary(id) {
  const node = findNode(id);
  if (!node || id === ROOT_ID) return { moved: false, reason: '页面根节点不能降级' };
  const parent = findParent(id);
  const i = parent.children.indexOf(node);
  const prev = parent.children[i - 1];
  if (!prev) return { moved: false, reason: '前面没有同级分组，无法嵌入（可先用「＋ 子分组」建一个）' };
  if (prev.locked) return { moved: false, reason: `上一个分组「${prev.name}」是锁定区域，不能嵌入` };
  if (!isContainerNode(prev)) {
    return { moved: false, reason: `上一个同级「${prev.name}」是${TYPE_META[prev.type].label}条目，不是分组，不能容纳子项` };
  }
  parent.children.splice(i, 1);
  prev.children.push(node);
  collapsed[prev.id] = false;
  return { moved: 1 };
}

function outdentPrimary(id) {
  const node = findNode(id);
  if (!node || id === ROOT_ID) return { moved: false, reason: '页面根节点不能升级' };
  const parent = findParent(id);
  if (parent.id === ROOT_ID) return { moved: false, reason: `「${node.name}」已经是顶层组件，无法继续升级` };
  const gp = findParent(parent.id);
  const i = parent.children.indexOf(node);
  parent.children.splice(i, 1);
  const pi = gp.children.indexOf(parent);
  gp.children.splice(pi + 1, 0, node);
  return { moved: 1 };
}

function runKeyMove(key) {
  const liveIds = selection.filter((id) => findNode(id));
  if (!liveIds.length) { setStatusHint('请先在画布或结构树中选中一个组件', 'error'); return; }
  const blockIds = topmostIds(liveIds);
  const primary = selection[selection.length - 1];
  const labelMap = {
    ArrowUp: '键盘上移', ArrowDown: '键盘下移',
    ArrowRight: '键盘降级（嵌入上一分组）', ArrowLeft: '键盘升级（移出层级）',
  };

  undoStack.push({ label: labelMap[key] || '键盘移动', state: snapshot() });
  redoStack.length = 0;
  let result;
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    result = nudgeBlock(blockIds, key === 'ArrowUp' ? -1 : 1);
  } else if (key === 'ArrowRight') {
    result = indentPrimary(primary);
  } else {
    result = outdentPrimary(primary);
  }

  if (!result.moved) {
    undoStack.pop();
    setStatusHint(result.reason || '这个方向不能移动', 'error');
    return;
  }
  selection = blockIds.slice();
  renderAll();
  persist();
  setStatusHint(`已${labelMap[key]}（一步操作，Ctrl/⌘+Z 可撤销）`, 'active');
  setTimeout(resetStatusHint, 1800);
}

/* ---------------- 指针拖放控制器（自定义 Pointer Events） ---------------- */

const DnD = {
  pending: false,   // 按下未达阈值
  active: false,    // 已进入拖动
  cancelled: false,
  source: null,     // { kind:'node', ids:[] } | { kind:'palette', type }
  x: 0, y: 0, startX: 0, startY: 0,
  raf: 0,
  hint: null,
};

function ghostEl() { return $('drag-ghost'); }

function startDrag() {
  DnD.active = true;
  document.body.classList.add('is-dragging');
  const ghost = ghostEl();
  ghost.hidden = false;
  if (DnD.source.kind === 'node') {
    const names = DnD.source.ids.map((id) => findNode(id) && findNode(id).name).filter(Boolean);
    $('ghost-title').textContent = names.length > 1 ? `同时移动 ${names.length} 个组件` : `移动「${names[0] || ''}」`;
    $('ghost-names').textContent = names.length > 1 ? names.join('、') : '保持各自子项与顺序';
  } else {
    const m = TYPE_META[DnD.source.type];
    $('ghost-title').textContent = `添加${m.label}`;
    $('ghost-names').textContent = m.hint;
  }
  updateHint();
  positionGhost();
}

function positionGhost() {
  const ghost = ghostEl();
  ghost.style.transform = `translate(${DnD.x + 16}px, ${DnD.y + 16}px)`;
}

/** 根据指针坐标计算落点；返回 { targetId, position, view } 或 null */
function computeHint(x, y) {
  const el = document.elementFromPoint(x, y);
  let nodeEl = el && el.closest ? el.closest('[data-node-id]') : null;

  // 指针恰好压在节点内的动作按钮 / 折叠箭头上时，命中表面应回到整行 / 整张卡片
  if (nodeEl && nodeEl.tagName === 'BUTTON') {
    nodeEl = nodeEl.closest('.tree-row[data-node-id], .cv-card[data-node-id], .cv-block[data-node-id]') || nodeEl;
  }

  if (nodeEl && document.getElementById('app').contains(nodeEl)) {
    const view = nodeEl.closest('#tree-scroll') ? 'tree'
      : nodeEl.closest('#canvas-paper') ? 'canvas' : null;
    if (view) {
      const id = nodeEl.dataset.nodeId;
      const node = findNode(id);
      const rect = nodeEl.getBoundingClientRect();
      let position;

      if (view === 'tree') {
        // 树行是单行高度：上 1/3 组前，中 1/3 组内，下 1/3 组后
        const r = (y - rect.top) / Math.max(1, rect.height);
        if (isContainerNode(node)) {
          position = r < 0.34 ? 'before' : r > 0.66 ? 'after' : 'inside';
        } else {
          position = r < 0.5 ? 'before' : 'after';
        }
      } else {
        // 画布：分组卡片较高，优先用分组自己的标题栏做三分区；
        // 落在卡片主体的空白/内边距上视为“组内”；落在子卡片上时 closest 已命中子节点。
        if (isContainerNode(node) && id !== ROOT_ID) {
          const head = nodeEl.querySelector(':scope > .cv-card-head');
          if (head) {
            const hr = head.getBoundingClientRect();
            if (y >= hr.top && y <= hr.bottom) {
              const r = (y - hr.top) / Math.max(1, hr.height);
              position = r < 0.3 ? 'before' : r > 0.7 ? 'after' : 'inside';
            } else {
              position = 'inside';
            }
          } else {
            position = 'inside';
          }
        } else if (id === ROOT_ID) {
          position = 'inside';
        } else {
          const r = (y - rect.top) / Math.max(1, rect.height);
          position = r < 0.5 ? 'before' : 'after';
        }
      }
      return { targetId: id, position, view };
    }
  }

  // 落在两个视图的空白区域：视为根容器内部（追加到末尾）
  if (el && el.closest && (el.closest('#canvas-scroll') || el.closest('#tree-scroll'))) {
    return { targetId: ROOT_ID, position: 'inside', view: el.closest('#tree-scroll') ? 'tree' : 'canvas' };
  }
  return null;
}

function clearHintMarks() {
  document.querySelectorAll('.hint-before,.hint-after,.hint-inside,.hint-invalid').forEach((el) => {
    el.classList.remove('hint-before', 'hint-after', 'hint-inside', 'hint-invalid');
    delete el.dataset.hintText;
  });
}

function paintHint(hint) {
  clearHintMarks();
  if (!hint) return;
  // 只在画布与结构树的节点表面上画标记，避免落到属性面板的按钮上
  const selector =
    `#tree-scroll .tree-row[data-node-id="${hint.targetId}"],` +
    `#canvas-paper .cv-card[data-node-id="${hint.targetId}"],` +
    `#canvas-paper .cv-block[data-node-id="${hint.targetId}"],` +
    `#canvas-paper[data-node-id="${hint.targetId}"]`;
  document.querySelectorAll(selector).forEach((el) => {
    el.classList.add(hint.ok ? `hint-${hint.position}` : 'hint-invalid');
    el.dataset.hintText = hint.ok ? hint.label : (hint.reason || '不可放置');
  });
}

function updateHint() {
  let raw = computeHint(DnD.x, DnD.y);
  let hint = null;
  if (raw) {
    if (DnD.source.kind === 'node') {
      hint = evaluateTarget(raw.targetId, raw.position, { draggedIds: DnD.source.ids });
    } else {
      hint = evaluateTarget(raw.targetId, raw.position, { paletteType: DnD.source.type });
    }
    hint.view = raw.view;
  }
  DnD.hint = hint;
  paintHint(hint);

  const gh = $('ghost-hint');
  if (!hint) {
    gh.className = 'ghost-hint is-idle';
    gh.textContent = '移动中：把指针移到画布或结构树的节点上';
    setStatusHint('拖动中：请移到画布或结构树的落点；Esc 取消', 'active');
  } else if (hint.ok) {
    gh.className = 'ghost-hint';
    gh.textContent = `✓ ${hint.label}`;
    setStatusHint(`拖动中：${hint.label}`, 'active');
  } else {
    gh.className = 'ghost-hint is-invalid';
    gh.textContent = `✕ ${hint.reason}`;
    setStatusHint(`无法放置：${hint.reason}`, 'error');
  }
}

function teardownDragVisuals() {
  document.body.classList.remove('is-dragging');
  ghostEl().hidden = true;
  clearHintMarks();
  if (DnD.raf) { cancelAnimationFrame(DnD.raf); DnD.raf = 0; }
}

function resetDnD() {
  DnD.pending = false;
  DnD.active = false;
  DnD.cancelled = false;
  DnD.source = null;
  DnD.hint = null;
  DnD.raf = 0;
}

/** 拖动结束后的那一次 click 是拖放的副产品，吞掉它，避免误触发选中/添加 */
function armClickSuppress() {
  const blocker = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
  document.addEventListener('click', blocker, true);
  setTimeout(() => document.removeEventListener('click', blocker, true), 450);
}

function cancelDrag() {
  if (!DnD.pending) return;
  teardownDragVisuals();
  resetDnD();
  armClickSuppress();
  setStatusHint('已取消拖放：画布与结构树均保持拖动前的状态', 'normal');
  showToast('已取消拖放，两个视图都回到原状态', 'info', 2200);
  setTimeout(resetStatusHint, 2200);
}

function onPointerDown(e) {
  if (DnD.pending) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const target = e.target;
  if (!target || !target.closest) return;
  // 动作按钮、输入控件、弹窗内不发起拖动
  if (target.closest('button[data-action], input, textarea, select, a, .modal-overlay')) return;

  const tile = target.closest('[data-palette-type]');
  const nodeEl = target.closest('[data-node-id]');

  let source = null;
  if (tile) {
    source = { kind: 'palette', type: tile.dataset.paletteType };
  } else if (nodeEl && $('app').contains(nodeEl)) {
    const id = nodeEl.dataset.nodeId;
    if (id === ROOT_ID) return; // 根纸张本身不可拖动
    if (!findNode(id)) return;
    if (selection.includes(id) && selection.length > 1) {
      source = { kind: 'node', ids: topmostIds(selection.slice()) };
    } else {
      source = { kind: 'node', ids: [id] };
    }
  } else {
    return;
  }

  DnD.pending = true;
  DnD.active = false;
  DnD.cancelled = false;
  DnD.source = source;
  DnD.startX = DnD.x = e.clientX;
  DnD.startY = DnD.y = e.clientY;
  DnD.hint = null;
}

function onPointerMove(e) {
  if (!DnD.pending) return;
  DnD.x = e.clientX;
  DnD.y = e.clientY;
  if (!DnD.active) {
    if (Math.hypot(e.clientX - DnD.startX, e.clientY - DnD.startY) < DRAG_THRESHOLD) return;
    startDrag();
  }
  if (DnD.active && !DnD.raf) {
    DnD.raf = requestAnimationFrame(() => {
      DnD.raf = 0;
      updateHint();
      positionGhost();
    });
  }
}

function onPointerUp() {
  if (!DnD.pending) return;
  const wasActive = DnD.active;
  const hint = DnD.hint;
  const source = DnD.source;
  teardownDragVisuals();
  resetDnD();
  if (wasActive) armClickSuppress();

  if (!wasActive) return; // 只是一次点击，交给 click 路由
  if (hint && hint.ok) {
    if (source.kind === 'node') commitMove(source.ids, hint.targetId, hint.position);
    else commitAddPalette(source.type, hint.targetId, hint.position);
    resetStatusHint();
  } else if (hint && !hint.ok) {
    showToast(hint.reason, 'error', 4200);
    setStatusHint(`无法放置：${hint.reason}`, 'error');
    setTimeout(resetStatusHint, 2600);
  } else {
    setStatusHint('已取消：落点在画布与结构树之外，结构未改动', 'normal');
    setTimeout(resetStatusHint, 2000);
  }
}

function onPointerCancel() {
  if (DnD.pending) cancelDrag();
}

/* ---------------- 点击 / 变更 / 键盘路由 ---------------- */

function handleAction(btn) {
  const action = btn.dataset.action;
  const id = btn.dataset.nodeId || (btn.closest('[data-node-id]') && btn.closest('[data-node-id]').dataset.nodeId);
  switch (action) {
    case 'toggle-collapse': toggleCollapsed(id); break;
    case 'add-child': addGroupChild(id); break;
    case 'delete-node': deleteNodesByIds([id]); break;
    case 'delete-selection': deleteSelection(); break;
    case 'lock-toggle': toggleLock(id); break;
    case 'select-node': selectOnly(id); break;
    case 'inspect-up': runKeyMove('ArrowUp'); break;
    case 'inspect-down': runKeyMove('ArrowDown'); break;
    case 'inspect-right': runKeyMove('ArrowRight'); break;
    case 'inspect-left': runKeyMove('ArrowLeft'); break;
    default: break;
  }
}

function onDocumentClick(e) {
  const actionBtn = e.target.closest && e.target.closest('button[data-action]');
  if (actionBtn) { handleAction(actionBtn); return; }

  // 属性面板里的输入框 / 复选框 / 下拉不参与画布选中路由，
  // 否则一次点击会触发整面板重渲染，导致输入失焦、勾选被还原
  if (e.target.closest && e.target.closest('#inspector')) return;

  const tile = e.target.closest && e.target.closest('[data-palette-type]');
  if (tile) { addFromPaletteClick(tile.dataset.paletteType); return; }

  const nodeEl = e.target.closest && e.target.closest('[data-node-id]');
  if (nodeEl && $('app').contains(nodeEl)) {
    const id = nodeEl.dataset.nodeId;
    if (e.ctrlKey || e.metaKey) toggleSelection(id);
    else selectOnly(id);
    return;
  }

  if (e.target.closest && (e.target.closest('#canvas-scroll') || e.target.closest('#tree-scroll'))) {
    clearSelection();
  }
}

function onDocumentChange(e) {
  const fieldEl = e.target.closest && e.target.closest('#inspector [data-field]');
  if (!fieldEl) return;
  const id = $('inspector').dataset.nodeId;
  const node = id && findNode(id);
  if (!node) return;
  const field = fieldEl.dataset.field;

  if (field === 'locked') {
    commit('锁定设置', () => { node.locked = !!fieldEl.checked; });
    return;
  }
  if (field === 'variant') {
    if (node.type === 'button' && fieldEl.value !== node.variant) {
      commit('切换按钮样式', () => { node.variant = fieldEl.value; });
    }
    return;
  }
  const value = fieldEl.value;
  if (field === 'name') {
    const next = value.trim();
    if (next && next !== node.name) commit('重命名', () => { node.name = next; });
  } else if (field === 'text') {
    if (value !== (node.text || '')) commit('编辑内容', () => { node.text = value; });
  } else if (field === 'height') {
    const h = Math.max(8, Math.min(400, Number(value) || 48));
    if (h !== (Number(node.height) || 48)) commit('调整留白高度', () => { node.height = h; });
  }
}

let helpOpen = false;
function openHelp() {
  helpOpen = true;
  $('help-modal').classList.add('open');
  $('help-close').focus();
}
function closeHelp() {
  helpOpen = false;
  $('help-modal').classList.remove('open');
}

function onKeyDown(e) {
  if (DnD.pending) {
    if (e.key === 'Escape') { e.preventDefault(); cancelDrag(); }
    return;
  }
  if (helpOpen) {
    if (e.key === 'Escape') { e.preventDefault(); closeHelp(); }
    return;
  }
  const target = e.target;
  const typing = target && (
    target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' || target.isContentEditable
  );
  const mod = e.ctrlKey || e.metaKey;

  if (mod && (e.key === 'z' || e.key === 'Z')) {
    if (typing) return; // 输入框内保留原生文本撤销
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if (mod && (e.key === 'y' || e.key === 'Y')) {
    if (typing) return;
    e.preventDefault(); redo();
    return;
  }
  if (typing) return;

  if (e.key === 'Escape') { clearSelection(); return; }
  if (!selection.length) return;

  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    deleteSelection();
    return;
  }
  if (e.key && e.key.startsWith('Arrow')) {
    e.preventDefault();
    runKeyMove(e.key);
  }
}

/* ---------------- 全局文件拖入导入 ---------------- */

function eventHasJsonFile(e) {
  const types = e.dataTransfer && e.dataTransfer.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

function bindFileDrop() {
  let depth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!eventHasJsonFile(e)) return;
    e.preventDefault();
    depth += 1;
    document.body.classList.add('file-dragging');
  });
  window.addEventListener('dragover', (e) => {
    if (eventHasJsonFile(e)) e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) document.body.classList.remove('file-dragging');
  });
  window.addEventListener('drop', (e) => {
    if (!eventHasJsonFile(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('file-dragging');
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) importFile(file);
  });
}

/* ---------------- 事件绑定与启动 ---------------- */

function bindEvents() {
  document.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('change', onDocumentChange);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('blur', () => { if (DnD.pending) cancelDrag(); });

  $('btn-add-group').addEventListener('click', () => addFromPaletteClick('group'));
  $('btn-undo').addEventListener('click', undo);
  $('btn-redo').addEventListener('click', redo);
  $('btn-export').addEventListener('click', exportJSON);
  $('btn-import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importFile(file);
    e.target.value = '';
  });
  $('btn-reset').addEventListener('click', resetToSeed);
  $('btn-help').addEventListener('click', openHelp);
  $('help-close').addEventListener('click', closeHelp);
  $('help-ok').addEventListener('click', closeHelp);
  $('help-modal').addEventListener('click', (e) => { if (e.target === $('help-modal')) closeHelp(); });

  $('btn-expand-all').addEventListener('click', () => {
    collapsed = Object.create(null);
    renderTree();
    persist();
  });
  $('btn-collapse-all').addEventListener('click', () => {
    const next = Object.create(null);
    walkAll(doc, (n) => { if (isContainerNode(n)) next[n.id] = true; });
    collapsed = next;
    renderTree();
    persist();
  });

  bindFileDrop();
}

function init() {
  const restored = loadPersisted();
  if (restored) {
    doc = restored.doc;
    selection = restored.selection;
    collapsed = restored.collapsed;
  }
  renderPalette();
  bindEvents();
  renderAll();
  persist();

  // 便于自动化自检与高级用户在控制台核验状态
  window.__skeleton = {
    state() {
      return {
        doc: JSON.parse(JSON.stringify(doc)),
        selection: selection.slice(),
        collapsed: { ...collapsed },
        undoDepth: undoStack.length,
        redoDepth: redoStack.length,
      };
    },
    resetSeed() { resetToSeed(); },
    select(ids) { selection = (Array.isArray(ids) ? ids : [ids]).filter((id) => findNode(id)); renderAll(); persist(); },
    move(ids, targetId, position) { commitMove(Array.isArray(ids) ? ids : [ids], targetId, position); },
    add(type, targetId, position) { commitAddPalette(type, targetId || ROOT_ID, position || 'inside'); },
    key(key) { runKeyMove(key); },
    undo, redo,
    exportText: buildExportJSON,
    importText: importFromText,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
