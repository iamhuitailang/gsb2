/**
 * 短合成音核对：用 Web Audio 生成简单的正弦+谐波音，
 * 不需要任何音频文件或网络资源。
 */

let ctx: AudioContext | null = null;

function audioContext(): AudioContext {
  if (!ctx) {
    const Ctor = window.AudioContext ??
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new Ctor();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

/** MIDI 音高 -> 频率（A4=69 -> 440Hz）。 */
export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export interface ToneOptions {
  duration?: number;
  /** 起奏延迟（秒），用于排序列播 */
  delay?: number;
  /** 音量 0..1 */
  gain?: number;
}

/** 播放一个短音。 */
export function playTone(midi: number, opts: ToneOptions = {}): void {
  const ac = audioContext();
  const { duration = 0.45, delay = 0, gain = 0.22 } = opts;
  const start = ac.currentTime + delay;

  const osc = ac.createOscillator();
  const osc2 = ac.createOscillator();
  const g = ac.createGain();
  osc.type = 'sine';
  osc2.type = 'triangle';
  const freq = midiToFreq(midi);
  osc.frequency.value = freq;
  osc2.frequency.value = freq;

  const g2 = ac.createGain();
  g2.gain.value = 0.25;

  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(gain, start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  osc.connect(g);
  osc2.connect(g2);
  g2.connect(g);
  g.connect(ac.destination);
  osc.start(start);
  osc2.start(start);
  osc.stop(start + duration + 0.05);
  osc2.stop(start + duration + 0.05);
}

/** 依次播放一列音（可用于核对整条旋律或延音两端）。 */
export function playSequence(midis: number[], noteDur = 0.4): void {
  midis.forEach((midi, i) => {
    playTone(midi, { duration: noteDur * 0.95, delay: i * noteDur });
  });
}

/**
 * 核对延音：先分别弹两端，再把两端作为一个连贯长音弹出。
 * 两端同音时听感完全平滑；不同音时能明显听到接缝。
 */
export function playTieCheck(fromMidi: number, toMidi: number): void {
  playTone(fromMidi, { duration: 0.35, delay: 0 });
  playTone(toMidi, { duration: 0.35, delay: 0.45 });
  // 连贯长音：若同音则等同一个音延续
  playTone(fromMidi, { duration: 0.5, delay: 1.0, gain: 0.18 });
  playTone(toMidi, { duration: 0.7, delay: 1.5, gain: 0.18 });
}
