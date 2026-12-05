import { notationOf } from './notation.js';
import {
  RuleError,
  type Action,
  type RingRef,
  type RingState,
  type RingUsage,
  type RopeEnd,
  type RopeRuntime,
  type SegmentRuntime,
  type Snapshot,
  type StepFlag,
  type StepRecord,
} from './types.js';

export interface PoleSpec {
  id: string;
  label: string;
  /** 环数，环号从 1 开始 */
  ringCount: number;
}

export interface RopeSpec {
  id: string;
  kind: 'long' | 'short';
  length: number;
}

/** 每个动作消耗的绳长（简化模型，可在构造时覆盖） */
export interface CostTable {
  pickup: number;
  pass: number;
  tie: number;
  loosen: number;
}

export const DEFAULT_COSTS: CostTable = {
  pickup: 1,
  pass: 2,
  tie: 1,
  loosen: 0,
};

export function ringKey(poleId: string, ringNo: number): string {
  return `${poleId}#${ringNo}`;
}

export function segmentIdOf(ropeId: string, end: RopeEnd, from: RingRef | null, to: RingRef): string {
  const src = from ? `${from.poleId}#${from.ringNo}` : '盘';
  return `${ropeId}/${end}:${src}->${to.poleId}#${to.ringNo}`;
}

export interface RunSummary {
  ok: boolean;
  /** 成功执行到的步数（失败时为失败步的序号） */
  appliedCount: number;
  steps: StepRecord[];
  failure: StepRecord | null;
}

export class KnotEngine {
  private poles: Record<string, PoleSpec> = {};
  private ropes: Record<string, RopeRuntime> = {};
  private rings: Record<string, RingState> = {};
  private segments: Record<string, SegmentRuntime> = {};
  private steps: StepRecord[] = [];
  /** 最近一次 run/apply 被规则拦下的记录（失败不写入 steps，单独留底供面板展示） */
  private lastFailure: StepRecord | null = null;
  private costs: CostTable;
  /** 改端重放时打开：失败步骤也留在记录里（状态不变），用于给后续步骤打 STALE 标记 */
  private keepFailures = false;

  constructor(poles: PoleSpec[], ropes: RopeSpec[], costs: CostTable = DEFAULT_COSTS) {
    this.costs = { ...costs };
    for (const p of poles) {
      this.poles[p.id] = { ...p };
      for (let no = 1; no <= p.ringCount; no += 1) {
        this.rings[ringKey(p.id, no)] = { poleId: p.id, ringNo: no, paths: [], lock: null };
      }
    }
    for (const r of ropes) {
      this.ropes[r.id] = {
        id: r.id,
        kind: r.kind,
        length: r.length,
        used: 0,
        heldEnd: null,
        endAt: { A: null, B: null },
      };
    }
  }

  get stepCount(): number {
    return this.steps.length;
  }

  // -------- 快照 --------

  snapshot(stepIndex: number): Snapshot {
    return structuredClone({
      stepIndex,
      poles: Object.fromEntries(
        Object.values(this.poles).map((p) => [p.id, { id: p.id, label: p.label, ringCount: p.ringCount }]),
      ),
      rings: this.rings,
      ropes: this.ropes,
      segments: this.segments,
      held: Object.values(this.ropes)
        .filter((r) => r.heldEnd !== null)
        .map((r) => ({ ropeId: r.id, end: r.heldEnd as RopeEnd })),
    });
  }

  /** 历史核对：返回第 index 步执行后的快照（0 = 尚未做任何动作的初始态） */
  restore(index: number): Snapshot {
    if (index < 0 || index > this.steps.length) {
      throw new RangeError(`历史步号 ${index} 超出范围（0..${this.steps.length}）`);
    }
    return structuredClone(this.steps[index - 1]?.after ?? this.snapshot(0));
  }

  getSteps(): StepRecord[] {
    return structuredClone(this.steps);
  }

  /** 最近一次规则拦截记录（含动作前后快照，after 与 before 相同）；无失败时为 null */
  getLastFailure(): StepRecord | null {
    return this.lastFailure ? structuredClone(this.lastFailure) : null;
  }

  /** 面板/演示用：成功步 + 可能存在的失败步，按 seq 排好的完整视图 */
  getViewSteps(): StepRecord[] {
    const all = this.getSteps();
    if (this.lastFailure && !all.some((s) => s.seq === this.lastFailure!.seq)) {
      all.push(structuredClone(this.lastFailure));
    }
    return all.sort((a, b) => a.seq - b.seq);
  }

