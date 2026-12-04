/** 毫秒 -> 00:01.234 */
export function formatTime(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalMs = Math.round(clamped);
  const minutes = Math.floor(totalMs / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(
    millis,
  ).padStart(3, '0')}`;
}

/** SRT 用的 00:00:01,234 */
export function formatSrtTime(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalMs = Math.round(clamped);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60000);
  const seconds = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(
    seconds,
  ).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

/** 毫秒 -> 紧凑显示 1.23s */
export function formatDuration(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

let idCounter = 0;
export function uid(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
