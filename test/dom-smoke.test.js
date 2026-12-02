// 无浏览器的 UI 冒烟测试：用极简 DOM 桩执行 js/app.js，
// 验证启动渲染不报错、默认样例渲染出 1/2 与 1/3、点击「第一次是三角形」后出现无解诊断，
// 以及构建器添加互斥颜色观察能定位冲突。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../js/solver.js');

function fakeEl(id) {
  return {
    id: id || '',
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    className: '',
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    getAttribute() { return null; },
    appendChild() {},
    addEventListener() {},
    querySelector() { return fakeEl('q'); },
    querySelectorAll() { return []; },
    closest() { return null; },
    scrollIntoView() {}
  };
}

function boot(hash) {
  const els = new Map();
  const listeners = { click: [], change: [], input: [] };
  const storage = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); } };

  const documentStub = {
    documentElement: fakeEl('html'),
    body: fakeEl('body'),
    getElementById(id) {
      if (!els.has(id)) els.set(id, fakeEl(id));
      return els.get(id);
    },
    createElement() { return fakeEl('created'); },
    querySelector() { return fakeEl('qs'); },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); }
  };

  const sandbox = {
    console,
    document: documentStub,
    setTimeout: () => 0,
    clearTimeout: () => {},
    localStorage: storage,
    location: { hash: hash || '' },
    matchMedia: () => ({ matches: false })
  };
  sandbox.window = sandbox;
  sandbox.CardLab = L;
  vm.createContext(sandbox);

  const appSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
  vm.runInContext(appSource, sandbox, { filename: 'app.js' });

  function dispatch(type, event) { listeners[type].forEach(fn => fn(event)); }
  function clickButton(dataset) {
    dispatch('click', { target: { closest(sel) { return sel === '[data-act]' ? { dataset } : null; } } });
  }
  function bindSelect(bind, value) {
    const target = {
      closest(sel) {
        if (sel === '[data-bind]') return { dataset: { bind }, value };
        if (sel === '[data-card-attr]') return null;
        return null;
      }
    };
    dispatch('change', { target });
  }

  return { els, clickButton, bindSelect, dispatch };
}

test('初始状态（课堂样例 + 第一次红）两栏渲染出 1/2 与 1/3 及组合数', () => {
  const { els } = boot('');
  const wor = els.get('panel-without').innerHTML;
  const wr = els.get('panel-with').innerHTML;

  assert.match(wor, /<span class="mp-frac">1\/2<\/span>/);
  assert.match(wor, /50%/);
  assert.match(wr, /<span class="mp-frac">1\/3<\/span>/);
  assert.match(wr, /33\.3%/);
  // 组合数瓷砖：不放回幸存 4 / 总 6；放回幸存 6 / 总 9
  assert.match(wor, /<span class="stat-v">4<\/span><span class="stat-k">仍符合观察的组合数<\/span>/);
  assert.match(wor, /<span class="stat-v">6<\/span><span class="stat-k">全部等可能抽法<\/span>/);
  assert.match(wr, /<span class="stat-v">6<\/span><span class="stat-k">仍符合观察的组合数<\/span>/);
  assert.match(wr, /<span class="stat-v">9<\/span><span class="stat-k">全部等可能抽法<\/span>/);
  // 牌库渲染了 3 张卡
  assert.equal((els.get('deck-list').innerHTML.match(/class="deck-card"/g) || []).length, 3);
  // 观察列表有 1 条记录
  assert.match(els.get('cond-list').innerHTML, /第 1 抽：颜色为红色/);
  // 两栏都有固定种子核对块与默认种子
  assert.match(wor, /seed 20261203 · 每轮 1000 次/);
  assert.match(wr, /固定种子实际抽取核对/);
});

test('点击「第一次是三角形」后两栏显示无解并定位记录①②冲突', () => {
  const { els, clickButton } = boot('');
  clickButton({ act: 'quick', q: 'tri1' });

  for (const id of ['panel-without', 'panel-with']) {
    const html = els.get(id).innerHTML;
    assert.match(html, /class="mp-frac is-none">无解/);
    assert.match(html, /观察矛盾：没有任何共同结果（无解）/);
    assert.match(html, /这组记录没有共同结果/);
    assert.match(html, /<span class="rec-ref">①<\/span>/);
    assert.match(html, /<span class="rec-ref">②<\/span>/);
    assert.match(html, /红色三角形/);
    assert.match(html, /牌库里的三角形卡是：蓝色/);
  }
  // 共享记录列表把两条记录都标为冲突
  assert.match(els.get('cond-list').innerHTML, /cond-item is-conflict[^>]*data-cid/);
});

test('hash=#conflict 深链直接呈现无解幕', () => {
  const { els } = boot('#conflict');
  assert.match(els.get('panel-without').innerHTML, /无解/);
  assert.match(els.get('panel-with').innerHTML, /无解/);
});

test('构建器添加「第1抽蓝色」与已有红色互斥，给出颜色互斥原因', () => {
  const { els, bindSelect, clickButton } = boot('');
  bindSelect('condColor', 'blue');
  clickButton({ act: 'cond-add' });

  const wor = els.get('panel-without').innerHTML;
  assert.match(wor, /不可能同时是红色、蓝色/);
  assert.match(wor, /无解/);
});

test('切换抽数到超过样例牌库张数时不放回面板给出配置警告而非崩溃', () => {
  const { els, clickButton } = boot('');
  // K 从 2 连点 4 次 + 到 6
  for (let i = 0; i < 4; i++) clickButton({ act: 'k-step', delta: '1' });
  assert.equal(els.get('k-value').textContent, '6');
  const wor = els.get('panel-without').innerHTML;
  assert.match(wor, /抽数 &gt; 牌库张数|抽数 &gt; 牌库张数/);
  assert.match(wor, /无法完成/);
  // 放回面板仍正常给出分数（无条件? 不——仍有红@1 观察，目标第2抽蓝；K=6）
  const wr = els.get('panel-with').innerHTML;
  assert.match(wr, /mp-frac/);
});

test('清空观察后两栏回到无条件：第2抽蓝色均为 1/3', () => {
  const { els, clickButton } = boot('');
  clickButton({ act: 'quick', q: 'clear' });
  assert.match(els.get('panel-without').innerHTML, /<span class="mp-frac">1\/3<\/span>/);
  assert.match(els.get('panel-with').innerHTML, /<span class="mp-frac">1\/3<\/span>/);
  assert.match(els.get('cond-list').innerHTML, /还没有观察记录/);
});
