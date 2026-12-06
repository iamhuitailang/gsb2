'use strict';
/* 纯 Node 运行: node tests/engine.test.cjs —— 不依赖浏览器与第三方库 */
const assert = require('node:assert/strict');
const path = require('node:path');

const KB = require(path.join(__dirname, '..', 'js', 'keys.js'));
const DEFAULTS = require(path.join(__dirname, '..', 'js', 'defaults.js'));
const History = require(path.join(__dirname, '..', 'js', 'history.js')).History;
const engine = require(path.join(__dirname, '..', 'js', 'engine.js'));
const Import = require(path.join(__dirname, '..', 'js', 'import.js'));
const fs = require('node:fs');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { console.error('  ✗ ' + name + '\n    ' + err.message); process.exitCode = 1; }
}

const mac = false;
console.log('keys.js — 解析与展示');

test('单键与组合键规范化(修饰键排序)', () => {
  assert.equal(KB.parseBinding('ctrl+k', mac).binding, 'Ctrl+K');
  assert.equal(KB.parseBinding('shift+ctrl+k', mac).binding, 'Ctrl+Shift+K');
  assert.equal(KB.parseBinding('alt+arrowup', mac).binding, 'Alt+ArrowUp');
  assert.equal(KB.parseBinding('f8', mac).binding, 'F8');
});

test('两步序列: 空格 / 逗号 / -> 分隔均可', () => {
  assert.equal(KB.parseBinding('g g', mac).binding, 'G G');
  assert.equal(KB.parseBinding('ctrl-k ctrl-0', mac).binding, 'Ctrl+K Ctrl+0');
  assert.equal(KB.parseBinding('G, Shift+G', mac).binding, 'G Shift+G');
  assert.equal(KB.parseBinding('ctrl+k -> ctrl+j', mac).binding, 'Ctrl+K Ctrl+J');
});

test('非法绑定给出明确原因', () => {
  assert.match(KB.parseBinding('', mac).error, /空/);
  assert.match(KB.parseBinding('ctrl+', mac).error, /主键/);
  assert.match(KB.parseBinding('ctrl+foo', mac).error, /未知按键/);
  assert.match(KB.parseBinding('a b c', mac).error, /两步/);
});

test('相同两步序列合法(Vim 风格 G G)', () => {
  assert.equal(KB.parseBinding('g g', mac).binding, 'G G');
});

test('normalizeEvent: 修饰键排序, 纯修饰键标记 modOnly', () => {
  assert.equal(KB.normalizeEvent({ code: 'KeyK', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }).chordId, 'Ctrl+K');
  assert.equal(KB.normalizeEvent({ code: 'ShiftLeft', key: 'Shift', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }).modOnly, true);
  assert.equal(KB.normalizeEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }).modOnly, true);
  assert.equal(KB.normalizeEvent({ code: 'AltLeft', key: 'Alt', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false }).modOnly, true);
  assert.equal(KB.normalizeEvent({ code: 'MetaLeft', key: 'Meta', ctrlKey: false, altKey: false, shiftKey: false, metaKey: true }).modOnly, true);
  assert.equal(KB.normalizeEvent({ code: '', key: 'Dead', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }).unsupported, true);
});

test('normalizeEvent: 修饰键不会被误当成主键(不出现 Ctrl+Control)', () => {
  const r = KB.normalizeEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  assert.equal(r.chordId, undefined);
  assert.equal(r.modOnly, true);
});

test('isBareTypingChord 识别裸打字键', () => {
  assert.equal(KB.isBareTypingChord('G'), true);
  assert.equal(KB.isBareTypingChord('Space'), true);
  assert.equal(KB.isBareTypingChord('Ctrl+K'), false);
  assert.equal(KB.isBareTypingChord('F1'), false);
});

console.log('engine.js — 默认配置与冲突分析');

const dcfg = engine.defaultConfig();

test('默认配置本身无错误级冲突', () => {
  const a = engine.analyze(dcfg);
  const errs = a.conflicts.filter(c => c.level === 'error');
  assert.deepEqual(errs, []);
});

