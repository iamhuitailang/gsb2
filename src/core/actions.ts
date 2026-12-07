/**
 * 图纸状态操作 + 校验。全部是纯函数：输入旧数据，返回新数据，便于单测与撤销。
 */
import type { ActDef, BoardData, Keyframe, StringDef } from './types.js';

/** 分配下一个绳号：取现存最大号 + 1；删除/停用都不复用旧号，保证编号不回串 */
export function nextStringNumber(data: BoardData): number {
  return data.strings.reduce((m, s) => Math.max(m, s.number), 0) + 1;
}

export function getString(data: BoardData, id: string): StringDef | undefined {
  return data.strings.find((s) => s.id === id);
}

/** 按绳号取绳（编号唯一） */
export function getStringByNumber(data: BoardData, n: number): StringDef | undefined {
  return data.strings.find((s) => s.number === n);
}

let idCounter = 0;
export function makeId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

/**
 * 线头更换：把绳改接到新挂点，并在旧挂点保留可读残影。
 * 绳号不变、杆位关系不变；动作里的 keyframe 仍按 stringId 引用，无需重连。
 */
export function reassignString(
  data: BoardData,
  stringId: string,
  newAttachmentId: string,
): BoardData {
  const target = data.strings.find((s) => s.id === stringId);
  const nextAttach = data.attachments.find((a) => a.id === newAttachmentId);
  if (!target || !nextAttach || target.toAttachmentId === newAttachmentId) return data;
  const oldAttach = data.attachments.find((a) => a.id === target.toAttachmentId);
  const strings = data.strings.map((s) =>
    s.id === stringId ? { ...s, toAttachmentId: newAttachmentId } : s,
  );
  const ghosts = [
    ...data.ghosts.filter((g) => g.stringId !== stringId),
    {
      id: makeId('ghost'),
      stringId,
      stringNumber: target.number,
      oldAttachmentId: target.toAttachmentId,
      newAttachmentId,
      note: `原 #${target.number} 接点：已由「${oldAttach?.label ?? '?'}」改接「${nextAttach.label}」，旧点留痕备查`,
    },
  ];
  return { ...data, strings, ghosts };
}

/** 标记一根绳当前不使用 / 恢复使用。动作引用原样保留，恢复时无需重新连线 */
export function setStringActive(data: BoardData, stringId: string, active: boolean): BoardData {
  return {
    ...data,
    strings: data.strings.map((s) => (s.id === stringId ? { ...s, active } : s)),
  };
}

/** 哪些动作仍引用某根绳（关键帧里给出过它的线长） */
export function actsReferencingString(data: BoardData, stringId: string): ActDef[] {
  return data.acts.filter((act) =>
    act.keyframes.some((kf) => Object.prototype.hasOwnProperty.call(kf.lengths, stringId)),
  );
}

export interface ExportIssue {
  level: 'error' | 'warning';
  code: 'inactive-still-referenced' | 'dangling-attachment' | 'dangling-ring' | 'ghost-pending';
  message: string;
  stringId?: string;
  actIds?: string[];
}

/**
 * 导出前检查：
 * - error：被停用的绳仍被动作引用（排练时会出现「找不到线」）
 * - error：绳引用了不存在的挂点/环（数据损坏）
 * - warning：存在换线残影（提醒人工确认旧点提示仍可读）
 */
export function runExportChecks(data: BoardData): ExportIssue[] {
  const issues: ExportIssue[] = [];
  const attachIds = new Set(data.attachments.map((a) => a.id));
  const ringIds = new Set(data.guideRings.map((r) => r.id));

  for (const s of data.strings) {
    if (!attachIds.has(s.toAttachmentId)) {
      issues.push({
        level: 'error',
        code: 'dangling-attachment',
        message: `#${s.number} 绳指向的挂点不存在（${s.toAttachmentId}）`,
        stringId: s.id,
      });
    }
    for (const hop of s.route) {
      if (!ringIds.has(hop.ringId)) {
        issues.push({
          level: 'error',
          code: 'dangling-ring',
          message: `#${s.number} 绳经过的转向环不存在（${hop.ringId}）`,
          stringId: s.id,
        });
      }
    }
    if (!s.active) {
      const refs = actsReferencingString(data, s.id);
      if (refs.length > 0) {
        issues.push({
          level: 'error',
          code: 'inactive-still-referenced',
          message: `#${s.number} 绳已停用，但仍被 ${refs.length} 个动作引用：${refs.map((a) => a.name).join('、')}`,
          stringId: s.id,
          actIds: refs.map((a) => a.id),
        });
      }
    }
  }
  if (data.ghosts.length > 0) {
    issues.push({
      level: 'warning',
      code: 'ghost-pending',
      message: `存在 ${data.ghosts.length} 条换线残影，请确认旧挂点提示仍可读`,
    });
  }
  return issues;
}

/** 动作在任意时刻 t 的线长（关键帧间线性插值；区间外取端点值） */
export function lengthsAt(act: ActDef, t: number): Record<string, number> {
  const kfs = [...act.keyframes].sort((a, b) => a.t - b.t);
  if (kfs.length === 0) return {};
  if (t <= kfs[0]!.t) return { ...kfs[0]!.lengths };
  if (t >= kfs[kfs.length - 1]!.t) return { ...kfs[kfs.length - 1]!.lengths };
  for (let i = 0; i + 1 < kfs.length; i++) {
    const a = kfs[i]!;
    const b = kfs[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const ratio = span === 0 ? 0 : (t - a.t) / span;
      const ids = new Set([...Object.keys(a.lengths), ...Object.keys(b.lengths)]);
      const out: Record<string, number> = {};
      for (const id of ids) {
        const va = a.lengths[id];
        const vb = b.lengths[id];
        if (va === undefined) out[id] = vb!;
        else if (vb === undefined) out[id] = va;
        else out[id] = va + (vb - va) * ratio;
      }
      return out;
    }
  }
  return { ...kfs[kfs.length - 1]!.lengths };
}

/** 更新（或新增）某动作在时刻 t 的一根绳线长；不改变任何绳号 */
export function setKeyframeLength(
  data: BoardData,
  actId: string,
  t: number,
  stringId: string,
  length: number,
): BoardData {
  return {
    ...data,
    acts: data.acts.map((act) => {
      if (act.id !== actId) return act;
      let kf = act.keyframes.find((k) => k.t === t);
      let keyframes: Keyframe[];
      if (kf) {
        keyframes = act.keyframes.map((k) =>
          k.t === t ? { ...k, lengths: { ...k.lengths, [stringId]: length } } : k,
        );
      } else {
        kf = { t, lengths: { [stringId]: length } };
        keyframes = [...act.keyframes, kf].sort((a, b) => a.t - b.t);
      }
      return { ...act, keyframes };
    }),
  };
}
