/**
 * Web Audio 播放。
 * 只播放调用方给的窗口数组（含尾部补的静音），不接触完整混音，
 * 保证听到的长度/起点与波形窗口完全一致。
 * AudioContext 全页复用一个：浏览器对同一 origin 的并发 context 数有限制，
 * 每次播放新建会在反复试听后耗尽配额。
 */
import { linearResample } from './dsp.ts';

export class Player {
  private ctx: AudioContext | null = null;
  private node: AudioBufferSourceNode | null = null;

  get running(): boolean {
    return this.node !== null;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const Ctx: typeof AudioContext =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new Ctx();
    }
    return this.ctx;
  }

  async play(
    data: Float32Array,
    fromSampleRate: number,
    onEnded?: () => void,
  ): Promise<void> {
    this.stop();
    const ctx = this.ensureContext();
    await ctx.resume();

    const adapted = linearResample(data, fromSampleRate, ctx.sampleRate);
    const buffer = ctx.createBuffer(1, adapted.length, ctx.sampleRate);
    // copyToChannel 要求 ArrayBuffer 后备的数组，显式拷贝一份
    const backed = new Float32Array(adapted.length);
    backed.set(adapted);
    buffer.copyToChannel(backed, 0);

    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(ctx.destination);
    node.onended = () => {
      if (this.node === node) {
        this.node = null;
        onEnded?.();
      }
    };
    node.start();
    this.node = node;
  }

  stop(): void {
    if (this.node) {
      try {
        this.node.onended = null;
        this.node.stop();
      } catch {
        // 已停止的节点重复 stop 会抛异常，忽略
      }
      this.node = null;
    }
  }

  async close(): Promise<void> {
    this.stop();
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
  }
}
