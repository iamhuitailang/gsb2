import type { MergedStrike, RowId } from './model.ts';
import { TICKS_PER_BEAT } from './model.ts';

/**
 * 纯 Web Audio 合成的三种短打击声（无任何外部录音/采样）：
 * A —— 高频木鱼（正弦 + 快衰减）
 * B —— 梆子（三角波 + 带通）
 * C —— 低鼓（正弦下扫 + 长一点的衰减）
 * 多个声部同一 tick 敲击时，各自的短声同时发出、闪点也各自亮起，
 * tick 级别的合并由调度器保证只调度一次。
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;

  private ensure(): AudioContext {
    if (!this.ctx) {
      const Ctor: typeof AudioContext =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /** 用户手势里调用，解锁音频上下文。 */
  unlock(): void {
    this.ensure();
  }

  private strike(row: RowId, when: number, velocity = 1): void {
    const ctx = this.ensure();
    const out = this.master ?? ctx.destination;
    const t = when;

    if (row === 0) {
      // 木鱼：880Hz 正弦，0.12s
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.exponentialRampToValueAtTime(660, t + 0.08);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.55 * velocity, t + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.16);
    } else if (row === 1) {
      // 梆子：440Hz 三角波 + 带通，0.1s
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(440, t);
      filter.type = 'bandpass';
      filter.frequency.value = 1200;
      filter.Q.value = 2;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.5 * velocity, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      osc.connect(filter).connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.14);
    } else {
      // 低鼓：150 -> 60 Hz 下扫，0.22s
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(58, t + 0.12);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.7 * velocity, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.26);
    }
  }

  /** 调度一次合拍事件；同 tick 的多行在这里一起触发，外部只调一次。 */
  scheduleMerged(rows: RowId[], when: number): void {
    // 同时敲的声部越多，单个声音稍微收一点音量，避免炸响
    const velocity = rows.length > 1 ? 0.85 : 1;
    for (const row of rows) this.strike(row, when, velocity);
  }

  now(): number {
    return this.ensure().currentTime;
  }
}

export interface PlayerCallbacks {
  /** 某个 tick 的事件实际响起（用于闪点）。 */
  onStrike: (tick: number, rows: RowId[]) => void;
  /** 播放头移动（用于画竖线），参数为当前绝对 tick（可为小数）。 */
  onTick: (tick: number) => void;
  onEnded: () => void;
}

/**
 * lookahead 调度器：每 25ms 把未来 0.12s 内的事件排进 AudioContext 时钟，
 * 闪点用 setTimeout 对齐到音频时间。慢速只改 BPM，不改谱上任何时值。
 */
export class Player {
  private timer: number | null = null;
  private uiTimer: number | null = null;
  private endTimer: number | null = null;
  private nextIndex = 0;
  private startAudioTime = 0;
  private startWallTime = 0;
  private startTick = 0;
  private strikes: MergedStrike[] = [];
  private totalTicks = 0;
  private bpm = 60;
  private playing = false;

  constructor(
    private audio: AudioEngine,
    private cb: PlayerCallbacks,
  ) {}

  isPlaying(): boolean {
    return this.playing;
  }

  private secondsPerTick(): number {
    return 60 / this.bpm / TICKS_PER_BEAT;
  }

  /** tick -> 相对播放起点的秒数。 */
  private tickToSeconds(tick: number): number {
    return (tick - this.startTick) * this.secondsPerTick();
  }

  play(strikes: MergedStrike[], totalTicks: number, bpm: number, fromTick = 0): void {
    this.stop(false);
    this.audio.unlock();
    this.strikes = strikes.filter((s) => s.tick >= fromTick);
    this.totalTicks = totalTicks;
    this.bpm = bpm;
    this.startTick = fromTick;
    this.nextIndex = 0;
    this.startAudioTime = this.audio.now() + 0.08;
    // 墙钟基准：播放头与结束判定用 performance.now()，不依赖可能被节流的 AudioContext 时钟
    this.startWallTime = performance.now() + 80;
    this.playing = true;

    this.timer = window.setInterval(() => this.pump(), 25);
    this.uiTimer = window.setInterval(() => this.pumpUi(), 16);
    // 兜底结束定时器：即使 interval 被后台节流，到点也能可靠收尾
    const durationMs = (totalTicks - fromTick) * this.secondsPerTick() * 1000;
    this.endTimer = window.setTimeout(() => this.stop(), durationMs + 60);
    this.pump();
  }

  /** 墙钟 elapsed（秒），开头未到起点时钳制为 0。 */
  private wallElapsed(): number {
    return Math.max(0, (performance.now() - this.startWallTime) / 1000);
  }

  private pump(): void {
    if (!this.playing) return;
    const horizon = this.audio.now() + 0.12;
    while (this.nextIndex < this.strikes.length) {
      const s = this.strikes[this.nextIndex];
      const when = this.startAudioTime + this.tickToSeconds(s.tick);
      if (when > horizon) break;
      this.audio.scheduleMerged(s.rows, when);
      const delayMs = Math.max(0, (when - this.audio.now()) * 1000);
      window.setTimeout(() => this.cb.onStrike(s.tick, s.rows), delayMs);
      this.nextIndex++;
    }
    // 结束判定走墙钟，避免 AudioContext 时钟停摆时永不结束
    const durationSec = (this.totalTicks - this.startTick) * this.secondsPerTick();
    if (this.nextIndex >= this.strikes.length && this.wallElapsed() >= durationSec) {
      this.stop();
    }
  }

  private pumpUi(): void {
    if (!this.playing) return;
    const tick = this.startTick + this.wallElapsed() / this.secondsPerTick();
    this.cb.onTick(Math.min(Math.max(tick, this.startTick), this.totalTicks));
  }

  stop(notify = true): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    if (this.uiTimer !== null) window.clearInterval(this.uiTimer);
    if (this.endTimer !== null) window.clearTimeout(this.endTimer);
    this.timer = null;
    this.uiTimer = null;
    this.endTimer = null;
    const wasPlaying = this.playing;
    this.playing = false;
    if (notify && wasPlaying) this.cb.onEnded();
  }
}
