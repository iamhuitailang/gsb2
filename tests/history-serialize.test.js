import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History, takeSnapshot } from '../src/history.js';
import { applyGuideDrag, createDocument, createLabel, labelGuideLocal, moveElementException } from '../src/state.js';
import { exportDocument, importDocument, verifyRoundTrip } from '../src/serialize.js';
import { createSampleDocument } from '../src/sample.js';

test('撤销批量参考线改动时，guideOverrides 例外配置一起恢复', () => {
  const doc = createDocument();
  const label = createLabel(doc, 'tpl-large', 0, 0);
  doc.labels.push(label);
  const history = new History();
  history.push(takeSnapshot(doc));

  applyGuideDrag(doc, 'g-v-left', [label.id], 10);
  history.push(takeSnapshot(doc));
  assert.equal(labelGuideLocal(doc, label, 'g-v-left'), 22);

  const undone = history.undo();
  assert.equal(labelGuideLocal(undone, undone.labels[0], 'g-v-left'), 12);
  assert.deepEqual(undone.labels[0].guideOverrides, {});

  const redone = history.redo();
  assert.equal(labelGuideLocal(redone, redone.labels[0], 'g-v-left'), 22);
});

test('取消拖动（不入栈）不改变历史，恢复快照后状态回到拖动前', () => {
  const doc = createDocument();
  const label = createLabel(doc, 'tpl-large', 0, 0);
  doc.labels.push(label);
  const history = new History();
  history.push(takeSnapshot(doc));
  const before = takeSnapshot(doc);

  // 模拟拖动过程中的临时改动，随后取消：用拖动前快照整体恢复，且不入栈
  applyGuideDrag(doc, 'g-v-left', [label.id], 10);
  assert.equal(labelGuideLocal(doc, label, 'g-v-left'), 22);
  Object.assign(doc, before);
  assert.equal(labelGuideLocal(doc, doc.labels[0], 'g-v-left'), 12);
  assert.deepEqual(doc.labels[0].guideOverrides, {});
  assert.equal(history.size(), 1);
  assert.equal(history.canUndo(), false);
});

test('完整往返：含锁定/手调/普通展签，文字内容与元素对齐位置全部保留', () => {
  const doc = createSampleDocument();
  const exported = exportDocument(doc);
  const result = verifyRoundTrip(exported);
  assert.equal(result.ok, true, `往返校验失败: ${JSON.stringify(result.failures)}`);
  assert.ok(result.checks >= 20);

  // 锁定状态保留
  const reimported = importDocument(exported);
  const locked = reimported.labels.filter((l) => l.locked);
  assert.equal(locked.length, 1);

  // 手调展签的参考线例外与元素级例外都保留
  const manual = reimported.labels.find((l) => l.guideOverrides['g-v-left'] !== undefined);
  assert.ok(manual);
  assert.equal(manual.guideOverrides['g-v-left'], 20);
  assert.deepEqual(manual.elementExceptions.desc, { dx: 2, dy: 4 });
});

test('导入后再次导出产生等价快照（幂等）', () => {
  const doc = createSampleDocument();
  const first = exportDocument(doc);
  const second = exportDocument(importDocument(first));
  const r1 = verifyRoundTrip(first);
  const r2 = verifyRoundTrip(second);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(second.labels.length, first.labels.length);
});

test('错误 schema 与缺字段被拒绝', () => {
  assert.throws(() => importDocument({ schema: 'nope' }), /不支持的文件格式/);
  assert.throws(
    () => importDocument({ schema: 'label-layout-editor/1', labels: [], templates: [] }),
    /数值字段非法/,
  );
});

test('元素级位移在往返后位置保持', () => {
  const doc = createDocument();
  const label = createLabel(doc, 'tpl-large', 15, 25);
  moveElementException(doc, label, 'title', -3, 6);
  doc.labels.push(label);
  const result = verifyRoundTrip(exportDocument(doc));
  assert.equal(result.ok, true);
});
