import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_COSTS, KnotEngine, ringKey } from '../src/domain/engine.js';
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
} from '../src/domain/samples.js';
import { recordBundle, replayBundle, translateBundle } from '../src/domain/macro.js';
import type { Action } from '../src/domain/types.js';

function freshEngine(): KnotEngine {
  return new KnotEngine(standardPoles(), standardRopes(), DEFAULT_COSTS);
}

describe('要求1：基础动作与前后快照', () => {
  it('拿起/过孔/系紧/放松全程通过，每步都有动作前与动作后快照', () => {
    const engine = freshEngine();
    const actions: Action[] = [
      { type: 'pickup', ropeId: 'R1', end: 'A' },
      { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
      { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
      { type: 'loosen', ropeId: 'R1', poleId: 'P1', ringNo: 1 },
    ];
    const summary = engine.run(actions);
    assert.equal(summary.ok, true);
    assert.equal(summary.steps.length, 4);
    for (const rec of summary.steps) {
      assert.equal(rec.before.stepIndex, rec.seq - 1);
      assert.equal(rec.after.stepIndex, rec.seq);
      assert.ok(rec.notation.length > 0);
    }
    // 放松后锁紧位为空，但过孔路径保留
    const ring = engine.inspectRing('P1', 1);
    assert.equal(ring.lockSlotFree, true);
    assert.equal(ring.passThrough.length, 1);
    assert.equal(ring.passThrough[0]!.ropeId, 'R1');
  });

  it('没拿起就过孔被 NOT_PICKED_UP 拦下且状态不变', () => {
    const engine = freshEngine();
    const rec = engine.apply({ type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 });
    assert.equal(rec.ok, false);
    assert.equal(rec.errorCode, 'NOT_PICKED_UP');
    assert.deepEqual(rec.before, rec.after);
    assert.equal(engine.stepCount, 0);
  });
});

describe('要求2：单锁紧位与借道查询', () => {
  it('两根绳经过同一环：借道不占锁位，系紧者占唯一锁位且可查使用者', () => {
    const { engine } = samplePassThroughVsLock();
    const usage = engine.inspectRing('P1', 2);
    assert.equal(usage.lockSlotFree, false);
    assert.equal(usage.lockedBy?.ropeId, 'R1');
    const passers = usage.passThrough.map((p) => p.ropeId).sort();
    assert.deepEqual(passers, ['R1', 'R2']);
  });

  it('锁位已占用时第二根系紧报 LOCK_SLOT_TAKEN，从第一次出错停下', () => {
    const { engine, failureSeq } = sampleLockSlotConflict();
    assert.equal(failureSeq, 6);
    assert.equal(engine.stepCount, 5);
    const usage = engine.inspectRing('P2', 1);
    assert.equal(usage.lockedBy?.ropeId, 'R1');
    // R2 的过孔已发生，借道记录仍在
    assert.ok(usage.passThrough.some((p) => p.ropeId === 'R2'));
  });
});

describe('要求3：改端标记与历史剩余绳长', () => {
  const actions: Action[] = [
    { type: 'pickup', ropeId: 'R1', end: 'A' },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    { type: 'loosen', ropeId: 'R1', poleId: 'P1', ringNo: 1 },
    { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 2 },
  ];

  it('中间改端后，后续引用该端的动作被打上 END_SWITCHED_REF 标记', () => {
    const engine = freshEngine();
    engine.run(actions);
    const { engine: amended } = engine.amendEndSwitch(2);
    const flagged = amended.getSteps().filter((s) => s.flags.some((f) => f.kind === 'END_SWITCHED_REF'));
    assert.ok(flagged.length >= 1);
    // 被改的第 2 步本身不标记，标记只出现在后续步骤
    assert.ok(flagged.every((s) => s.seq > 2));
  });

  it('历史快照可核对当时的剩余绳长', () => {
    const engine = freshEngine();
    engine.run(actions);
    const at3 = engine.restore(3);
    // pickup 1 + pass 2 + tie 1 = 4
    assert.equal(at3.ropes['R1']!.used, 4);
    assert.equal(at3.ropes['R1']!.length - at3.ropes['R1']!.used, 8);
    const at5 = engine.restore(5);
    // 再加一次 pass 2 = 6
    assert.equal(at5.ropes['R1']!.used, 6);
  });

  it('改端导致重放失败时，失败点之后的步骤带 STALE 标记', () => {
    const engine = freshEngine();
    engine.run(actions);
    const { engine: amended, failure } = engine.amendEndSwitch(1);
    assert.notEqual(failure, null);
    const stale = amended.getSteps().filter((s) => s.flags.some((f) => f.kind === 'STALE_AFTER_FAILED_AMEND'));
    assert.ok(stale.every((s) => s.seq > failure!.seq));
  });
});

describe('要求4：打包复用与第一次出错即停', () => {
  it('bundle 翻译环号并在目标杆上完整试用', () => {
    const macro = sampleMacroReuse();
    assert.deepEqual(
      macro.previewOnP3.map((a) => (a.poleId ? `${a.poleId}#${a.ringNo}` : `${a.type}:${a.ropeId}.${a.end}`)),
      ['pickup:R2.A', 'P3#2', 'P3#2'],
    );
    assert.equal(macro.ok.ok, true);
    assert.equal(macro.ok.appliedCount, 3);
  });

  it('编号不匹配与绳不够长都在第一次出错处中止', () => {
    const messages: string[] = [];
    for (const { run } of macroPrecheckFailures()) {
      try {
        run();
        assert.fail('应当抛错');
      } catch (e) {
        messages.push((e as Error).message);
      }
    }
    assert.equal(messages.length, 2);
    assert.match(messages[0]!, /编号不匹配/);
    assert.match(messages[1]!, /绳不够长/);
  });

  it('运行期规则错误（锁位冲突）也从第一次出错停下，不执行后续动作', () => {
    const engine = freshEngine();
    engine.run([
      { type: 'pickup', ropeId: 'R1', end: 'A' },
      { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 3 },
      { type: 'tie', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 3 },
    ]);
    const bundle = recordBundle('再系一次', 'P1', [
      { type: 'pickup', ropeId: 'R2', end: 'A' },
      { type: 'pass', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 3 },
      { type: 'tie', ropeId: 'R2', end: 'A', poleId: 'P1', ringNo: 3 },
    ]);
    const result = replayBundle({
      bundle,
      targetPoles: standardPoles(),
      ropes: standardRopes(),
      mapping: { sourcePoleId: 'P1', targetPoleId: 'P1', ringNo: { 3: 3 } },
      costs: DEFAULT_COSTS,
      existingEngine: engine,
    });
    assert.equal(result.ok, false);
    assert.equal(result.failure?.code, 'LOCK_SLOT_TAKEN');
    assert.equal(result.failure?.bundleStep, 3);
    assert.equal(result.appliedCount, 2);
  });

  it('translateBundle 遇到缺失环号映射直接报 RING_NOT_FOUND', () => {
    const bundle = recordBundle('x', 'P1', [
      { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 4 },
    ]);
    assert.throws(
      () => translateBundle(bundle, { sourcePoleId: 'P1', targetPoleId: 'P2', ringNo: {} }),
      /编号不匹配/,
    );
  });
});

describe('要求5：同段绳冲突与规则独立性', () => {
  it('同一段被两个后续动作同时使用报 SEGMENT_BUSY，且区别于锁位冲突', () => {
    const { engine, failureSeq } = sampleSegmentConflict();
    assert.equal(failureSeq, 5);
    const failure = engine.getLastFailure();
    assert.equal(failure?.errorCode, 'SEGMENT_BUSY');
    // 前 4 步成功，第 5 步被拦下
    assert.equal(engine.stepCount, 4);
    // 目标环 P3-1 锁位仍空——冲突的是绳端已在别处系着，不是环锁位
    assert.equal(engine.inspectRing('P3', 1).lockSlotFree, true);
    assert.equal(engine.inspectRing('P1', 1).lockedBy?.ropeId, 'R1');
  });

  it('打包形态：同一 bundle 在两根杆连着试用，第二次触发 SEGMENT_BUSY', () => {
    const { first, second, failureSeq } = sampleSegmentConflictViaMacro();
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    assert.equal(second.failure?.code, 'SEGMENT_BUSY');
    assert.equal(failureSeq, 3);
  });

  it('先放松让出绳段后，冲突可按规则解开', () => {
    const { engine } = sampleSegmentConflictResolved();
    assert.equal(engine.stepCount, 6);
    assert.equal(engine.inspectRing('P3', 1).lockedBy?.ropeId, 'R1');
    assert.equal(engine.inspectRing('P1', 1).lockSlotFree, true);
  });

  it('绳长不足在动作执行时报 ROPE_TOO_SHORT 且不扣减', () => {
    const engine = new KnotEngine(
      [{ id: 'P1', label: '一号杆', ringCount: 2 }],
      [{ id: 'X', kind: 'short', length: 2 }],
      DEFAULT_COSTS,
    );
    engine.apply({ type: 'pickup', ropeId: 'X', end: 'A' }); // 用掉 1，剩 1
    const rec = engine.apply({ type: 'pass', ropeId: 'X', end: 'A', poleId: 'P1', ringNo: 1 }); // 需 2
    assert.equal(rec.ok, false);
    assert.equal(rec.errorCode, 'ROPE_TOO_SHORT');
    assert.equal(engine.remainingRope('X').used, 1);
  });

  it('环的内部状态键稳定（ringKey），快照之间互不别名', () => {
    const engine = freshEngine();
    engine.run([
      { type: 'pickup', ropeId: 'R1', end: 'A' },
      { type: 'pass', ropeId: 'R1', end: 'A', poleId: 'P1', ringNo: 1 },
    ]);
    const rec = engine.getSteps()[0]!;
    assert.ok(ringKey('P1', 1) in rec.after.rings);
    // 外部篡改第一步快照不影响引擎内部状态（引擎实际已 pickup+pass，共 3）
    rec.after.ropes['R1']!.used = 999;
    assert.equal(engine.remainingRope('R1').used, 3);
    // 第一步动作前手是空的（held 为列表，每根绳最多一个端）
    assert.deepEqual(engine.getSteps()[0]!.before.held, []);
    assert.deepEqual(engine.getSteps()[0]!.after.held, [{ ropeId: 'R1', end: 'A' }]);
  });
});