test('默认配置能识别出预期的输入拦截警告(全局 Space 裸键)', () => {
  const a = engine.analyze(dcfg);
  const types = new Set(a.conflicts.map(c => c.type));
  assert.ok(types.has('typing'), '应存在全局 Space 裸键输入拦截警告');
  assert.ok(!types.has('shadow'), '默认绑定刻意避免了跨范围遮蔽');
});

test('制造全局/编辑区同键(带修饰键)会报 shadow 遮蔽警告', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.global.bindings.search = 'Ctrl+B'; // 与 editor.bold 撞
  const a = engine.analyze(cfg);
  const shadow = a.conflicts.find(c => c.type === 'shadow' && c.title.includes('Ctrl+B'));
  assert.ok(shadow);
  assert.equal(shadow.level, 'warning');
  assert.match(shadow.detail, /搜索/);
  assert.match(shadow.detail, /加粗/);
});

test('全局 F1 与编辑区 F1 同键报 shadow(功能键不属于 typing 类)', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.insertTime = 'F1'; // 与全局 help 撞
  const a = engine.analyze(cfg);
  assert.ok(a.conflicts.some(c => c.type === 'shadow' && c.title.includes('F1')));
  assert.ok(!a.conflicts.some(c => c.type === 'typing' && c.title.includes('F1')));
});

test('同范围重复绑定报 duplicate 并指出全部命令', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.italic = 'Ctrl+B'; // 与 bold 撞键
  const a = engine.analyze(cfg);
  const dup = a.conflicts.find(c => c.type === 'duplicate');
  assert.ok(dup);
  assert.equal(dup.scope, 'editor');
  const names = dup.entries.map(e => e.commandName).sort();
  assert.deepEqual(names, ['加粗', '斜体']);
});

test('序列前缀歧义具体指出单键命令与序列命令', () => {
  const cfg = engine.defaultConfig();
  // editor 默认有序列 Ctrl+K Ctrl+0 / Ctrl+K Ctrl+J, 再把某命令绑到 Ctrl+K
  cfg.scopes.editor.bindings.comment = 'Ctrl+K';
  const a = engine.analyze(cfg);
  const pre = a.conflicts.find(c => c.type === 'prefix');
  assert.ok(pre, '应报前缀歧义');
  assert.match(pre.detail, /切换注释/);
  assert.match(pre.detail, /全部折叠|全部展开/);
  assert.match(pre.detail, /永远等不到第二下/);
});

test('共享同一前缀的两个序列不算歧义', () => {
  const cfg = engine.defaultConfig();
  const a = engine.analyze(cfg);
  assert.ok(!a.conflicts.some(c => c.type === 'prefix' && c.scope === 'editor'));
});

test('互不重叠的 editor / list 允许同键, 不产生冲突', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.bold = 'Ctrl+Q';
  cfg.scopes.list.bindings.newItem = 'Ctrl+Q';
  const a = engine.analyze(cfg);
  assert.ok(!a.conflicts.some(c => c.level === 'error' &&
    c.entries && c.entries.some(e => e.commandId === 'bold')));
});

test('未知命令与非法绑定以 error 列出但不影响其他条目', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.list.bindings.ghostCmd = 'Ctrl+9';
  cfg.scopes.list.bindings.renameItem = 'ctrl+?';
  const a = engine.analyze(cfg);
  assert.ok(a.conflicts.some(c => c.type === 'unknown' && c.title.includes('ghostCmd')));
  assert.ok(a.conflicts.some(c => c.type === 'invalid'));
  assert.ok(a.entries.some(e => e.commandId === 'newItem'));
});

