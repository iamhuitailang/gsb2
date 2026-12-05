import { DEFAULT_COSTS, KnotEngine } from './domain/engine.js';
import {
  macroPrecheckFailures,
  sampleLockSlotConflict,
  sampleMacroReuse,
  samplePassThroughVsLock,
  sampleSegmentConflict,
  sampleSegmentConflictResolved,
  sampleSegmentConflictViaMacro,
  standardPoles,
  standardRopes,
} from './domain/samples.js';
import { renderRingUsage, renderRun } from './domain/render.js';
import type { Action } from './domain/types.js';

function h1(title: string): void {
  console.log(`\n${'═'.repeat(72)}\n${title}\n${'═'.repeat(72)}`);
}

// ── 要求 1：编号杆 + 长短绳，拿起/过孔/系紧/放松，每步呈现动作前后系点关系 ──
h1('演练 1｜基础记号串：每步同时给出动作前 / 动作后的系点关系');
{
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'loosen', ropeId: 'R1', poleId: 'P1', ringNo: 1 },
  ];
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  const summary = engine.run(actions);
  console.log(renderRun('记号串：' + summary.steps.map((s) => s.notation).join('  '), engine, engine.getViewSteps()));
}

// ── 要求 2：两绳经过同一环，环只有一个锁紧位；借道可见、可查是谁在用 ──
h1('演练 2｜同一环：R2 借道穿过，R1 真占位系紧');
{
  const { engine } = samplePassThroughVsLock();
  console.log(renderRingUsage(engine, 'P1', 2));
  console.log('  → 锁位只有一个：R2 的路径穿过却不占锁位，仍能查到它在用这一环');
}

// ── 要求 3：中间改端后标记后续引用；恢复历史步骤核对剩余绳长 ──
h1('演练 3｜中间改成从另一端穿，后续引用被标出；历史快照核对剩余绳长');
{
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'loosen', ropeId: 'R1', poleId: 'P1', ringNo: 1 },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 2 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 2 },
  ];
  const engine = new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
  engine.run(actions);
  console.log('原始记号串：' + engine.getSteps().map((s) => s.notation).join('  '));
  const { engine: amended, failure } = engine.amendEndSwitch(2);
  console.log(`把第 2 步改为 B 端穿${failure ? `（重放在第 ${failure.seq} 步失败：${failure.errorCode}）` : ''}：`);
  for (const rec of amended.getSteps()) {
    const mark = rec.flags.map((f) => ` ⚑${f.kind}`).join('');
    console.log(`  第${rec.seq}步 ${rec.notation}${rec.ok ? '' : ' ✗' + rec.errorCode}${mark}`);
    for (const f of rec.flags) console.log(`      └ ${f.detail}`);
  }
  console.log('\n历史核对（恢复到第 3 步执行后的快照）：');
  const old = engine.restore(3);
  for (const r of Object.values(old.ropes)) {
    console.log(`  ${r.id} 剩余 ${r.length - r.used}（总长 ${r.length}，已用 ${r.used}）`);
  }
  const now = engine.remainingRope('R1');
  console.log(`当前（第 6 步后）：R1 剩余 ${now.remaining}（总长 ${now.length}，已用 ${now.used}）`);
}

// ── 要求 4：打包到另一根杆试用；编号不匹配 / 绳不够长从第一次出错停下 ──
h1('演练 4｜准备动作打包，在另一根杆上试用');
{
  const macro = sampleMacroReuse();
  console.log('bundle「' + macro.bundle.name + '」预览（P1 环号 1 → P3 环号 2）：');
  console.log(
    '  ' +
      macro.previewOnP3
        .map((a) => (a.poleId ? `${a.type}@${a.poleId}-${a.ringNo}` : `${a.type}@${a.ropeId}.${a.end}`))
        .join(' → '),
  );
  console.log(`试用结果：ok=${macro.ok.ok}，执行 ${macro.ok.appliedCount} 步，目标环状态：`);
  console.log(renderRingUsage(macro.ok.engine, 'P3', 2));

  console.log('\n同一份 bundle 的两种误用（预检查阶段第一次出错即停，不产生任何步骤）：');
  for (const { name, run } of macroPrecheckFailures()) {
    try {
      run();
    } catch (e) {
      console.log(`  [${name}] ${(e as Error).message}`);
    }
  }
}

// ── 要求 5：内置借道/占位样例 + 两种冲突；全程只跑规则 ──
h1('演练 5｜冲突样例：锁紧位冲突 与 同段绳被两个后续动作同时使用');
{
  const lockConflict = sampleLockSlotConflict();
  console.log(
    `锁紧位冲突：第 ${lockConflict.failureSeq} 步停下（LOCK_SLOT_TAKEN），前 ${lockConflict.failureSeq - 1} 步已生效`,
  );
  console.log(renderRingUsage(lockConflict.engine, 'P2', 1));

  const segConflict = sampleSegmentConflict();
  console.log(
    `同段绳冲突：线性序列在第 ${segConflict.failureSeq} 步停下（SEGMENT_BUSY），目标环锁位其实是空的`,
  );
  console.log(`  原因：${segConflict.engine.getLastFailure()?.message}`);

  const viaMacro = sampleSegmentConflictViaMacro();
  console.log(
    `打包形态：同一 bundle 两次试用，第一次 ok=${viaMacro.first.ok}，第二次在 bundle 第 ${viaMacro.failureSeq} 步停下`,
  );

  const resolved = sampleSegmentConflictResolved();
  console.log(`\n正确解法（先放松让出绳段再穿系）：全程 ${resolved.engine.stepCount} 步全部通过`);
}

console.log(`\n${'═'.repeat(72)}\n全部演练只依据引擎规则推演，不向任何真实装置发指令。\n${'═'.repeat(72)}`);
