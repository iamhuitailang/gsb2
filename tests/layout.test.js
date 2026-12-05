/**
 * 纯 Node 运行：node tests/layout.test.js
 * 覆盖：自然分页、keep-with-next 整组换页、保留组溢出、强制分页优先级、
 * 冗余/失效分页诊断、完整性自检。
 */
import assert from 'node:assert/strict';
import { paginate, verifyIntegrity } from '../src/engine/layout.js';

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const B = (id, height, keepWithNext = false) => ({ id, height, keepWithNext });

test('自然分页：放不下的块移到下一页，顺序与内容不重不缺', () => {
  const blocks = [B('a', 40), B('b', 40), B('c', 40), B('d', 40)];
  const r = paginate(blocks, [], 100);
  assert.equal(r.totalPages, 2);
  assert.deepEqual(r.pages[0].items.map((i) => i.blockId), ['a', 'b']);
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['c', 'd']);
  const v = verifyIntegrity(blocks, r);
  assert.ok(v.ok);
  assert.equal(v.placedCount, 4);
});

test('keep-with-next：保留组在页底放不下时整组换到下一页，消除孤立标题', () => {
  // 页高 100：a(70) 后剩 30，标题 b(25)+正文 c(50) 同页组共 75 > 30 → b/c 整组换页
  const blocks = [B('a', 70), B('b', 25, true), B('c', 50), B('d', 40)];
  const r = paginate(blocks, [], 100);
  assert.deepEqual(r.pages[0].items.map((i) => i.blockId), ['a']);
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['b', 'c']);
  assert.ok(r.pages[1].items[1].keptWithPrevious);
  assert.ok(r.conflicts.every((c) => c.kind !== 'keep-overflow'));
  assert.ok(verifyIntegrity(blocks, r).ok);
});

test('keep-with-next：关闭保留后标题成为页尾孤行（复现样例场景）', () => {
  const blocks = [B('a', 80), B('title', 20, false), B('body', 60)];
  const r = paginate(blocks, [], 100);
  assert.deepEqual(r.pages[0].items.map((i) => i.blockId), ['a', 'title']);
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['body']);
});

test('keep-overflow：保留组比整页还高时报告规则与涉及块，仍完成分页', () => {
  const blocks = [B('a', 10), B('g1', 60, true), B('g2', 60, true), B('g3', 60, false)];
  const r = paginate(blocks, [], 100);
  const overflow = r.conflicts.find((c) => c.kind === 'keep-overflow');
  assert.ok(overflow, '必须产生 keep-overflow 诊断');
  assert.deepEqual(overflow.blockIds, ['g1', 'g2', 'g3']);
  assert.match(overflow.reason, /g1/);
  assert.match(overflow.reason, /g3/);
  assert.ok(verifyIntegrity(blocks, r).ok, '即使规则失败，内容也不能缺/重');
});

test('强制分页：在指定块后换页，后续页重新排版', () => {
  const blocks = [B('a', 30), B('b', 30), B('c', 30)];
  const r = paginate(blocks, [{ id: 'br1', afterBlockId: 'a' }], 100);
  assert.equal(r.totalPages, 2);
  assert.deepEqual(r.pages[0].items.map((i) => i.blockId), ['a']);
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['b', 'c']);
  assert.equal(r.pages[1].openedByBreak, 'a');
  assert.ok(r.conflicts.length === 0);
});

test('keep-conflict：强制分页切开保留组时显式分页优先并说明冲突', () => {
  const blocks = [B('a', 20), B('h', 20, true), B('p', 20), B('d', 20)];
  const r = paginate(blocks, [{ id: 'br1', afterBlockId: 'h' }], 100);
  const conflict = r.conflicts.find((c) => c.kind === 'keep-conflict');
  assert.ok(conflict);
  assert.equal(conflict.afterBlockId, 'h');
  assert.match(conflict.reason, /同页/);
  // 显式分页生效：p 从新页开始
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['p', 'd']);
  assert.ok(verifyIntegrity(blocks, r).ok);
});