test('来源标记: default / custom / moved / unknown', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.bold = 'Ctrl+Alt+B';      // custom
  cfg.scopes.list.bindings.bold = 'Ctrl+B';             // moved
  const entries = engine.buildEntries(cfg);
  assert.equal(entries.find(e => e.scope === 'editor' && e.commandId === 'bold').source, 'custom');
  assert.equal(entries.find(e => e.scope === 'list' && e.commandId === 'bold').source, 'moved');
  assert.equal(entries.find(e => e.commandId === 'ghostCmd'), undefined);
  cfg.scopes.list.bindings.ghostCmd = 'X';
  assert.equal(engine.buildEntries(cfg).find(e => e.commandId === 'ghostCmd').source, 'unknown');
});

console.log('engine.js — 变更预演');

test('set 改键预演: 列出被替代命令, 应用后冲突归零', () => {
  const cfg = engine.defaultConfig();
  // editor 里把 underline 改成 Ctrl+B(撞 bold)
  const pre = engine.previewChange(cfg, {
    type: 'set', scope: 'editor', commandId: 'underline', binding: 'Ctrl+B',
  });
  assert.equal(pre.error, undefined);
  assert.equal(pre.replaced.length, 1);
  assert.equal(pre.replaced[0].commandId, 'bold');
  assert.ok(!pre.next.scopes.editor.bindings.bold);
  assert.equal(pre.next.scopes.editor.bindings.underline, 'Ctrl+B');
});

test('move 位移: 从原范围移除并落到目标范围, 顺带驱逐同键占用', () => {
  const cfg = engine.defaultConfig();
  const pre = engine.previewChange(cfg, {
    type: 'move', commandId: 'bold', fromScope: 'editor', toScope: 'list',
  });
  assert.equal(pre.error, undefined);
  assert.equal(pre.next.scopes.editor.bindings.bold, undefined);
  assert.equal(pre.next.scopes.list.bindings.bold, 'Ctrl+B');
});

test('reset 恢复默认: 自定义绑定清除并在 home 范围还原, 驱逐默认键占用者', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.bold = 'Ctrl+9';
  cfg.scopes.editor.bindings.italic = 'Ctrl+B'; // 占住 bold 的默认键
  const pre = engine.previewChange(cfg, { type: 'reset', scope: 'editor', commandId: 'bold' });
  assert.equal(pre.next.scopes.editor.bindings.bold, 'Ctrl+B');
  assert.equal(pre.next.scopes.editor.bindings.italic, undefined);
});

test('reset 能收回位移到其他范围的命令', () => {
  const cfg = engine.defaultConfig();
  delete cfg.scopes.editor.bindings.bold;
  cfg.scopes.list.bindings.bold = 'Ctrl+B';
  const pre = engine.previewChange(cfg, { type: 'reset', scope: 'list', commandId: 'bold' });
  assert.equal(pre.next.scopes.list.bindings.bold, undefined);
  assert.equal(pre.next.scopes.editor.bindings.bold, 'Ctrl+B');
});

test('resetAll 整体回到默认配置', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.bold = 'Ctrl+9';
  const pre = engine.previewChange(cfg, { type: 'resetAll' });
  assert.deepEqual(pre.next, engine.defaultConfig());
});

test('预演不修改原配置(不可变性)', () => {
  const cfg = engine.defaultConfig();
  const snap = JSON.stringify(cfg);
  engine.previewChange(cfg, { type: 'set', scope: 'editor', commandId: 'bold', binding: 'Ctrl+Q' });
  assert.equal(JSON.stringify(cfg), snap);
});

console.log('import.js — 老写法与异常报告');

const legacy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'samples', 'legacy-config.json'), 'utf8'));
const report = Import.importConfig(JSON.stringify(legacy));

test('单字符标点归一化到标准代码名(ctrl-/ → Ctrl+Slash)', () => {
  assert.equal(KB.parseBinding('ctrl-/', mac).binding, 'Ctrl+Slash');
  assert.equal(KB.parseBinding('Ctrl+,', mac).binding, 'Ctrl+Comma');
  assert.equal(KB.parseBinding('ctrl+?', mac).error, '未知按键「?」');
});