  // -------- 批量执行：从第一次出错停下来 --------

  run(actions: Action[]): RunSummary {
    for (const action of actions) {
      const rec = this.apply(action);
      if (!rec.ok) {
        return {
          ok: false,
          appliedCount: rec.seq - 1,
          steps: this.getSteps(),
          failure: rec,
        };
      }
    }
    return { ok: true, appliedCount: this.steps.length, steps: this.getSteps(), failure: null };
  }

  // -------- 单步执行 --------

  apply(action: Action): StepRecord {
    const seq = this.steps.length + 1;
    const before = this.snapshot(seq - 1);
    const step: Action = { ...action, seq };
    let segmentId: string | undefined;
    try {
      switch (step.type) {
        case 'pickup':
          this.doPickup(step);
          break;
        case 'pass':
          segmentId = this.doPass(step, seq);
          break;
        case 'tie':
          segmentId = this.doTie(step, seq);
          break;
        case 'loosen':
          this.doLoosen(step);
          break;
      }
    } catch (e) {
      const err = e as RuleError;
      const record: StepRecord = {
        seq,
        action: step,
        notation: notationOf(step),
        ok: false,
        errorCode: err.code,
        message: err.message,
        before,
        after: before,
        flags: [],
      };
      if (this.keepFailures) this.steps.push(record);
      this.lastFailure = record;
      return record;
    }
    const record: StepRecord = {
      seq,
      action: step,
      notation: notationOf(step),
      ok: true,
      errorCode: null,
      message: '',
      before,
      after: this.snapshot(seq),
      flags: [],
      ...(segmentId ? { segmentId } : {}),
    };
    this.steps.push(record);
    this.lastFailure = null;
    return record;
  }

  // -------- 四类动作规则 --------

  private doPickup(action: Action): void {
    const rope = this.requireRope(action.ropeId);
    const end = this.requireEnd(action);
    if (rope.heldEnd === end) {
      throw new RuleError('ALREADY_PICKED', `${rope.id} 的 ${end} 端已在手中，无需重复拿起`);
    }
    if (rope.heldEnd !== null) {
      throw new RuleError(
        'ALREADY_PICKED',
        `${rope.id} 已拿着 ${rope.heldEnd} 端，一根绳同一时刻只能拿一个端，请先放松/放下再换端`,
      );
    }
    this.charge(rope, this.costs.pickup, 'pickup');
    rope.heldEnd = end;
  }

  private doPass(action: Action, seq: number): string {
    const rope = this.requireRope(action.ropeId);
    const end = this.requireEnd(action);
    const target = this.requireTarget(action);
    this.requireHeld(rope, end);
    const ring = this.rings[ringKey(target.poleId, target.ringNo)]!;
    const from = rope.endAt[end];
    const segmentId = segmentIdOf(rope.id, end, from, target);

    this.charge(rope, this.costs.pass, 'pass');

    // 登记/复用绳段（过孔不系紧，段对后续系紧仍可用）
    const seg = this.segments[segmentId] ?? { segmentId, ropeId: rope.id, end, passSeqs: [], tieSeqs: [] };
    seg.passSeqs.push(seq);
    this.segments[segmentId] = seg;

    // 路径穿过环：多根绳可并存，不碰锁紧位
    ring.paths.push({ ropeId: rope.id, end, segmentId, seq });
    rope.endAt[end] = { ...target };
    return segmentId;
  }

  private doTie(action: Action, seq: number): string {
    const rope = this.requireRope(action.ropeId);
    const end = this.requireEnd(action);
    const target = this.requireTarget(action);
    this.requireHeld(rope, end);
    const ring = this.rings[ringKey(target.poleId, target.ringNo)]!;

    const path = ring.paths.find((p) => p.ropeId === rope.id && p.end === end);
    if (!path) {
      throw new RuleError(
        'NOT_PASSED_RING',
        `${rope.id}.${end} 还没从 ${target.poleId}#${target.ringNo} 穿过，不能直接系紧（先过孔再系紧）`,
      );
    }
    if (ring.lock !== null) {
      const holder = ring.lock;
      throw new RuleError(
        'LOCK_SLOT_TAKEN',
        `${target.poleId} 第 ${target.ringNo} 环只有一个锁紧位，已被 ${holder.ropeId}.${holder.end}（第 ${holder.seq} 步）占用`,
      );
    }
    if (this.isEndTied(rope.id, end)) {
      throw new RuleError(
        'SEGMENT_BUSY',
        `${rope.id}.${end} 已在另一环系紧且尚未放松，同一段绳不能被两个后续动作同时使用（先 loosen 让出该段）`,
      );
    }

    this.charge(rope, this.costs.tie, 'tie');

    const seg = this.segments[path.segmentId]!;
    seg.tieSeqs.push(seq);
    ring.lock = { ropeId: rope.id, end, segmentId: path.segmentId, seq };
    return path.segmentId;
  }

