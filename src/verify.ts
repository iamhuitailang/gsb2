/**
 * 小样核算脚本：npm run verify
 * 用内置 100 格小样核对每类留白的分配，任何一条不符即退出码 1。
 */
import { layout } from './engine.js';
import type { LessonDoc, PageSetup } from './model.js';
import { SAMPLE_DOC, defaultSetup } from './sample.js';

let failures = 0;

function check(name: string, actual: number, expected: number): void {
  const ok = Math.abs(actual - expected) < 0.05;
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: 期望 ${expected}，实得 ${actual}`);
}

function checkTrue(name: string, cond: boolean): void {
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
}

const setup1col: PageSetup = { ...defaultSetup(210), columns: 1 };

// ---- 情形一：压缩。固定 90，可用 10，理想 18 → 同组两段各省 4 ----
const r1 = layout(SAMPLE_DOC, setup1col);
const w1 = r1.placed.find((p) => p.block.id === 'w1');
const w2 = r1.placed.find((p) => p.block.id === 'w2');
console.log('== 情形一：100 格栏，三个已知块高 30/45/15，两段同组留白（压缩） ==');
check('留白① 分得', w1?.height ?? -1, 6);
check('留白② 分得', w2?.height ?? -1, 4);
check('第1栏已用', r1.columns[0]?.used ?? -1, 100);
check('第1栏剩余', r1.columns[0]?.remainder ?? -1, 0);
checkTrue('无冲突', r1.conflicts.length === 0);
const rep1 = r1.columns[0];
check('报表：留白①省', rep1?.spaces.find((s) => s.id === 'w1')?.saved ?? -1, 4);
check('报表：留白②省', rep1?.spaces.find((s) => s.id === 'w2')?.saved ?? -1, 4);
checkTrue(
  '报表含手工与自动两类来源',
  (rep1?.spaces.some((s) => s.origin === 'manual') ?? false) &&
    (rep1?.spaces.some((s) => s.origin === 'auto') ?? false),
);

// ---- 情形二：撑高。第三块改为 5 格、栏后再跟一块 90 格 → 首栏可用 20 > 理想 18，同组各撑 1 ----
const stretchDoc: LessonDoc = {
  ...SAMPLE_DOC,
  blocks: [
    ...SAMPLE_DOC.blocks.map((b) => (b.id === 'sC' ? { ...b, heightUnits: 5 } : b)),
    { kind: 'solid', id: 'sD', label: '后续块（已知高 90 格）', heightUnits: 90 },
  ],
};
const r2 = layout(stretchDoc, setup1col);
console.log('== 情形二：首栏固定 80，可用 20 > 理想 18（非末栏撑高） ==');
check('留白① 撑到', r2.placed.find((p) => p.block.id === 'w1')?.height ?? -1, 11);
check('留白② 撑到', r2.placed.find((p) => p.block.id === 'w2')?.height ?? -1, 9);
check('第1栏已用', r2.columns[0]?.used ?? -1, 100);

// ---- 情形三：题注与图之间夹了 10 格留白，限 4 格 → 必须报冲突而不是删空白 ----
const capDoc: LessonDoc = {
  title: '题注距离',
  blocks: [
    { kind: 'figure', id: 'f', label: '图', heightUnits: 20 },
    { kind: 'space', id: 'w', label: '手工留白', min: 10, ideal: 10, max: 10, origin: 'manual' },
    { kind: 'caption', id: 'c', label: '题注', text: '图1 示意', figureId: 'f', maxDistance: 4 },
  ],
};
const r3 = layout(capDoc, setup1col);
console.log('== 情形三：题注与图相距 10 格 > 限 4 格 ==');
checkTrue('报 caption-far 冲突', r3.conflicts.some((c) => c.code === 'caption-far'));
check('留白未被删光（仍 10 格）', r3.placed.find((p) => p.block.id === 'w')?.height ?? -1, 10);

// ---- 情形四：固定版心超出栏容量 → 明确冲突 ----
const lockDoc: LessonDoc = {
  title: '锁定溢出',
  blocks: [
    { kind: 'solid', id: 'L', label: '锁定块', heightUnits: 30, locked: { column: 0, y: 80 } },
  ],
};
const r4 = layout(lockDoc, setup1col);
console.log('== 情形四：锁定块 80+30 > 100 ==');
checkTrue('报 locked-overflow 冲突', r4.conflicts.some((c) => c.code === 'locked-overflow'));

// ---- 情形五：跨栏续接，旧栏的上一块登记在案 ----
const contDoc: LessonDoc = {
  title: '跨栏续接',
  blocks: [
    { kind: 'solid', id: 'a', label: '上篇', heightUnits: 60 },
    { kind: 'solid', id: 'b', label: '中间块', heightUnits: 50 },
    { kind: 'solid', id: 'c', label: '下篇', heightUnits: 10, continuesFrom: 'a' },
  ],
};
const r5 = layout(contDoc, setup1col);
console.log('== 情形五：60 + 50 装不下，下篇落第2栏 ==');
checkTrue(
  '续接关系 上篇(栏1) → 下篇(栏2)',
  r5.continuations.some((c) => c.fromId === 'a' && c.toId === 'c' && c.fromColumn === 0 && c.toColumn === 1),
);

// ---- 情形六：两种纸宽输出，小样块高给定，分配应与纸宽无关 ----
const rA = layout(SAMPLE_DOC, { ...defaultSetup(210), columns: 1 });
const rB = layout(SAMPLE_DOC, { ...defaultSetup(184), columns: 1 });
console.log('== 情形六：纸宽A(210) / 纸宽B(184) 小样分配一致 ==');
check(
  '纸宽B 留白① 分得',
  rB.placed.find((p) => p.block.id === 'w1')?.height ?? -1,
  rA.placed.find((p) => p.block.id === 'w1')?.height ?? -2,
);
check(
  '纸宽B 留白② 分得',
  rB.placed.find((p) => p.block.id === 'w2')?.height ?? -1,
  rA.placed.find((p) => p.block.id === 'w2')?.height ?? -2,
);

console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项不符 ❌`);
process.exit(failures === 0 ? 0 : 1);