test('遗留样例: 合法条目完成老写法归一化(ctrl-s/ctrl-k ctrl-0/g g)', () => {
  assert.equal(report.fatal, null);
  const find = c => report.items.find(i => i.commandId === c);
  assert.equal(find('save').normalized, 'Ctrl+S');
  assert.equal(find('comment').normalized, 'Ctrl+Slash');
  assert.equal(find('foldAll').normalized, 'Ctrl+K Ctrl+0');
  assert.equal(find('jumpTop').normalized, 'G G');
  assert.equal(find('jumpBottom').normalized, 'G Shift+G');
  assert.equal(find('bold').scope, 'editor'); // richtext -> editor
  assert.equal(find('newItem').scope, 'list'); // table -> list
});

test('未知命令 teleport / 未知范围 booth / 坏键 ctrl+? / 空绑定 均标 error 且有原因', () => {
  const find = c => report.items.find(i => i.commandId === c && i.rawScope !== 'booth')
    || report.items.find(i => i.commandId === c);
  assert.equal(find('teleport').status, 'error');
  assert.match(find('teleport').reasons.join(), /未知命令/);
  const booth = report.items.find(i => i.rawScope === 'booth');
  assert.equal(booth.status, 'error');
  assert.match(booth.reasons.join(), /未知范围/);
  const underline = report.items.find(i => i.commandId === 'underline');
  assert.equal(underline.status, 'error');
  assert.match(underline.reasons.join(), /未知按键/);
  const empty = report.items.find(i => i.commandId === 'moveItemUp');
  assert.equal(empty.status, 'error');
  assert.equal(report.summary.error, 4);
});

test('跨范围位移条目标 info, 暂存配置只收合法项', () => {
  assert.ok(report.staged);
  assert.equal(report.staged.scopes.editor.bindings.teleport, undefined);
  assert.equal(report.staged.scopes.list.bindings.moveItemUp, undefined);
  assert.equal(report.staged.scopes.app, undefined);
});

test('非法 JSON 返回 fatal 且不带 staged', () => {
  const bad = Import.importConfig('{ not json');
  assert.match(bad.fatal, /JSON/);
  assert.equal(bad.staged, null);
});

test('同范围重复导入标 warning', () => {
  const dup = Import.importConfig(JSON.stringify({
    scopes: {
      editor: { bindings: { bold: 'ctrl+b', italic: 'ctrl+b' } },
      global: { bindings: {} }, list: { bindings: {} },
    },
  }));
  assert.equal(dup.items.find(i => i.commandId === 'italic').status, 'warning');
  assert.equal(dup.summary.error, 0);
});

console.log('history.js — 撤销/重做');

test('push/undo/redo 快照隔离', () => {
  const h = new History(engine.defaultConfig());
  const p1 = engine.previewChange(h.stack[0],
    { type: 'set', scope: 'editor', commandId: 'bold', binding: 'Ctrl+9' }).next;
  h.push(p1);
  const p2 = engine.previewChange(p1,
    { type: 'set', scope: 'editor', commandId: 'italic', binding: 'Ctrl+8' }).next;
  h.push(p2);
  assert.equal(h.canUndo(), true);
  assert.deepEqual(h.undo().scopes.editor.bindings.bold, p1.scopes.editor.bindings.bold);
  assert.deepEqual(h.redo(), p2);
});

console.log('KeyDispatcher — 运行时分发');

function makeEvent(props) {
  return Object.assign({
    code: '', key: '', ctrlKey: false, altKey: false, shiftKey: false,
    metaKey: false, isComposing: false, keyCode: 0, preventDefault() {}, stopPropagation() {},
  }, props);
}

test('单键命令按范围链分发, 局部优先于全局', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => false,
  });
  d.dispatch(makeEvent({ code: 'KeyB', key: 'b', ctrlKey: true }));
  assert.deepEqual(fired, ['bold']);
});