  private doLoosen(action: Action): void {
    const rope = this.requireRope(action.ropeId);
    const target = this.requireTarget(action);
    const ring = this.rings[ringKey(target.poleId, target.ringNo)]!;
    if (ring.lock === null || ring.lock.ropeId !== rope.id) {
      throw new RuleError(
        'NOT_LOCKED_HERE',
        `${target.poleId} 第 ${target.ringNo} 环当前没有 ${rope.id} 的系紧，无可放松的锁`,
      );
    }
    const seg = this.segments[ring.lock.segmentId]!;
    ring.lock = null;
    // 放松不收回绳长（绳已穿过），路径与系紧历史保留——借道关系仍查得到
    void seg;
  }

  /** 同一绳端是否在某个环上保持着活动系紧 */
  private isEndTied(ropeId: string, end: RopeEnd): boolean {
    return Object.values(this.rings).some((r) => r.lock?.ropeId === ropeId && r.lock.end === end);
  }

  /** 清空所有手持状态（打包复用时，每段 bundle 从“手是空的”这一前置条件开始） */
  freeHands(): void {
    for (const rope of Object.values(this.ropes)) rope.heldEnd = null;
  }

  // -------- 中间改端：重放并标记后续引用 --------

  /**
   * 把第 amendSeq 步改成用另一端（A<->B）穿，整体重放。
   * 改端同时翻转该绳此前最近一次 pickup（不然新端没被拿起，过孔无法成立）；
   * 后续仍引用旧端的动作全部带 END_SWITCHED_REF 标记，重放时会在第一个这种动作处失败，
   * 失败点之后的步骤再带 STALE_AFTER_FAILED_AMEND 标记。
   */
  amendEndSwitch(amendSeq: number): { engine: KnotEngine; failure: StepRecord | null } {
    if (amendSeq < 1 || amendSeq > this.steps.length) {
      throw new RangeError(`改端步号 ${amendSeq} 超出范围（1..${this.steps.length}）`);
    }
    const original = this.steps.map((s) => s.action);
    const target = original[amendSeq - 1]!;
    if (!target.end) {
      throw new RuleError('END_REQUIRED', `第 ${amendSeq} 步（${target.type}）没有绳端，无从改端`);
    }
    const switchedRope = target.ropeId;
    const oldEnd: RopeEnd = target.end;
    const newEnd: RopeEnd = oldEnd === 'A' ? 'B' : 'A';

    // 找到该绳在改端步之前最近一次拿起旧端的 pickup，一并翻到新端；
    // 若改端步本身就是 pickup，则只翻它自己即可
    let pickupToFlip = -1;
    if (target.type !== 'pickup') {
      for (let i = amendSeq - 2; i >= 0; i -= 1) {
        const a = original[i]!;
        if (a.ropeId === switchedRope && a.type === 'pickup' && a.end === oldEnd) {
          pickupToFlip = i;
          break;
        }
      }
      if (pickupToFlip < 0) {
        throw new RuleError(
          'NOT_PICKED_UP',
          `第 ${amendSeq} 步之前找不到 ${switchedRope}.${oldEnd} 的拿起动作，无法改端`,
        );
      }
    }

    const amended: Action[] = original.map((a, i) => {
      if (i === amendSeq - 1 && a.end) return { ...a, end: newEnd };
      if (i === pickupToFlip) return { ...a, end: newEnd };
      return { ...a };
    });

    const engine = new KnotEngine(Object.values(this.poles), this.ropeSpecs(), this.costs);
    engine.keepFailures = true;
    let failure: StepRecord | null = null;
    for (const action of amended) {
      const rec = engine.apply(action);
      if (!rec.ok && failure === null) failure = rec;
    }
    const flagsAt = new Map<number, StepFlag[]>();
    for (const rec of engine.getSteps()) {
      const flags: StepFlag[] = [];
      if (
        rec.seq > amendSeq &&
        rec.action.ropeId === switchedRope &&
        rec.action.end === oldEnd
      ) {
        flags.push({
          kind: 'END_SWITCHED_REF',
          detail: `第 ${amendSeq} 步已改用 ${newEnd} 端穿（原 ${oldEnd} 端），本步仍引用 ${switchedRope}.${oldEnd}，请核对`,
        });
      }
      if (failure && rec.seq > failure.seq) {
        flags.push({ kind: 'STALE_AFTER_FAILED_AMEND', detail: `第 ${failure.seq} 步重放失败，本步未实际生效` });
      }
      if (flags.length > 0) flagsAt.set(rec.seq, flags);
    }
    engine.attachFlags(flagsAt);
    return { engine, failure };
  }

