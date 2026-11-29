import { EditorModel } from './model.js';
import { LAYOUTS, WORDS } from './keyboards.js';

const model = new EditorModel();
let currentLayout = 0;
let pendingBatch = null; // { mark, name }
let composing = false;

const $ = (id) => document.getElementById(id);
const display = $('display');
const input = $('hidden-input');
const compIndicator = $('composition-indicator');
const clusterInfo = $('cluster-info');
const keyboardEl = $('keyboard');
const layoutTabs = $('layout-tabs');
const wordsEl = $('words');
const batchPanel = $('batch-panel');
const batchList = $('batch-list');
const batchTitle = $('batch-title');
const statusEl = $('status');
const verifyResult = $('verify-result');
const exportBox = $('export-box');
const importBox = $('import-box');

function keepFocus() {
  input.focus({ preventScroll: true });
}

function flash(msg) {
  statusEl.textContent = msg;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => { statusEl.textContent = ''; }, 2500);
}

// ---------- 渲染 ----------

function renderDisplay() {
  const clusters = model.clusters;
  display.textContent = '';
  const s = model.selStart, e = model.selEnd;
  for (let i = 0; i <= clusters.length; i++) {
    if (i === model.head) {
      const caret = document.createElement('span');
      caret.className = 'caret';
      display.appendChild(caret);
    }
    if (i < clusters.length) {
      const span = document.createElement('span');
      span.className = 'cluster' + (i >= s && i < e ? ' sel' : '');
      span.textContent = clusters[i]; // 空格原样渲染,靠 CSS pre-wrap 保留
      span.dataset.index = i;
      span.title = [...clusters[i]].map((ch) => 'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' ');
      display.appendChild(span);
    }
  }
}

function renderClusterInfo() {
  const clusters = model.clusters;
  const before = model.head > 0 ? clusters[model.head - 1] : null;
  const after = model.head < clusters.length ? clusters[model.head] : null;
  const fmt = (c) => (c === null ? '—' : c === ' ' ? '(空格)' : c);
  clusterInfo.textContent =
    `当前字组: ${fmt(before)} | 光标 ${model.head}/${clusters.length}` +
    (model.hasSelection() ? ` | 已选 ${model.selEnd - model.selStart} 组` : '') +
    (after !== null ? ` | 下一组: ${fmt(after)}` : '');
}

function renderKeyboard() {
  keyboardEl.textContent = '';
  for (const row of LAYOUTS[currentLayout].rows) {
    const rowEl = document.createElement('div');
    rowEl.className = 'krow';
    for (const key of row) {
      const k = typeof key === 'string' ? { label: key, insert: key, mode: 'insert' } : key;
      const btn = document.createElement('button');
      btn.className = 'key' + (k.mode === 'attach' ? ' attach' : '');
      btn.textContent = k.label;
      btn.title = (k.name || '') + (k.mode === 'attach' ? '(有选区时点击进入批量预览)' : '');
      btn.addEventListener('mousedown', (ev) => ev.preventDefault()); // 不抢焦点
      btn.addEventListener('click', () => onKey(k));
      rowEl.appendChild(btn);
    }
    keyboardEl.appendChild(rowEl);
  }
  for (const [i, tab] of [...layoutTabs.children].entries()) {
    tab.classList.toggle('active', i === currentLayout);
  }
}

function renderBatchPanel() {
  if (!pendingBatch) {
    batchPanel.hidden = true;
    return;
  }
  batchPanel.hidden = false;
  const items = model.previewBatch(pendingBatch.mark);
  const okCount = items.filter((it) => it.ok).length;
  batchTitle.textContent = `批量附加「${pendingBatch.name}」:可处理 ${okCount}/${items.length} 组`;
  batchList.textContent = '';
  for (const it of items) {
    const li = document.createElement('li');
    li.className = it.ok ? 'ok' : 'skip';
    li.textContent = it.ok
      ? `#${it.index} 「${it.cluster}」→「${it.cluster + pendingBatch.mark}」`
      : `#${it.index} 「${it.cluster === ' ' ? '空格' : it.cluster}」${it.reason}`;
    batchList.appendChild(li);
  }
  $('batch-confirm').disabled = okCount === 0;
}

function render() {
  renderDisplay();
  renderClusterInfo();
  renderBatchPanel();
  $('undo-btn').disabled = !model.undoStack.length;
  $('redo-btn').disabled = !model.redoStack.length;
}

// ---------- 键盘与词库 ----------

function onKey(k) {
  if (k.mode === 'attach') {
    if (model.hasSelection()) {
      pendingBatch = { mark: k.insert, name: k.name || k.label };
    } else {
      const r = model.attachMark(k.insert);
      if (!r.ok) flash(r.reason);
    }
  } else {
    model.insertText(k.insert);
  }
  render();
  keepFocus();
}

function buildLayoutTabs() {
  LAYOUTS.forEach((layout, i) => {
    const btn = document.createElement('button');
    btn.textContent = layout.name;
    // 切换布局只换键盘,不动焦点与光标
    btn.addEventListener('mousedown', (ev) => ev.preventDefault());
    btn.addEventListener('click', () => {
      currentLayout = i;
      renderKeyboard();
      keepFocus();
    });
    layoutTabs.appendChild(btn);
  });
}

function buildWords() {
  for (const w of WORDS) {
    const btn = document.createElement('button');
    btn.className = 'word';
    btn.textContent = w.text;
    btn.title = w.note;
    btn.addEventListener('mousedown', (ev) => ev.preventDefault());
    btn.addEventListener('click', () => {
      model.insertText(w.text);
      render();
      keepFocus();
    });
    wordsEl.appendChild(btn);
  }
}

// ---------- 物理键盘 / 输入法 ----------

input.addEventListener('compositionstart', () => {
  composing = true;
});

input.addEventListener('compositionupdate', () => {
  compIndicator.textContent = `组合中: ${input.value}`;
});

input.addEventListener('compositionend', () => {
  // 组合结束后才一次性插入,避免过程中重复上屏
  composing = false;
  compIndicator.textContent = '';
  const v = input.value;
  input.value = '';
  if (v) {
    model.insertText(v);
    render();
  }
});

input.addEventListener('input', (e) => {
  if (composing || e.isComposing) return; // 组合过程不更新预览
  const v = input.value;
  input.value = '';
  if (v) {
    model.insertText(v);
    render();
  }
});

input.addEventListener('keydown', (e) => {
  if (composing || e.isComposing) return; // 组合期间的按键交给输入法
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) model.redo(); else model.undo();
    render();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    model.redo();
    render();
    return;
  }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    model.selectAll();
    render();
    return;
  }
  switch (e.key) {
    case 'ArrowLeft': e.preventDefault(); model.move(-1, e.shiftKey); render(); break;
    case 'ArrowRight': e.preventDefault(); model.move(1, e.shiftKey); render(); break;
    case 'Home': e.preventDefault(); model.moveHome(e.shiftKey); render(); break;
    case 'End': e.preventDefault(); model.moveEnd(e.shiftKey); render(); break;
    case 'Backspace': e.preventDefault(); model.backspace(); render(); break;
    case 'Delete': e.preventDefault(); model.deleteForward(); render(); break;
    case 'Enter': e.preventDefault(); model.insertText(' '); render(); break;
  }
});

