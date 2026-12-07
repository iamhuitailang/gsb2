// 端到端走查：用内置剧本数据，把五条需求的关键路径串起来跑一遍。
// 运行：npx tsx src/engine/walkthrough.ts （仅开发期验证，不打进产物）
import { deriveState, deriveCompletion, retractionPreview, canSpeak } from './engine';
import { analyzeDivergence } from './divergence';
import { SCRIPTS } from '../data/scripts';
import { SAMPLE_REHEARSALS } from '../data/sampleRehearsals';
import type { Rehearsal, RehearsalEvent } from './types';

const main = SCRIPTS.find((s) => s.id === 'main')!;
const trap = SCRIPTS.find((s) => s.id === 'trap')!;
let n = 0;
const ev = (type: RehearsalEvent['type'], lineId: string): RehearsalEvent => ({
  id: `w${n++}`,
  type,
  lineId,
});
const mk = (scriptId: string, name: string, events: RehearsalEvent[]): Rehearsal => ({
  id: crypto.randomUUID(),
  scriptId,
  name,
  events,
  createdAt: Date.now(),
});
const line = (s: typeof main, id: string) => `${id}「${s.lines.find((l) => l.id === id)!.text}」`;

console.log('== 需求1：触发条件 / 可重复 / 同类接替 ==');
const empty = deriveState(main, []);
console.log('开场可抢先 L1/L2/L9:', canSpeak(empty, 'L1'), canSpeak(empty, 'L2'), canSpeak(empty, 'L9'));
console.log('等待句 L3 暂不可说, 原因:', empty.views.get('L3')!.block!.kind);
const afterL1 = deriveState(main, [ev('speak', 'L1')]);
console.log('说 L1 后放开 L3:', canSpeak(afterL1, 'L3'), '| L1 不可重复:', !canSpeak(afterL1, 'L1'));

console.log('\n== 需求2：撤下改口 + 已依赖后续的连带检查 ==');
const chain = [ev('speak', 'L1'), ev('speak', 'L3'), ev('speak', 'L4')];
console.log('撤 L1 的影响预检:', retractionPreview(main, chain, 'L1').map((id) => line(main, id)).join(' → '));
const retracted = deriveState(main, [...chain, ev('retract', 'L1')]);
console.log('撤后 L3/L4 悬空:', retracted.views.get('L3')!.orphaned, retracted.views.get('L4')!.orphaned);
console.log('补回 L1 后 L4 恢复:', deriveState(main, [...chain, ev('retract', 'L1'), ev('speak', 'L1')]).views.get('L4')!.grounded);

console.log('\n== 需求3：同一步分叉，定位首次遗漏分歧，状态不串 ==');
const shared = [ev('speak', 'L1'), ev('speak', 'L3')];
const branchA = mk('main', 'A-继续L4', [...shared, ev('speak', 'L4')]);
const branchB = mk('main', 'B-撤L3', [...shared, ev('retract', 'L3')]);
const div = analyzeDivergence(main, branchA, branchB);
console.log('共享前缀步数:', div.forkPrefixLength, '| 首次分歧在分叉后第', div.point!.stepFromFork, '步');
console.log('仅 B 遗漏:', div.point!.onlyInB.map((id) => line(main, id)).join('、'));
console.log('A 的 L4 仍完成（未被 B 串状态）:', deriveState(main, branchA.events).views.get('L4')!.grounded);

console.log('\n== 需求4：互相等待可追因；移除句留回顾但不参加新场次 ==');
console.log('L7/L8 死锁原因:', empty.views.get('L7')!.block);
const removed = deriveState(main, [ev('speak', 'L1'), ev('remove', 'L3')]);
const compRemoved = deriveCompletion(removed);
console.log('L3 移除后不可说:', !canSpeak(removed, 'L3'), '| 计入 removedMandatory:', compRemoved.removedMandatory, '| everSpoken 留回顾:', removed.views.get('L3')!.everSpoken !== undefined);

console.log('\n== 需求5：固定例子三句看似读完却漏一条 + 完成态/待说原因持久化 ==');
const sampleEvents = SAMPLE_REHEARSALS.find((s) => s.scriptId === 'trap')!.events;
const trapState = deriveState(trap, sampleEvents);
const trapComp = deriveCompletion(trapState);
console.log('三句都念过又撤 T3；遗漏:', trapComp.missing.map((m) => line(trap, m.lineId)).join('、'));
console.log('T3 留在回顾(everSpoken):', trapState.views.get('T3')!.everSpoken, '| 待说原因:', trapComp.missing[0].reason.kind, '| 现在可补说:', canSpeak(trapState, 'T3'));
const persisted = JSON.parse(JSON.stringify(mk('trap', 'p', sampleEvents))) as Rehearsal;
const restored = deriveCompletion(deriveState(trap, persisted.events));
console.log('序列化还原后完成态一致:', JSON.stringify(restored) === JSON.stringify(trapComp));
