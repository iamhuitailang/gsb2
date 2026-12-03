/*
 * engine.test.js — 零依赖 Node 测试: node tests/engine.test.js
 * 覆盖: 内置主题对比度基线、literal/ref 解析、循环检测、反向依赖、
 *       层优先级、批量差异、导入导出往返、非法输入处理。
 */
'use strict';

const assert = require('assert');
const T = require('../js/tokens.js');
const E = require('../js/engine.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (err) { console.error('  ✗ ' + name + '\n    ' + err.message); process.exitCode = 1; }
}

console.log('1. WCAG 基础工具');
test('contrastRatio: 黑/白 = 21:1', () => {
  assert.strictEqual(Math.round(E.contrastRatio('#000000', '#ffffff') * 100) / 100, 21);
});
test('contrastRatio: 同色 = 1:1', () => {
  assert.strictEqual(E.contrastRatio('#175cd3', '#175cd3'), 1);
});
test('hexToRgb 解析', () => {
  assert.deepStrictEqual(E.hexToRgb('#ffffff'), { r: 255, g: 255, b: 255 });
  assert.strictEqual(E.hexToRgb('#fff'), null);
});

console.log('2. 三套内置主题必须零错误, 且对比度全部达标');
Object.keys(T.BUILTIN_THEMES).forEach((themeName) => {
  test(themeName + ' 主题: 无解析错误', () => {
    const report = E.validate(themeName, []);
    assert.deepStrictEqual(report.errors, []);
  });
  test(themeName + ' 主题: WCAG AA 对比度全部达标', () => {
    const report = E.validate(themeName, []);
    assert.deepStrictEqual(report.warnings, [], report.warnings.map((w) => w.detail).join(' | '));
  });
});

console.log('3. literal 与 ref 解析');
test('基础 literal 解析带回来源层', () => {
  const r = E.resolveRole('text.main', E.buildStack('light', []));
  assert.strictEqual(r.color, '#1f2937');
  assert.strictEqual(r.type, 'literal');
  assert.strictEqual(r.source.kind, 'base');
});
test('link.text 引用 accent.primary, 类型为 ref 且颜色一致', () => {
  const r = E.resolveRole('link.text', E.buildStack('light', []));
  assert.strictEqual(r.type, 'ref');
  assert.strictEqual(r.color, '#175cd3');
  assert.deepStrictEqual(r.refChain, ['link.text', 'accent.primary']);
});
test('覆盖层优先于基础值, 并记录来源层', () => {
  const layers = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'literal', value: '#ff0000' } } }];
  const r = E.resolveRole('text.main', E.buildStack('light', layers));
  assert.strictEqual(r.color, '#ff0000');
  assert.strictEqual(r.source.layerId, 'l1');
});
test('上层覆盖下层', () => {
  const layers = [
    { id: 'l1', name: 'L1', entries: { 'text.main': { type: 'literal', value: '#111111' } } },
    { id: 'l2', name: 'L2', entries: { 'text.main': { type: 'literal', value: '#222222' } } }
  ];
  const r = E.resolveRole('text.main', E.buildStack('light', layers));
  assert.strictEqual(r.color, '#222222');
});
test('非法 hex 报 malformed', () => {
  const layers = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'literal', value: 'red' } } }];
  const r = E.resolveRole('text.main', E.buildStack('light', layers));
  assert.strictEqual(r.error.kind, 'malformed');
});

console.log('4. 循环与缺失引用');
test('自引用被识别为循环并给出链路', () => {
  const layers = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'ref', value: 'text.main' } } }];
  const r = E.resolveRole('text.main', E.buildStack('light', layers));
  assert.strictEqual(r.error.kind, 'cycle');
  assert.deepStrictEqual(r.error.chain, ['text.main', 'text.main']);
});
test('A→B→A 循环检测', () => {
  const layers = [{
    id: 'l1', name: 'L1', entries: {
      'text.main': { type: 'ref', value: 'text.muted' },
      'text.muted': { type: 'ref', value: 'text.main' }
    }
  }];
  const report = E.validate('light', layers);
  assert.strictEqual(report.errors.length, 2);
  assert.ok(report.errors.every((e) => e.kind === 'cycle'));
  assert.ok(report.errors[0].components.some((c) => c.id === 'page-header'));
});
test('引用不存在的角色报 unresolved', () => {
  const layers = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'ref', value: 'ghost.role' } } }];
  const r = E.resolveRole('text.main', E.buildStack('light', layers));
  assert.strictEqual(r.error.kind, 'unresolved');
});

console.log('5. 反向依赖与受影响组件');
test('改 accent.primary 会传递影响 link.text', () => {
  const deps = E.reverseDependents('accent.primary', 'light', []);
  assert.ok(deps.includes('accent.primary'));
  assert.ok(deps.includes('link.text'));
});
test('affectedComponents 给出组件与经由角色', () => {
  const affected = E.affectedComponents('accent.primary', 'light', []);
  const form = affected.components.find((c) => c.id === 'form-card');
  assert.ok(form);
  assert.ok(form.via.includes('link.text'));
});
test('text.main 与 alert.warning.text 互不依赖(同色不同角色)', () => {
  const layers = [{
    id: 's', name: '样例', entries: {
      'alert.warning.text': { type: 'literal', value: '#b54708' },
      'text.main': { type: 'literal', value: '#b54708' }
    }
  }];
  const deps = E.reverseDependents('alert.warning.text', 'light', layers);
  assert.ok(!deps.includes('text.main'));
});

