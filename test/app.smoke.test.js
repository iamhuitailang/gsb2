/* app.js 冒烟测试：用最小 DOM 桩驱动真实界面层，验证题目第 4、5 条 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

class El {
  constructor(id) {
    this.id = id;
    this.children = [];
    this.listeners = {};
    this._text = '';
    this._html = '';
    this.disabled = false;
    this.dataset = {};
    this.title = '';
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.placeholder = false;
    this.classList = {
      _set: new Set(),
      toggle(c, on) { on ? this._set.add(c) : this._set.delete(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    };
  }
  get className() { return [...this.classList._set].join(' '); }
  set className(v) {
    this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get textContent() {
    return this._text || this.children.map(c => c.textContent).join('');
  }
  set textContent(v) { this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v);
    if (!v) { this.children = []; return; }
    // 近似浏览器：为每个带文本的标签建子元素，并按标签属性同步 class/placeholder
    const tags = String(v).match(/<[a-z]+\b(?:[^>]*[^/])?>[^<]+/g) || [];
    this.children = tags.map(tagHtml => {
      const el = makeEl();
      const cls = tagHtml.match(/class="([^"]*)"/);
      if (cls) el.className = cls[1];
      if (/class="[^"]*empty/.test(tagHtml)) el.placeholder = true;
      return el;
    });
  }
  appendChild(c) { this.children.push(c); this.scrollHeight += 10; return c; }
  append(c) {
    if (typeof c === 'string') { this._text += c; return; }
    this.children.push(c);
  }
  removeChild(c) { this.children = this.children.filter(x => x !== c); }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  dispatch(t, ev = {}) { (this.listeners[t] || []).forEach(fn => fn(ev)); }
  querySelectorAll() { return this._segButtons || []; }
  querySelector(sel) {
    if (this._segButtons) return null;
    const cls = sel.match(/^\.([\w-]+)/);
    if (cls) {
      const hit = this.children.find(c => c.classList.contains(cls[1]));
      if (hit) return hit;
    }
    return makeEl();
  }
}

function makeEl(id) { return new El(id); }

// 只数真实元素，排除“（空）/（尚无…）”占位
const real = container => container.children.filter(c => !c.placeholder);

function makeSegmented(buttons) {
  const root = makeEl();
  root._segButtons = buttons.map(spec => {
    const b = makeEl();
    b.dataset = spec.dataset;
    b.textContent = spec.text || '';
    root.appendChild(b);
    return b;
  });
  return root;
}

function buildDom() {
  const ids = [
    'modeSeg', 'tableSeg', 'speedSeg', 'committedOutput', 'stagedTableHint',
    'stagedKeys', 'candidates', 'continuations', 'btnConfirm', 'btnBackspace',
    'btnCancel', 'btnReset', 'btnRecord', 'btnStop', 'btnReplay',
    'btnStopReplay',
    'recordStatus', 'eventList', 'replayResult', 'log', 'btnClearLog'
  ];
  const dom = Object.fromEntries(ids.map(id => [id, makeEl(id)]));
  dom.modeSeg = makeSegmented([{ dataset: { mode: 'manual' } }, { dataset: { mode: 'auto' } }]);
  dom.tableSeg = makeSegmented([{ dataset: { table: 'jia' } }, { dataset: { table: 'yi' } }]);
  dom.speedSeg = makeSegmented(
    [{ dataset: { speed: '600' } }, { dataset: { speed: '300' } }, { dataset: { speed: '120' } }]);

  const keyButtons = ['1', '2', '3', '4'].map(d => {
    const b = makeEl();
    b.dataset = { digit: d };
    return b;
  });
  const presetButtons = ['sample5', 'switchCancel'].map(p => {
    const b = makeEl();
    b.dataset = { preset: p };
    return b;
  });

  const docListeners = {};
  global.document = {
    getElementById: id => dom[id],
    querySelector: sel => {
      const d = sel.match(/data-digit="(\d)"/);
      return d ? keyButtons.find(b => b.dataset.digit === d[1]) : null;
    },
    querySelectorAll: sel => {
      if (sel === '.key') return keyButtons;
      if (sel === '[data-preset]') return presetButtons;
      if (sel.startsWith('#')) return dom[sel.slice(1)]._segButtons || [];
      return [];
    },
    createElement: () => makeEl(),
    addEventListener: (t, fn) => { docListeners[t] = fn; }
  };
  global.window = global;
  global.setTimeout = fn => { fn(); return 0; }; // 回放同步化，便于断言
  return { dom, keyButtons, presetButtons, docListeners };
}

const click = button => button.dispatch('click');

test('app 冒烟: 题目第5条完整交互 + 录制回放核对通过', () => {
  const { dom, docListeners } = buildDom();
  global.KbEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
  global.KbTables = require(path.join(__dirname, '..', 'js', 'tables.js'));
  require(path.join(__dirname, '..', 'js', 'app.js'));

  const key = d => document.querySelector(`.key[data-digit="${d}"]`);
  const segBtn = (root, dataKey, val) =>
    root._segButtons.find(b => b.dataset[dataKey] === val);

  // 切到 auto 模式
  click(segBtn(dom.modeSeg, 'mode', 'auto'));
  assert.ok(segBtn(dom.modeSeg, 'mode', 'auto').classList.contains('active'));

  // 1 -> 2，暂存 12（短码 1=东 不会提前落字）
  click(key('1'));
  click(key('2'));
  assert.equal(real(dom.stagedKeys).length, 2);
  assert.equal(real(dom.committedOutput).length, 0);

  // 候选区有 冬/咚，点第二个（咚）立即确认
  const dong = real(dom.candidates)[1];
  assert.ok(dong.textContent.includes('咚'));
  click(dong);
  assert.equal(real(dom.committedOutput).length, 1);
  assert.equal(real(dom.stagedKeys).length, 0);

  // 退一次：恢复 12 和刚选的候选（索引 1 高亮）
  click(dom.btnBackspace);
  assert.equal(real(dom.stagedKeys).length, 2);
  const restored = real(dom.candidates);
  assert.ok(restored[0].textContent.includes('冬'));
  assert.ok(restored[1].textContent.includes('咚'));
  assert.ok(restored[1].classList.contains('selected'));

  // 再退到 1，按接不上的 3：东落字，3 留新段
  click(dom.btnBackspace);
  assert.equal(real(dom.stagedKeys).length, 1);
  click(key('3'));
  assert.equal(real(dom.committedOutput).length, 1);
  assert.equal(global.window.__kbEngine.committed[0].char, '东');
  assert.equal(global.window.__kbEngine.committed[0].code, '1');
  assert.equal(global.window.__kbEngine.staged.code, '3');
  assert.equal(real(dom.stagedKeys).length, 1);
  assert.equal(dom.stagedKeys.children[0].textContent, '3');

  // 物理键盘 Backspace 撤回 3 段
  docListeners.keydown({ key: 'Backspace', preventDefault() {} });
  assert.equal(real(dom.stagedKeys).length, 0);

  // ---- 录制一段（含一次换表和一次取消），停止后回放，逐项核对 ----
  click(dom.btnRecord);
  click(key('1'));
  click(key('2'));
  click(segBtn(dom.tableSeg, 'table', 'yi')); // 换表
  click(key('4'));                              // 124 接不上 -> 冬落字，4 新段
  click(dom.btnCancel);                         // 取消 4
  click(dom.btnStop);
  assert.equal(dom.btnReplay.disabled, false);

  click(dom.btnReplay);
  assert.ok(dom.replayResult._html.includes('回放核对通过'));
  // 回放后：已确认一个冬（甲表 12），无暂存，活动码表为乙表
  assert.equal(real(dom.committedOutput).length, 1);
  assert.equal(global.window.__kbEngine.committed[0].char, '冬');
  assert.equal(global.window.__kbEngine.committed[0].tableId, 'jia');
  assert.equal(real(dom.stagedKeys).length, 0);
  assert.equal(global.window.__kbEngine.activeTableId, 'yi');
});

test('app 冒烟: 预置样例按钮直接回放且核对通过', () => {
  const built = buildDom();
  global.document = {
    getElementById: id => built.dom[id],
    querySelector: sel => {
      const d = sel.match(/data-digit="(\d)"/);
      return d ? built.keyButtons.find(b => b.dataset.digit === d[1]) : null;
    },
    querySelectorAll: sel => {
      if (sel === '.key') return built.keyButtons;
      if (sel === '[data-preset]') return built.presetButtons;
      if (sel.startsWith('#')) return built.dom[sel.slice(1)]._segButtons || [];
      return [];
    },
    createElement: () => makeEl(),
    addEventListener: () => {}
  };
  global.KbEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
  global.KbTables = require(path.join(__dirname, '..', 'js', 'tables.js'));
  delete require.cache[require.resolve(path.join(__dirname, '..', 'js', 'app.js'))];
  require(path.join(__dirname, '..', 'js', 'app.js'));

  click(built.presetButtons.find(b => b.dataset.preset === 'sample5'));
  // 样例最后一步：东落字、3 留新段
  assert.equal(global.window.__kbEngine.committed[0].char, '东');
  assert.equal(global.window.__kbEngine.staged.code, '3');
  assert.ok(built.dom.committedOutput.children.some(c => !c.placeholder));
  assert.equal(real(built.dom.stagedKeys)[0].textContent, '3');
  assert.ok(built.dom.replayResult._html.includes('回放核对通过'));
});
