const assert = require('assert');
const S = require('../solver.js');

// ---- 内置示例: A∈[10,12], B≥A+2, C≤14 且 C≥B+1 ----
const events = [
  { id: 'A', min: 10, max: 12 },
  { id: 'B', min: null, max: null },
  { id: 'C', min: null, max: 14 },
];
const rels = [
  { id: 'r1', from: 'A', to: 'B', gap: 2 },
  { id: 'r2', from: 'B', to: 'C', gap: 1 },
];

let r = S.solve(events, rels);
assert(r.feasible, 'sample should be feasible');
assert.strictEqual(r.derived.A.lower.value, 10);
assert.strictEqual(r.derived.A.upper.value, 11, 'A 最晚只能到 11 年');
assert.strictEqual(r.derived.B.lower.value, 12);
assert.strictEqual(r.derived.B.upper.value, 13);
assert.strictEqual(r.derived.C.lower.value, 13);
assert.strictEqual(r.derived.C.upper.value, 14);

// A 上界的出处链应包含两段间隔证词与 C 的上界记录
{
  const srcs = r.derived.A.upper.chain.map(e => e.src);
  assert(srcs.some(s => s.kind === 'relation' && s.id === 'r1'));
  assert(srcs.some(s => s.kind === 'relation' && s.id === 'r2'));
  assert(srcs.some(s => s.kind === 'bound' && s.eventId === 'C' && s.end === 'max'));
}

// ---- 锁定 A=12: 两段间隔与 C 上界冲突 ----
const locked = events.map(e => (e.id === 'A' ? { ...e, min: 12, max: 12 } : e));
r = S.solve(locked, rels);
assert(!r.feasible, 'locking A=12 should conflict');
{
  const srcs = r.conflicts[0].map(e => e.src);
  assert(srcs.some(s => s.kind === 'relation' && s.id === 'r1'), 'chain mentions A→B gap');
  assert(srcs.some(s => s.kind === 'relation' && s.id === 'r2'), 'chain mentions B→C gap');
  assert(srcs.some(s => s.kind === 'bound' && s.eventId === 'C' && s.end === 'max'), 'chain mentions C upper bound');
  assert(srcs.some(s => s.kind === 'bound' && s.eventId === 'A' && s.end === 'min'), 'chain mentions A lower bound');
}

// ---- 暂时排除证词二后恢复可行 ----
r = S.solve(locked, [rels[0], { ...rels[1], excluded: true }]);
assert(r.feasible, 'excluding r2 restores feasibility');
assert.strictEqual(r.derived.B.lower.value, 14);

// ---- 两端皆未知: 年份保持未知 ----
r = S.solve([{ id: 'X', min: null, max: null }], []);
assert(r.feasible);
assert.strictEqual(r.derived.X.lower, null);
assert.strictEqual(r.derived.X.upper, null);

// ---- 只有相对顺序: 年份未知但顺序被确定 ----
r = S.solve(
  [{ id: 'X', min: null, max: null }, { id: 'Y', min: null, max: null }],
  [{ id: 'r', from: 'X', to: 'Y', gap: 1 }]
);
assert(r.feasible);
assert.strictEqual(r.derived.X.lower, null);
assert.strictEqual(r.derived.Y.upper, null);
assert.strictEqual(r.ambiguousPairs.length, 0, 'X→Y order is fixed');

// ---- 多种可行顺序时保留歧义 ----
r = S.solve([{ id: 'X', min: 1, max: 5 }, { id: 'Y', min: 2, max: 6 }], []);
assert.strictEqual(r.ambiguousPairs.length, 1, 'X,Y order stays ambiguous');

// ---- 间隔沿链传播 ----
r = S.solve(
  [{ id: 'X', min: 1, max: 5 }, { id: 'Y', min: null, max: null }],
  [{ id: 'r', from: 'X', to: 'Y', gap: 3 }]
);
assert.strictEqual(r.derived.Y.lower.value, 4, 'Y ≥ X+3 propagates from X lower bound');
assert.strictEqual(r.derived.Y.upper, null);

// ---- 事件自身 min>max 也算冲突 ----
r = S.solve([{ id: 'X', min: 12, max: 10 }], []);
assert(!r.feasible);

console.log('all solver tests passed');
