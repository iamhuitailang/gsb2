import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGuideDrag,
  commitTemplateGuideChange,
  createDocument,
  createLabel,
  elementLocalRect,
  elementOverflow,
  elementText,
  labelGuideLocal,
  listExceptions,
  moveElementException,
  planGuideDrag,
  previewTemplateGuideChange,
  restoreException,
  setLabelText,
  toggleLock,
} from '../src/state.js';

let doc;
beforeEach(() => {
  doc = createDocument();
});

test('两款模板尺寸不同但共享参考线 id 与元素 key', () => {
  const ids = doc.templates.map((t) => t.id).sort();
  assert.deepEqual(ids, ['tpl-large', 'tpl-small']);
  const large = doc.templates.find((t) => t.id === 'tpl-large');
  const small = doc.templates.find((t) => t.id === 'tpl-small');
  assert.notEqual(large.w, small.w);
  assert.deepEqual(Object.keys(large.elements), Object.keys(small.elements));
});

test('参考线解析优先级：展签 override > 模板 override > 模板默认', () => {
  const label = createLabel(doc, 'tpl-large', 0, 0);
  assert.equal(labelGuideLocal(doc, label, 'g-v-left'), 12);
  label.templateOverrides.guides['g-v-left'] = 15;
  assert.equal(labelGuideLocal(doc, label, 'g-v-left'), 15);
  label.guideOverrides['g-v-left'] = 20;
  assert.equal(labelGuideLocal(doc, label, 'g-v-left'), 20);
});

test('批量拖参考线：锁定展签与已有例外的展签不跟随，并分类返回', () => {
  const a = createLabel(doc, 'tpl-large', 0, 0); // 普通
  const b = createLabel(doc, 'tpl-large', 0, 100); // 锁定
  b.locked = true;
  const c = createLabel(doc, 'tpl-large', 0, 200); // 手调过该参考线
  c.guideOverrides['g-v-left'] = 30;
  doc.labels.push(a, b, c);

  const plan = planGuideDrag(doc, 'g-v-left', [a.id, b.id, c.id]);
  assert.deepEqual(plan.followers, [a.id]);
  assert.deepEqual(plan.locked, [b.id]);
  assert.deepEqual(plan.excepted, [c.id]);

  applyGuideDrag(doc, 'g-v-left', plan.followers, 8);
  assert.equal(labelGuideLocal(doc, a, 'g-v-left'), 20); // 12+8
  assert.equal(labelGuideLocal(doc, b, 'g-v-left'), 12); // 锁定不动
  assert.equal(labelGuideLocal(doc, c, 'g-v-left'), 30); // 例外保留
});

test('拖动参考线后元素跟随锚点移动，超出边界可检出', () => {
  const label = createLabel(doc, 'tpl-large', 0, 0);
  doc.labels.push(label);
  applyGuideDrag(doc, 'g-h-desc', [label.id], 30); // 52 -> 82，说明元素顶部到 82，h=20 -> 底部 102 > 80
  const r = elementLocalRect(doc, label, 'desc');
  assert.equal(r.y, 82);
  const overflow = elementOverflow(doc, label, 'desc');
  assert.ok(overflow);
  assert.ok(overflow.bottom > 0);
});

test('模板参考线改动预览：列出覆盖位置，手调与锁定项被标记', () => {
  const a = createLabel(doc, 'tpl-large', 10, 10);
  const b = createLabel(doc, 'tpl-large', 10, 110);
  b.guideOverrides['g-v-left'] = 25;
  const c = createLabel(doc, 'tpl-large', 10, 210);
  c.locked = true;
  doc.labels.push(a, b, c);

  const preview = previewTemplateGuideChange(doc, 'tpl-large', 'g-v-left', 18);
  const byId = Object.fromEntries(preview.map((p) => [p.labelId, p]));
  assert.equal(byId[a.id].willOverride, true);
  assert.equal(byId[a.id].from, 22); // 10 + 12
  assert.equal(byId[a.id].to, 28);   // 10 + 18
  assert.equal(byId[b.id].keptException, true);
  assert.equal(byId[c.id].locked, true);
});

test('提交模板改动：普通展签跟随，选择保留的展签把旧位置固化为模板级例外', () => {
  const a = createLabel(doc, 'tpl-large', 0, 0);
  const b = createLabel(doc, 'tpl-large', 0, 100);
  doc.labels.push(a, b);
  commitTemplateGuideChange(doc, 'tpl-large', 'g-v-left', 18, [b.id]);
  assert.equal(labelGuideLocal(doc, a, 'g-v-left'), 18); // 跟随新模板
  assert.equal(labelGuideLocal(doc, b, 'g-v-left'), 12); // 保留旧位置
  assert.equal(b.templateOverrides.guides['g-v-left'], 12);
});

test('文字编辑生成文字例外，恢复后回到模板默认文字', () => {
  const label = createLabel(doc, 'tpl-large', 0, 0);
  doc.labels.push(label);
  setLabelText(doc, label, 'title', '自定义标题');
  assert.equal(elementText(doc, label, 'title'), '自定义标题');
  const items = listExceptions(doc, label);
  assert.ok(items.some((i) => i.kind === 'text' && i.id === 'title'));
  restoreException(doc, label, 'text', 'title');
  assert.equal(elementText(doc, label, 'title'), '展品标题');
});

test('元素级位移可逐项恢复，锁定展签拒绝位移', () => {
  const label = createLabel(doc, 'tpl-large', 0, 0);
  doc.labels.push(label);
  assert.equal(moveElementException(doc, label, 'desc', 2, 4), true);
  assert.deepEqual(label.elementExceptions.desc, { dx: 2, dy: 4 });
  toggleLock(label);
  assert.equal(moveElementException(doc, label, 'desc', 2, 4), false);
  toggleLock(label);
  restoreException(doc, label, 'element', 'desc');
  assert.equal(label.elementExceptions.desc, undefined);
});