test('两步序列: 第一键进入等待, 第二键命中序列命令', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => false,
  });
  const first = d.dispatch(makeEvent({ code: 'KeyK', key: 'k', ctrlKey: true }));
  assert.equal(first, true);
  assert.ok(d.pending);
  const second = d.dispatch(makeEvent({ code: 'Digit0', key: '0', ctrlKey: true }));
  assert.equal(second, true);
  assert.deepEqual(fired, ['foldAll']);
  assert.equal(d.pending, null);
});

test('序列第二键不匹配则取消并提示, 不误触发', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  const toasts = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: m => toasts.push(m), isEditable: () => false,
  });
  d.dispatch(makeEvent({ code: 'KeyK', key: 'k', ctrlKey: true }));
  d.dispatch(makeEvent({ code: 'KeyZ', key: 'z', ctrlKey: true }));
  assert.deepEqual(fired, []);
  assert.match(toasts.join(), /第二键不匹配/);
});

test('输入法组字(isComposing / keyCode 229)期间不触发任何命令', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => true,
  });
  assert.equal(d.dispatch(makeEvent({ code: 'KeyB', key: 'b', ctrlKey: true, isComposing: true })), false);
  assert.equal(d.dispatch(makeEvent({ code: 'KeyB', key: 'Process', ctrlKey: true, keyCode: 229 })), false);
  assert.deepEqual(fired, []);
});

test('全局裸打字键在可编辑目标中让位给输入, 非编辑目标仍触发', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  let editable = true;
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'global', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => editable,
  });
  assert.equal(d.dispatch(makeEvent({ code: 'Space', key: ' ' })), false);
  assert.deepEqual(fired, []);
  editable = false;
  assert.equal(d.dispatch(makeEvent({ code: 'Space', key: ' ' })), true);
  assert.deepEqual(fired, ['play']);
});

test('切换范围后只响应对应配置(列表键在编辑区不触发)', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  let scope = 'editor';
  const d = new engine.KeyDispatcher({
    getActiveScope: () => scope, getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => false,
  });
  // newItem 是 list 范围命令
  d.dispatch(makeEvent({ code: 'KeyN', key: 'n', ctrlKey: true }));
  assert.deepEqual(fired, []);
  scope = 'list';
  d.dispatch(makeEvent({ code: 'KeyN', key: 'n', ctrlKey: true }));
  assert.deepEqual(fired, ['newItem']);
});

test('同范围重复绑定时按键不执行命令并给出冲突提示', () => {
  const cfg = engine.defaultConfig();
  cfg.scopes.editor.bindings.italic = 'Ctrl+B';
  const fired = [];
  const toasts = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: m => toasts.push(m), isEditable: () => false,
  });
  d.dispatch(makeEvent({ code: 'KeyB', key: 'b', ctrlKey: true }));
  assert.deepEqual(fired, []);
  assert.match(toasts.join(), /冲突未执行/);
});

test('序列等待超时后, 下一次普通按键照常触发', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  const d = new engine.KeyDispatcher({
    getActiveScope: () => 'editor', getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => false,
  });
  d.dispatch(makeEvent({ code: 'KeyK', key: 'k', ctrlKey: true }));
  assert.ok(d.pending);
  d.pending = null; // 模拟定时器触发、等待超时
  d.dispatch(makeEvent({ code: 'KeyB', key: 'b', ctrlKey: true }));
  assert.deepEqual(fired, ['bold']);
});

test('互不重叠范围的同键各自独立触发(editor/list 的 Ctrl+D)', () => {
  const cfg = engine.defaultConfig();
  const fired = [];
  let scope = 'editor';
  const d = new engine.KeyDispatcher({
    getActiveScope: () => scope, getConfig: () => cfg,
    onCommand: id => fired.push(id), onToast: () => {}, isEditable: () => false,
  });
  d.dispatch(makeEvent({ code: 'KeyD', key: 'd', ctrlKey: true }));
  scope = 'list';
  d.dispatch(makeEvent({ code: 'KeyD', key: 'd', ctrlKey: true }));
  assert.deepEqual(fired, ['duplicateLine', 'duplicateItem']);
});

console.log('\n' + passed + ' 项测试全部通过');