test('break-redundant：分页点与自然分页重合/文档末尾时给出原因', () => {
  const blocks = [B('a', 90), B('b', 20), B('c', 20)];
  // a 之后自然就该换页（90+20>100），在 a 后加强制分页属于冗余
  const r1 = paginate(blocks, [{ id: 'br1', afterBlockId: 'a' }], 100);
  assert.ok(r1.conflicts.some((c) => c.kind === 'break-redundant' && c.afterBlockId === 'a'));

  // 文档末尾的分页只制造空白页
  const r2 = paginate(blocks, [{ id: 'br2', afterBlockId: 'c' }], 100);
  assert.ok(r2.conflicts.some((c) => c.kind === 'break-redundant' && c.afterBlockId === 'c'));
  assert.equal(r2.totalPages, 2, '空白尾页必须被移除');
});

test('break-stale：引用块被删除后，分页意图保留但诊断出位置与原因', () => {
  const blocks = [B('a', 30), B('b', 30)];
  const breaks = [
    { id: 'br1', afterBlockId: 'a' },
    { id: 'br2', afterBlockId: 'gone-block' },
  ];
  const r = paginate(blocks, breaks, 100);
  const stale = r.conflicts.find((c) => c.kind === 'break-stale');
  assert.ok(stale);
  assert.equal(stale.breakId, 'br2');
  assert.match(stale.reason, /gone-block/);
  // 有效的分页意图仍然生效（编辑意图按块 ID 复用）
  assert.equal(r.pages[1].openedByBreak, 'a');
});

test('跨纸张复用：同一组分页意图在不同页高下都能定位，失效的报冗余而非崩溃', () => {
  const blocks = [B('a', 30), B('b', 30), B('c', 30), B('d', 30)];
  const breaks = [{ id: 'br1', afterBlockId: 'b' }];
  const tall = paginate(blocks, breaks, 500); // 一页全放得下，分页仍生效
  assert.equal(tall.totalPages, 2);
  assert.deepEqual(tall.pages[0].items.map((i) => i.blockId), ['a', 'b']);
  const short = paginate(blocks, breaks, 45); // 页高很小，分页意图依然锚定在 b 后
  const flat = short.pages.flatMap((p) => p.items.map((i) => i.blockId));
  assert.deepEqual(flat, ['a', 'b', 'c', 'd']);
  assert.ok(verifyIntegrity(blocks, short).ok);
});

test('block-overflow：单块高于整页时诊断且不丢失', () => {
  const blocks = [B('a', 20), B('huge', 150)];
  const r = paginate(blocks, [], 100);
  assert.ok(r.conflicts.some((c) => c.kind === 'block-overflow' && c.blockId === 'huge'));
  assert.ok(verifyIntegrity(blocks, r).ok);
});

test('完整性自检能捕获缺失、重复与乱序', () => {
  const blocks = [B('a', 10), B('b', 10)];
  const good = paginate(blocks, [], 100);
  assert.ok(verifyIntegrity(blocks, good).ok);

  const missing = { pages: [{ items: [{ blockId: 'a' }] }] };
  const v1 = verifyIntegrity(blocks, missing);
  assert.equal(v1.ok, false);
  assert.deepEqual(v1.missing, ['b']);

  const dup = { pages: [{ items: [{ blockId: 'a' }, { blockId: 'a' }, { blockId: 'b' }] }] };
  const v2 = verifyIntegrity(blocks, dup);
  assert.deepEqual(v2.duplicated, ['a']);

  const reordered = { pages: [{ items: [{ blockId: 'b' }, { blockId: 'a' }] }] };
  assert.equal(verifyIntegrity(blocks, reordered).orderOk, false);
});

test('链式保留：多级标题连续 keep 时按链合并为一个保留组', () => {
  const blocks = [B('a', 80), B('h1', 10, true), B('h2', 10, true), B('p', 30, false)];
  const r = paginate(blocks, [], 100);
  // h1+h2+p 共 50，a 后只剩 20 → 整组换页
  assert.deepEqual(r.pages[0].items.map((i) => i.blockId), ['a']);
  assert.deepEqual(r.pages[1].items.map((i) => i.blockId), ['h1', 'h2', 'p']);
});

console.log(`\n${passed} 个引擎测试通过`);
if (process.exitCode) console.error('存在失败用例');
