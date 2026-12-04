import type { Cue, Conflict, ScheduleResult, ScreenMode, VisibleSegment } from './types';

interface ActiveCue {
  cue: Cue;
  lane: 0 | 1;
}

interface QueuedCue {
  cue: Cue;
  arrivedAt: number;
  /** 入屏时占用着泳道的字幕，用于说明"被谁挡住" */
  blockerIds: string[];
}

interface SchedEvent {
  t: number;
  kind: 'in' | 'out';
  cue: Cue;
}

/**
 行容量有限的字幕屏调度（纯函数）。
 - 绝不修改 cues，也不改任何时间；只读 cue.start / cue.end。
 - 半开区间 [start, end)：同刻一句结束、另一句开始不算叠行。
 - 已上屏的字幕不会被后来者顶掉（无抢占），后来者只能等或被挤掉。
 */
export function schedule(cues: Cue[], mode: ScreenMode): ScheduleResult {
  const laneCount: 1 | 2 = mode === 'wide' ? 2 : 1;
  const conflicts: Conflict[] = [];
  const segments: VisibleSegment[] = [];

  const valid = cues.filter((c) => c.end > c.start);
  const events: SchedEvent[] = [];
  for (const cue of valid) {
    events.push({ t: cue.start, kind: 'in', cue });
    events.push({ t: cue.end, kind: 'out', cue });
  }
  // 同一时刻先处理出屏（释放泳道），再处理入屏
  events.sort((a, b) => a.t - b.t || (a.kind === 'out' ? -1 : 1));

  const active = new Map<string, ActiveCue>(); // cueId -> 占用中的泳道
  const queue: QueuedCue[] = [];
  const segmentByCue = new Map<string, VisibleSegment>();

  function freeLanes(): (0 | 1)[] {
    const taken = new Set<number>([...active.values()].map((a) => a.lane));
    const free: (0 | 1)[] = [];
    for (let lane = 0; lane < laneCount; lane += 1) {
      if (!taken.has(lane)) free.push(lane as 0 | 1);
    }
    return free;
  }

  function desiredLane(cue: Cue, free: (0 | 1)[]): 0 | 1 {
    if (cue.laneOverride !== null) {
      return Math.min(cue.laneOverride, laneCount - 1) as 0 | 1;
    }
    return free[0] ?? 0;
  }

  function admit(queued: QueuedCue, at: number, free: (0 | 1)[]): void {
    const { cue, arrivedAt, blockerIds } = queued;
    const lane = desiredLane(cue, free);
    active.set(cue.id, { cue, lane });
    const seg: VisibleSegment = { cueId: cue.id, start: at, end: cue.end, lane };
    segments.push(seg);
    segmentByCue.set(cue.id, seg);
    if (at > arrivedAt) {
      conflicts.push({
        type: 'deferred',
        cueId: cue.id,
        at: arrivedAt,
        nextFreeAt: at,
        blockerCueIds: blockerIds,
        message: `应在 ${at - arrivedAt}ms 前入屏，两行均被占用，推迟到 ${at}ms 才补显`,
      });
    }
  }

  function drainQueue(at: number): void {
    let free = freeLanes();
    while (queue.length > 0 && free.length > 0) {
      const queued = queue.shift()!;
      // 等待期间该句已到结束时间，没有再上屏的意义
      if (queued.cue.end <= at) {
        conflicts.push({
          type: 'dropped',
          cueId: queued.cue.id,
          at: queued.arrivedAt,
          nextFreeAt: null,
          blockerCueIds: queued.blockerIds,
          message: '等待期间已到结束时间，整条被挤掉，无法补显',
        });
        continue;
      }
      admit(queued, at, free);
      free = freeLanes();
    }
  }

  for (const ev of events) {
    if (ev.kind === 'out') {
      active.delete(ev.cue.id);
      drainQueue(ev.t);
      continue;
    }

    // 入屏
    const { cue } = ev;
    const free = freeLanes();
    const lane = desiredLane(cue, free);
    const occupant = [...active.values()].find((a) => a.lane === lane) ?? null;

    if (!occupant) {
      active.set(cue.id, { cue, lane });
      const seg: VisibleSegment = { cueId: cue.id, start: cue.start, end: cue.end, lane };
      segments.push(seg);
      segmentByCue.set(cue.id, seg);
      continue;
    }

    // 想要的泳道被占
    if (cue.laneOverride !== null) {
      conflicts.push({
        type: 'collision',
        cueId: cue.id,
        at: cue.start,
        blockerCueIds: [occupant.cue.id],
        nextFreeAt: occupant.cue.end,
        message: `手工固定在第 ${lane + 1} 行，但该时刻被「${occupant.cue.id}」占用，发生抢行`,
      });
    }

    if (free.length > 0) {
      // 还有别的空行：自动避让（抢行仍已记录）
      const fallback = free[0];
      active.set(cue.id, { cue, lane: fallback });
      const seg: VisibleSegment = { cueId: cue.id, start: cue.start, end: cue.end, lane: fallback };
      segments.push(seg);
      segmentByCue.set(cue.id, seg);
    } else {
      // 两行全满 -> 排队等待
      const blockerIds = [...active.values()].map((a) => a.cue.id);
      queue.push({ cue, arrivedAt: cue.start, blockerIds });
    }
  }

  // 时间轴走完仍未排上的 -> 挤掉
  for (const queued of queue) {
    conflicts.push({
      type: 'dropped',
      cueId: queued.cue.id,
      at: queued.arrivedAt,
      nextFreeAt: null,
      blockerCueIds: queued.blockerIds,
      message: '直到时间轴结束都没有空行，整条被挤掉',
    });
  }

  // 最短可见时长复核（剪开/切词后由调用方重新调度，这里天然覆盖）
  for (const cue of valid) {
    const seg = segmentByCue.get(cue.id);
    if (!seg) continue;
    const visibleMs = seg.end - seg.start;
    if (visibleMs < cue.minVisibleMs) {
      conflicts.push({
        type: 'min-duration',
        cueId: cue.id,
        at: seg.start,
        actualMs: visibleMs,
        nextFreeAt: null,
        message: `实际可见 ${visibleMs}ms，低于该条设定的最短可见时长 ${cue.minVisibleMs}ms`,
      });
    }
  }

  conflicts.sort((a, b) => a.at - b.at);
  segments.sort((a, b) => a.start - b.start || a.lane - b.lane);
  return { segments, conflicts, laneCount };
}

export interface ScreenSnapshot {
  visible: { cue: Cue; lane: 0 | 1 }[];
  waiting: { cue: Cue; nextFreeAt: number | null }[];
}

/** 某一时刻屏幕上看得见什么、谁在排队（供字幕预览区使用） */
export function snapshotAt(cues: Cue[], result: ScheduleResult, t: number): ScreenSnapshot {
  const visible = result.segments
    .filter((s) => s.start <= t && t < s.end)
    .sort((a, b) => a.lane - b.lane)
    .map((s) => ({ cue: cues.find((c) => c.id === s.cueId)!, lane: s.lane }));

  const visibleIds = new Set(visible.map((v) => v.cue.id));
  const nextFree = new Map<string, number | null>();
  for (const conflict of result.conflicts) {
    if (conflict.type === 'deferred' || conflict.type === 'dropped') {
      nextFree.set(conflict.cueId, conflict.nextFreeAt ?? null);
    }
  }

  const waiting = cues
    .filter((c) => c.start <= t && t < c.end && !visibleIds.has(c.id))
    .map((cue) => ({ cue, nextFreeAt: nextFree.get(cue.id) ?? null }));

  return { visible, waiting };
}
