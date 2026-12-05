import { describeAction, endLabel } from './notation.js';
import { ringKey, type KnotEngine } from './engine.js';
import type { RingState, Snapshot, StepRecord } from './types.js';

const line = (ch = '─', n = 72) => ch.repeat(n);

function ringSummary(snap: Snapshot): string[] {
  const out: string[] = [];
  for (const pole of Object.values(snap.poles)) {
    for (let no = 1; no <= pole.ringCount; no += 1) {
      const ring: RingState = snap.rings[ringKey(pole.id, no)]!;
      const pass = ring.paths.map((p) => `${p.ropeId}.${p.end}#${p.seq}`).join('、');
      const lock = ring.lock ? `${ring.lock.ropeId}.${ring.lock.end}#${ring.lock.seq}` : '空';
      if (pass || ring.lock) {
        out.push(
          `    ${pole.id}-${no}环  锁紧位[${lock}]  借道穿过[${pass || '无'}]`,
        );
      }
    }
  }
  return out;
}

function ropeSummary(snap: Snapshot): string[] {
  return Object.values(snap.ropes).map((r) => {
    const held = r.heldEnd ? `，手持 ${endLabel(r.heldEnd)}` : '';
    const at = (['A', 'B'] as const)
      .filter((e) => r.endAt[e])
      .map((e) => `${e}端→${r.endAt[e]!.poleId}#${r.endAt[e]!.ringNo}`)
      .join('，');
    return `    ${r.id}（${r.kind === 'long' ? '长' : '短'}绳 总长${r.length}）已用 ${r.used}，剩余 ${r.length - r.used}${held}${at ? `，${at}` : ''}`;
  });
}

export function renderStep(rec: StepRecord): string {
  const head = `第 ${rec.seq}步  ${rec.notation}  — ${describeAction(rec.action)}`;
  const blocks: string[] = [head];
  blocks.push('  动作前:');
  blocks.push(...ringSummary(rec.before).map((s) => `  ${s}`));
  blocks.push(...ropeSummary(rec.before).map((s) => `  ${s}`));
  if (rec.ok) {
    blocks.push('  动作后:');
    blocks.push(...ringSummary(rec.after).map((s) => `  ${s}`));
    blocks.push(...ropeSummary(rec.after).map((s) => `  ${s}`));
    if (rec.segmentId) blocks.push(`  绳段: ${rec.segmentId}`);
  } else {
    blocks.push(`  ✗ 被规则拦下（${rec.errorCode}）：${rec.message}`);
    blocks.push('  动作后: 同动作前（状态未改变）');
  }
  for (const f of rec.flags) {
    blocks.push(`  ⚑ 标记[${f.kind}]：${f.detail}`);
  }
  return blocks.join('\n');
}

export function renderRun(title: string, engine: KnotEngine, steps: StepRecord[]): string {
  const blocks = [`\n${line('═')}\n${title}\n${line('═')}`];
  for (const rec of steps) blocks.push(renderStep(rec));
  return blocks.join('\n');
}

export function renderRingUsage(engine: KnotEngine, poleId: string, ringNo: number): string {
  const u = engine.inspectRing(poleId, ringNo);
  const lines = [
    `查询 ${poleId} 第 ${ringNo} 环：`,
    `  锁紧位：${u.lockSlotFree ? '空（可系紧）' : `被 ${u.lockedBy!.ropeId}.${u.lockedBy!.end} 占用（第 ${u.lockedBy!.seq} 步）`}`,
    `  借道穿过（不占锁位）：${
      u.passThrough.length === 0
        ? '无'
        : u.passThrough.map((p) => `${p.ropeId}.${p.end}（第 ${p.seq} 步，段 ${p.segmentId}）`).join('；')
    }`,
  ];
  return lines.join('\n');
}