  private attachFlags(flagsAt: Map<number, StepFlag[]>): void {
    for (const rec of this.steps) {
      const flags = flagsAt.get(rec.seq);
      if (flags) rec.flags = flags;
    }
  }

  private ropeSpecs(): RopeSpec[] {
    return Object.values(this.ropes).map((r) => ({ id: r.id, kind: r.kind, length: r.length }));
  }

  // -------- 查询 --------

  /** 查一个环：锁位是否空、谁锁的、谁在借道穿过 */
  inspectRing(poleId: string, ringNo: number): RingUsage {
    const ring = this.rings[ringKey(poleId, ringNo)];
    if (!ring) throw new RuleError('RING_NOT_FOUND', `${poleId} 第 ${ringNo} 环不存在`);
    return {
      poleId,
      ringNo,
      lockSlotFree: ring.lock === null,
      lockedBy: ring.lock ? { ropeId: ring.lock.ropeId, end: ring.lock.end, seq: ring.lock.seq } : null,
      passThrough: ring.paths.map((p) => ({
        ropeId: p.ropeId,
        end: p.end,
        seq: p.seq,
        segmentId: p.segmentId,
      })),
    };
  }

  /** 查一根绳的剩余长度（历史快照里同样可查） */
  remainingRope(ropeId: string): { length: number; used: number; remaining: number } {
    const rope = this.requireRope(ropeId);
    return { length: rope.length, used: rope.used, remaining: rope.length - rope.used };
  }

  // -------- 内部校验工具 --------

  private requireRope(ropeId: string): RopeRuntime {
    const rope = this.ropes[ropeId];
    if (!rope) throw new RuleError('ROPE_NOT_FOUND', `绳 ${ropeId} 不存在`);
    return rope;
  }

  private requireEnd(action: Action): RopeEnd {
    if (!action.end) throw new RuleError('END_REQUIRED', `${action.type} 动作必须指定绳端 A/B`);
    return action.end;
  }

  private requireTarget(action: Action): RingRef {
    if (action.poleId === undefined || action.ringNo === undefined) {
      throw new RuleError('RING_NOT_FOUND', `${action.type} 动作必须指定目标杆与环号`);
    }
    const pole = this.poles[action.poleId];
    if (!pole) throw new RuleError('POLE_NOT_FOUND', `杆 ${action.poleId} 不存在`);
    if (action.ringNo < 1 || action.ringNo > pole.ringCount) {
      throw new RuleError('RING_NOT_FOUND', `${pole.id} 杆只有 ${pole.ringCount} 个环，没有第 ${action.ringNo} 环`);
    }
    return { poleId: pole.id, ringNo: action.ringNo };
  }

  private requireHeld(rope: RopeRuntime, end: RopeEnd): void {
    if (rope.heldEnd !== end) {
      throw new RuleError(
        'NOT_PICKED_UP',
        `${rope.id}.${end} 没有拿在手里（当前手持：${rope.heldEnd ?? '无'}），先做 pickup 再 pass/tie`,
      );
    }
  }

  private charge(rope: RopeRuntime, cost: number, where: string): void {
    if (rope.used + cost > rope.length) {
      throw new RuleError(
        'ROPE_TOO_SHORT',
        `${rope.id}（${rope.kind}绳，总长 ${rope.length}）剩余 ${rope.length - rope.used}，${where} 需要 ${cost}，绳不够长`,
      );
    }
    rope.used += cost;
  }
}
