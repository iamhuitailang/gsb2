/**
 * Web Audio 播放封装：整段播放、区域循环试听（用于两种渐变长度 A/B 试听）。
 * AudioContext 必须在用户手势后创建/恢复。
 */
export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private onEndedCallback: (() => void) | null = null;
  /** 任何原因导致播放停止（含被新播放顶替）时触发，供各面板复位按钮文案 */
  private stopListeners = new Set<() => void>();

  addStopListener(listener: () => void): () => void {
    this.stopListeners.add(listener);
    return () => this.stopListeners.delete(listener);
  }

  private ensureContext(sampleRate: number): AudioContext {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ sampleRate });
    }
    return this.ctx;
  }

  async load(samples: Float32Array, sampleRate: number): Promise<void> {
    this.stop();
    const ctx = this.ensureContext(sampleRate);
    const audioBuffer = ctx.createBuffer(1, samples.length, sampleRate);
    audioBuffer.getChannelData(0).set(samples);
    this.buffer = audioBuffer;
  }

  isPlaying(): boolean {
    return this.source !== null;
  }

  async resume(): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
  }

  /**
   * 播放。region 给定时循环播放该帧区间（试听接缝用），否则整段播放一次。
   */
  async play(
    samples: Float32Array,
    sampleRate: number,
    region?: { startFrame: number; endFrame: number },
    onEnded?: () => void,
  ): Promise<void> {
    this.stop();
    await this.load(samples, sampleRate);
    const ctx = this.ensureContext(sampleRate);
    await ctx.resume();
    if (!this.buffer) return;

    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.connect(ctx.destination);
    this.onEndedCallback = onEnded ?? null;

    if (region) {
      source.loop = true;
      source.loopStart = region.startFrame / sampleRate;
      source.loopEnd = region.endFrame / sampleRate;
      source.start(0, source.loopStart);
    } else {
      source.start();
      source.onended = () => {
        if (this.source === source) {
          this.source = null;
          this.onEndedCallback?.();
          this.onEndedCallback = null;
        }
      };
    }
    this.source = source;
  }

  stop(): void {
    const hadSource = this.source !== null;
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {
        // 已停止的 source 再 stop 会抛异常，忽略
      }
      this.source = null;
    }
    if (this.onEndedCallback) {
      const cb = this.onEndedCallback;
      this.onEndedCallback = null;
      cb();
    } else if (hadSource) {
      for (const listener of this.stopListeners) listener();
    }
  }

  get currentTimeS(): number {
    return this.ctx?.currentTime ?? 0;
  }
}