// 点击显示区定位光标;Shift+点击扩展选区
display.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const target = e.target.closest('.cluster');
  const clusters = model.clusters;
  let pos;
  if (target) {
    pos = Number(target.dataset.index) + 1; // 点到该字组之后
  } else {
    pos = clusters.length;
  }
  if (e.shiftKey) {
    model.head = pos;
  } else {
    model.head = model.anchor = pos;
  }
  render();
  keepFocus();
});

// ---------- 工具按钮 ----------

$('undo-btn').addEventListener('click', () => { model.undo(); render(); keepFocus(); });
$('redo-btn').addEventListener('click', () => { model.redo(); render(); keepFocus(); });
$('clear-btn').addEventListener('click', () => {
  model.selectAll();
  model.backspace();
  pendingBatch = null;
  render();
  keepFocus();
});

$('batch-confirm').addEventListener('click', () => {
  if (!pendingBatch) return;
  const n = model.applyBatch(pendingBatch.mark);
  flash(`已批量附加 ${n} 处(撤销一次即可整体还原)`);
  pendingBatch = null;
  render();
  keepFocus();
});

$('batch-cancel').addEventListener('click', () => {
  pendingBatch = null;
  render();
  keepFocus();
});

// 校验:显示区可见文本应与模型文本一致
$('verify-btn').addEventListener('click', () => {
  const visible = display.textContent;
  const v = model.verify();
  const lines = [
    visible === model.text ? '✓ 显示区可见文本与模型一致' : '✗ 显示区与模型不一致',
    v.joinsBack ? '✓ 字组拼接还原原文' : '✗ 字组拼接失败',
    `字组数: ${v.clusterCount}`,
    v.nfcStable ? '✓ NFC 规范稳定' : '⚠ 文本非 NFC(含分解形式组合符,属正常)',
  ];
  verifyResult.textContent = lines.join('\n');
  keepFocus();
});

$('export-btn').addEventListener('click', () => {
  exportBox.value = model.exportJSON();
  keepFocus();
});

$('import-btn').addEventListener('click', () => {
  try {
    const v = model.importJSON(importBox.value);
    pendingBatch = null;
    render();
    const visible = display.textContent;
    verifyResult.textContent = [
      '导入完成',
      visible === model.text && v.joinsBack ? '✓ 加载后可见文本一致' : '✗ 加载后可见文本不一致',
      `字组数: ${v.clusterCount}`,
    ].join('\n');
  } catch (err) {
    flash('导入失败: ' + err.message);
  }
  keepFocus();
});

// ---------- 初始化 ----------

buildLayoutTabs();
buildWords();
renderKeyboard();
render();
keepFocus();
