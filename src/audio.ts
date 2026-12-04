// 合成提示音：不依赖任何音频素材，全部用 WebAudio 现场合成

let ctx: AudioContext | null = null;

export function audioContext(): AudioContext {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

/** 在 when（AudioContext 时间）处放一个短促点击 */
function scheduleClick(ac: AudioContext, when: number, freq: number, gain: number, dur = 0.045): void {
  const osc = ac.createOscillator();
  const env = ac.createGain();
  osc.type = 'square';
  osc.frequency.value = freq;
  env.gain.setValueAtTime(gain, when);
  env.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  osc.connect(env).connect(ac.destination);
  osc.start(when);
  osc.stop(when + dur + 0.01);
}

export interface ScheduledPlayback {
  stop(): void;
  startedAt: number; // AudioContext 时间，用于播放头
  duration: number;
}

/**
 * 播放一组事件。time 为相对秒（从 0 开始）。
 * kind: viseme=口型 onset，whole=整秒刻度，half=半秒刻度
 */
export function playEvents(
  events: Array<{ time: number; kind: 'viseme' | 'whole' | 'half' }>,
): ScheduledPlayback {
  const ac = audioContext();
  const startedAt = ac.currentTime + 0.05;
  let duration = 0;
  const oscs: OscillatorNode[] = [];
  for (const e of events) {
    const when = startedAt + e.time;
    duration = Math.max(duration, e.time);
    if (e.kind === 'viseme') scheduleClick(ac, when, 1800, 0.25);
    else if (e.kind === 'whole') scheduleClick(ac, when, 880, 0.10, 0.03);
    else scheduleClick(ac, when, 620, 0.06, 0.025);
  }
  return {
    startedAt,
    duration,
    stop() { /* 点击极短，无需逐个停止；保留接口供将来长音使用 */ void oscs; },
  };
}

/** 当前播放进度（秒），配合播放头动画 */
export function elapsed(pb: ScheduledPlayback): number {
  return audioContext().currentTime - pb.startedAt;
}