console.log('6. 对比度校验');
test('低对比的文字产生 warning 并定位到组件/槽位', () => {
  const layers = [{
    id: 'l1', name: 'L1', entries: {
      'text.main': { type: 'literal', value: '#f2f4f7' }, // 浅灰 on 白
      'surface.input': { type: 'literal', value: '#ffffff' }
    }
  }];
  const report = E.validate('light', layers);
  assert.ok(report.warnings.some((w) => w.role === 'text.main' && w.component === 'form-card'));
  assert.ok(report.warnings.every((w) => w.ratio < w.minimum));
});
test('warning 不阻断导出判断, error 阻断', () => {
  const warnLayers = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'literal', value: '#f2f4f7' } } }];
  assert.strictEqual(E.validate('light', warnLayers).errors.length, 0);
  const errLayers = [{ id: 'l2', name: 'L2', entries: { 'text.main': { type: 'ref', value: 'text.main' } } }];
  assert.ok(E.validate('light', errLayers).errors.length > 0);
});

console.log('7. 差异比对');
test('diffEntries 区分新增/删除/修改', () => {
  const before = {
    'text.main': { type: 'literal', value: '#111111' },
    'text.muted': { type: 'literal', value: '#444444' }
  };
  const after = {
    'text.main': { type: 'literal', value: '#222222' },
    'link.text': { type: 'ref', value: 'accent.primary' }
  };
  const d = E.diffEntries(before, after);
  assert.deepStrictEqual(d.added.map((x) => x.role), ['link.text']);
  assert.deepStrictEqual(d.removed.map((x) => x.role), ['text.muted']);
  assert.deepStrictEqual(d.changed.map((x) => x.role), ['text.main']);
});
test('ref 与 literal 即使值字符串相同也算修改', () => {
  const d = E.diffEntries(
    { 'link.text': { type: 'literal', value: '#175cd3' } },
    { 'link.text': { type: 'ref', value: 'accent.primary' } }
  );
  assert.strictEqual(d.changed.length, 1);
});
test('diffResolved 按最终颜色比较两套解析', () => {
  const before = [];
  const after = [{ id: 'l1', name: 'L1', entries: { 'text.main': { type: 'literal', value: '#0b1220' } } }];
  const d = E.diffResolved(E.resolveAll('light', before), E.resolveAll('light', after));
  assert.deepStrictEqual(d.map((x) => x.role), ['text.main']);
});

console.log('8. 导出 / 导入往返');
test('导出再导入, 三套主题逐角色颜色一致', () => {
  const layers = [{
    id: 'l1', name: '往返层', entries: {
      'text.main': { type: 'literal', value: '#102030' },
      'link.text': { type: 'ref', value: 'accent.primary' }
    }
  }];
  const payload = E.exportTheme(layers, { test: true });
  const result = E.importTheme(JSON.parse(JSON.stringify(payload)));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.layers.length, 1);
  Object.keys(T.BUILTIN_THEMES).forEach((themeName) => {
    const resolved = E.resolveAll(themeName, result.layers);
    T.ROLE_NAMES.forEach((role) => {
      assert.strictEqual(resolved[role].color, payload.resolvedSnapshot[themeName].colors[role],
        themeName + '/' + role);
    });
  });
});
test('导入时忽略非法条目并逐条报错', () => {
  const payload = {
    format: 'theme-debugger', version: 1,
    layers: [{
      name: '脏数据',
      entries: {
        'text.main': { type: 'literal', value: 'nope' },
        'unknown.role': { type: 'literal', value: '#ffffff' },
        'text.muted': { type: 'literal', value: '#667085' }
      }
    }]
  };
  const result = E.importTheme(payload);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 2);
  assert.deepStrictEqual(Object.keys(result.layers[0].entries), ['text.muted']);
});
test('parseEntries 支持字符串简写与 ref 对象', () => {
  const r = E.parseEntries({
    'text.main': '#123456',
    'link.text': { type: 'ref', value: 'accent.primary' }
  });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.entries['text.main'], { type: 'literal', value: '#123456' });
  assert.deepStrictEqual(r.entries['link.text'], { type: 'ref', value: 'accent.primary' });
});

console.log('9. 需求 5 场景: 只改警告文字, 普通文字不动');
test('同色样例修改 alert.warning.text 后 text.main 保持原值', () => {
  const layers = [{ id: 's', name: '样例', entries: JSON.parse(JSON.stringify(T.SAME_COLOR_SAMPLE.entries)) }];
  const before = E.resolveAll('light', layers);
  assert.strictEqual(before['alert.warning.text'].color, before['text.main'].color);
  layers[0].entries['alert.warning.text'] = JSON.parse(JSON.stringify(T.SAME_COLOR_SAMPLE.tweak.entry));
  const after = E.resolveAll('light', layers);
  assert.strictEqual(after['alert.warning.text'].color, T.SAME_COLOR_SAMPLE.tweak.entry.value);
  assert.strictEqual(after['text.main'].color, T.SAME_COLOR_SAMPLE.entries['text.main'].value);
  assert.notStrictEqual(after['alert.warning.text'].color, after['text.main'].color);
});

console.log('\n' + (process.exitCode ? '存在失败用例' : passed + ' 个用例全部通过'));
