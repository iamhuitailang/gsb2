/*
 * 轻量 DOM 桩：够 app.js 启动和主流程交互即可，不追求完整浏览器语义。
 * 运行：node test/app.smoke.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class El {
  constructor(tag) {
    this.tagName = (tag || 'div').toLowerCase();
    this.children = [];
    this.childNodes = [];
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this._className = '';
    this._innerHTML = '';
    this._text = '';
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.maxLength = 0;
    this.title = '';
    this._listeners = {};
    this._id = '';
    this._classes = new Set();
    this.parentElement = null;
  }
  set id(v) { this._id = v; }
  get id() { return this._id; }
  set className(v) {
    this._className = v;
    this._classes = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get className() { return Array.from(this._classes).join(' '); }
  set innerHTML(v) {
    // 浏览器语义：赋 innerHTML 会清空已有子节点（测试桩只需要“清空”这一半）
    this._innerHTML = v;
    this.children = [];
    this.childNodes = [];
    // 桩不解析 HTML，剥掉标签留纯文本，供 textContent 断言使用
    this._text = String(v).replace(/<[^>]*>/g, '');
  }
  get innerHTML() { return this._innerHTML; }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
    this.childNodes = [];
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map(function (c) { return c.textContent; }).join('');
  }
  get classList() {
    const self = this;
    return {
      add: function (c) { self._classes.add(c); },
      remove: function (c) { self._classes.delete(c); },
      contains: function (c) { return self._classes.has(c); },
    };
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    this.childNodes.push(child);
    return child;
  }
  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  dispatch(type, event) {
    (this._listeners[type] || []).forEach(function (fn) { fn(event || {}); });
  }
  closest() {
    // app 只在纸格点击里用 closest('.cell')，事件目标本身就是 cell 元素
    return this._classes.has('cell') || this.dataset.r !== undefined ? this : null;
  }
  querySelector(sel) {
    return findOne(this, sel);
  }
  get files() { return this._files || []; }
  set files(v) { this._files = v; }
  click() { this.dispatch('click', { target: this }); }
}

function findOne(root, sel) {
  const byId = sel.startsWith('#');
  const byData = sel.startsWith('[data-');
  const all = [];
  (function walk(el) {
    el.children.forEach(function (c) { all.push(c); walk(c); });
  })(root);
  if (byId) {
    const id = sel.slice(1);
    return all.find(function (e) { return e._id === id; }) || null;
  }
  if (byData) {
    const m = sel.match(/\[data-(\w+)\]/);
    const key = m[1];
    return all.find(function (e) { return e.dataset[key] !== undefined; }) || null;
  }
  // 纯标签选择器（select / input）
  if (/^[a-z]+$/i.test(sel)) {
    const tag = sel.toLowerCase();
    return all.find(function (e) { return e.tagName === tag; }) || null;
  }
  return null;
}

function buildDom() {
  const ids = ['status', 'cursor-status', 'bell-status', 'grid', 'char-buttons',
    'mark-buttons', 'inspector', 'log-list', 'rp-label', 'replay-hint',
    'append-type', 'append-ch', 'btn-append', 'sample-a', 'sample-b',
    'sample-ghost', 'snap-grid-1', 'snap-grid-2', 'snap-diff', 'btn-export',
    'btn-import', 'import-file', 'io-report', 'btn-undo', 'btn-redo',
    'btn-clear-paper', 'rp-first', 'rp-prev', 'rp-next', 'rp-last',
    'snap-1', 'snap-2', 'snap-clear'];
  const registry = {};
  ids.forEach(function (id) { registry[id] = new El('div'); registry[id].id = id; });

  const root = new El('body');
  ids.forEach(function (id) { root.appendChild(registry[id]); });

  // [data-act] 按钮
  ['back', 'forward', 'newline', 'erase'].forEach(function (act) {
    const b = new El('button');
    b.dataset.act = act;
    root.appendChild(b);
  });

  const documentStub = {
    querySelector: function (sel) {
      if (sel === '#grid') return registry.grid;
      return findOne(root, sel);
    },
    querySelectorAll: function (sel) {
      if (sel === '[data-act]') {
        return root.children.filter(function (e) { return e.dataset.act; });
      }
      return [];
    },
    createElement: function (tag) { return new El(tag); },
    addEventListener: function (type, fn) { root.addEventListener(type, fn); },
    dispatch: function (type, event) { root.dispatch(type, event); },
    _root: root,
    _registry: registry,
  };

  const storage = {};
  const localStorageStub = {
    getItem: function (k) { return storage[k] || null; },
    setItem: function (k, v) { storage[k] = v; },
    removeItem: function (k) { delete storage[k]; },
  };
  const windowStub = {
    localStorage: localStorageStub,
    Blob: function () {},
    URL: { createObjectURL: function () { return 'blob:x'; }, revokeObjectURL: function () {} },
  };

  return { document: documentStub, window: windowStub, registry: registry, root: root, localStorage: localStorageStub };
}

// ---- 装载 core + app 到同一上下文 ----
const dom = buildDom();
const sandbox = {
  document: dom.document,
  window: dom.window,
  localStorage: dom.localStorage,
  Blob: dom.window.Blob,
  URL: dom.window.URL,
  console: console,
  setTimeout: setTimeout,
  clearTimeout: clearTimeout,
  Date: Date,
};
sandbox.self = sandbox;
sandbox.window.localStorage = dom.localStorage;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'core.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8'), sandbox);

const TW = sandbox.TW;
const reg = dom.registry;
let failures = 0;
function check(name, cond) {
  if (cond) {
    console.log('  ✓ ' + name);
  } else {
    failures++;
    console.log('  ✗ ' + name);
  }
}
function click(id) { reg[id].dispatch('click', { target: reg[id] }); }
function keyPress(key, extra) {
  dom.document.dispatch('keydown', Object.assign({
    key: key, target: { tagName: 'BODY' }, preventDefault: function () {},
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  }, extra || {}));
}
function gridCells() { return reg.grid.children; }
function cellAt(r, c) { return gridCells()[r * 12 + c]; }
function cellLayers(r, c) {
  return cellAt(r, c).children.filter(function (ch) {
    return ch.className === 'stack';
  }).map(function (stack) {
    return stack.children.map(function (span) { return span.textContent; });
  })[0] || [];
}

// 1. 首次打开应内置样例 A：格0 两层合成
check('启动后纸格渲染 4×12=48 格', gridCells().length === 48);
check('样例A：格(0,0) 有两层 a 与附加点', JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['a', '◌̣']));
check('样例A：该格带 composed 类', cellAt(0, 0)._classes.has('composed'));
check('光标三角落在格(0,1)', cellAt(0, 1)._classes.has('cursor'));
check('记录列表 3 行', reg['log-list'].children.length === 3);
check('已自动存档到 localStorage', !!dom.localStorage.getItem('typewriter-layers-autosave-v1'));

// 2. 回格 + 清除顶层 -> 只剩 a
keyPress('Backspace');
check('回格后光标回到格(0,0)', cellAt(0, 0)._classes.has('cursor'));
keyPress('Delete');
check('清除顶层后格(0,0) 只剩 a', JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['a']));
check('清除进入第 5 条记录', reg['log-list'].children.length === 5);

// 3. 回格到行首响铃（先把光标挪到行首：现在已在格0，再按回格）
keyPress('Backspace');
check('行首再回格：响铃信息出现', reg['bell-status'].textContent.indexOf('行首') >= 0);
check('行首再回格：记录仍多一条（按键被记录）', reg['log-list'].children.length === 6);

// 4. 撤销 / 重做（前一步是行首回格响铃，再撤一步才是清除顶层）
click('btn-undo');
click('btn-undo');
check('撤销清除动作后格(0,0) 恢复两层', cellLayers(0, 0).length === 2);
click('btn-redo');
check('重做后格(0,0) 又只剩 a', JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['a']));

// 5. 重放：逐步
click('rp-first');
check('回到第 0 步：全纸空白', gridCells().every(function (c) {
  return c.children.filter(function (x) { return x.className === 'stack'; }).length === 0;
}));
click('rp-next');
check('第 1 步：格(0,0) 出现 a', JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['a']));
check('第 1 步：光标在格(0,1)', cellAt(0, 1)._classes.has('cursor'));
click('rp-last');
check('跳到最新：位置标签的分子等于记录总数',
  reg['rp-label'].textContent.replace(/\s/g, '') ===
  reg['log-list'].children.length + '/' + reg['log-list'].children.length);

// 6. 改中间一键：把样例记录里的回格（第2行 select）改成前进
click('sample-b');
const row2 = reg['log-list'].children[1];
row2.querySelector('select').value = 'forward';
row2.querySelector('select').dispatch('change', { target: row2.querySelector('select') });
check('记录修改后 a 在格0、点在格2（不叠印）',
  JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['a']) &&
  JSON.stringify(cellLayers(0, 2)) === JSON.stringify(['◌̣']) &&
  cellLayers(0, 1).length === 0);

// 7. 快照对照
click('snap-1');
click('sample-a');
click('snap-2');
check('两张迷你快照都已渲染',
  reg['snap-grid-1'].children.length > 0 && reg['snap-grid-2'].children.length > 0);
check('对照报告含差异格数', reg['snap-diff'].textContent.indexOf('差异格数') >= 0);

// 8. 重开模拟：清空内存后从 localStorage 恢复
const saved = dom.window.localStorage.getItem('typewriter-layers-autosave-v1');
check('存档是含 doc 与 snapshots 的 JSON', (function () {
  const o = JSON.parse(saved);
  return o.doc && Array.isArray(o.doc.log) && Array.isArray(o.snapshots);
})());
const reparsed = JSON.parse(saved);
const rebuilt = TW.importDoc(reparsed.doc);
check('存档可被引擎重新导入且 visual 对账无差错', rebuilt.mismatches.length === 0);

// 9. 换空纸 + 物理键盘打字
click('btn-clear-paper');
check('空纸：无任何层', gridCells().every(function (c) {
  return c.children.filter(function (x) { return x.className === 'stack'; }).length === 0;
}));
keyPress('z');
check('键盘敲 z：格(0,0) 落字', JSON.stringify(cellLayers(0, 0)) === JSON.stringify(['z']));

// 10. 选中格解剖
const target = cellAt(0, 0);
reg.grid.dispatch('click', { target: target });
check('解剖面板显示坐标', reg.inspector.textContent.indexOf('(0, 0)') >= 0);
check('解剖面板列出第 1 击', reg.inspector.textContent.indexOf('第 1 击') >= 0);

console.log('\n' + (10 * 2 - failures) + ' 项检查，失败 ' + failures + ' 项');
process.exit(failures ? 1 : 0);
