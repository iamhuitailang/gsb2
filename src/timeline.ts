/**
 * 录制时间线:把"墙上时钟"映射到"成片时间"。
 *
 * 保留规则(半开区间):
 *  - 每段录制段保留 [wallStart, wallEnd),暂停间隔 [pauseAt, resumeAt) 整体丢弃;
 *  - 恰好落在暂停时刻的帧/报拍 → 丢弃(归暂停区间);
 *  - 恰好落在继续时刻的帧/报拍 → 保留(归新一段);
 *  - 结束时刻停止采集,结束边界本身不产出内容;暂停中结束时,结束点 = 暂停边界。
 */

export const FPS = 30;
export const FRAME_MS = 1000 / FPS; // 33.333…ms,一个目标帧间隔
export const BEAT_MS = 500; // 报拍间隔(墙上时钟)

export interface Segment {
  /** 段起点(墙上 ms,相对录制开始) */
  wallStart: number;
  /** 段终点,null 表示正在进行 */
  wallEnd: number | null;
  /** 段起点在成片时间线上的位置(ms) */
  recStart: number;
}

export class Timeline {
  readonly segments: Segment[] = [];

  begin(): void {
    this.segments.length = 0;
    this.segments.push({ wallStart: 0, wallEnd: null, recStart: 0 });
  }

  get paused(): boolean {
    const last = this.segments[this.segments.length - 1];
    return last !== undefined && last.wallEnd !== null;
  }

  /** 当前已记录的成片时长(暂停中不再增长) */
  recordedTotal(wallNow?: number): number {
    let total = 0;
    for (const s of this.segments) {
      const end = s.wallEnd ?? wallNow;
      if (end === undefined) continue;
      total += Math.max(0, end - s.wallStart);
    }
    return total;
  }

  pause(wallNow: number): void {
    const last = this.segments[this.segments.length - 1];
    if (!last || last.wallEnd !== null) throw new Error('not recording');
    last.wallEnd = wallNow;
  }

  resume(wallNow: number): void {
    if (!this.paused) throw new Error('not paused');
    this.segments.push({ wallStart: wallNow, wallEnd: null, recStart: this.recordedTotal() });
  }

  /** 暂停中结束:最后一段已在 pause() 时闭合,这里只需闭合进行中的段 */
  stop(wallNow: number): void {
    const last = this.segments[this.segments.length - 1];
    if (last && last.wallEnd === null) last.wallEnd = wallNow;
  }

  /** 墙上时刻 → 成片时刻;落在暂停间隔里返回 null */
  wallToRec(wall: number): number | null {
    for (const s of this.segments) {
      const end = s.wallEnd ?? Infinity;
      if (wall >= s.wallStart && wall < end) return s.recStart + (wall - s.wallStart);
    }
    return null;
  }

  isKept(wall: number): boolean {
    return this.wallToRec(wall) !== null;
  }

  /** 成片时刻 → 墙上时刻(采集帧内容用,保证画面与时间戳一致) */
  recToWall(rec: number): number | null {
    for (const s of this.segments) {
      const end = s.wallEnd ?? Infinity;
      const recEnd = s.recStart + (end - s.wallStart);
      if (rec >= s.recStart && rec < recEnd) return s.wallStart + (rec - s.recStart);
    }
    return null;
  }
}

export interface Beat {
  index: number; // 第几声(从 1 开始)
  wallMs: number; // 墙上时刻
  kept: boolean; // 是否应留在成片里
  recMs: number | null; // 成片时刻(kept 时有效)
}

/** 报拍按墙上时钟每 BEAT_MS 一声;落在暂停间隔里的被跳过 */
export function planBeats(tl: Timeline, totalWallMs: number): Beat[] {
  const beats: Beat[] = [];
  for (let n = 1; n * BEAT_MS <= totalWallMs; n++) {
    const wallMs = n * BEAT_MS;
    const recMs = tl.wallToRec(wallMs);
    beats.push({ index: n, wallMs, kept: recMs !== null, recMs });
  }
  return beats;
}
