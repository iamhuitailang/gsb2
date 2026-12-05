/**
 * Canvas 波形视图：
 * - 按像素列降采样（min/max 包络），不依赖每像素重算；
 * - 支持分段着色（原始 / 复制 / 混合）、缺口阴影、事件标记、播放头；
 * - 暴露 timeAtX 与 playhead 绘制，供主循环和悬停提示复用。
 */
import { AudioEvent, FillSegment } from '../audio/types';
import { PALETTE } from './palette';

export interface WaveformOptions {
  height?: number;
  fill?: string;
  background?: string;
  gridColor?: string;
  inkColor?: string;
}

export interface MarkedRegion {
  startFrame: number;
  endFrame: number;
  color: string;
  borderColor?: string;
  label?: string;
}

export interface WaveformDrawArgs {
  samples: Float32Array;
  sampleRate: number;
  regions?: MarkedRegion[];
  segments?: FillSegment[];
  segmentColors?: Record<'copied' | 'blend', string>;
  events?: AudioEvent[];
  eventColor?: string;
  hiddenEventColor?: string;
  playheadFrame?: number | null;
}

export class WaveformView {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private height: number;
  private dpr = 1;
  private totalFrames = 0;
  private envelope: { min: number; max: number }[] = [];
  private samplesRef: Float32Array | null = null;

  constructor(canvas: HTMLCanvasElement, options: WaveformOptions = {}) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 上下文不可用');
    this.ctx = ctx;
    this.height = options.height ?? 140;
  }

  /** 设备像素比变化或容器尺寸变化时调用 */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  get cssWidth(): number {
    return this.canvas.getBoundingClientRect().width;
  }

  private computeEnvelope(samples: Float32Array): void {
    const width = this.cssWidth;
    this.samplesRef = samples;
    this.totalFrames = samples.length;
    this.envelope = new Array(Math.max(1, Math.floor(width)));
    const perColumn = samples.length / this.envelope.length;
    for (let col = 0; col < this.envelope.length; col++) {
      const start = Math.floor(col * perColumn);
      const end = Math.max(start + 1, Math.floor((col + 1) * perColumn));
      let min = Infinity;
      let max = -Infinity;
      for (let i = start; i < end && i < samples.length; i++) {
        const v = samples[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      this.envelope[col] = { min: min === Infinity ? 0 : min, max: max === -Infinity ? 0 : max };
    }
  }

  frameAtX(x: number): number {
    const width = this.cssWidth;
    return Math.round((x / width) * this.totalFrames);
  }

  timeAtX(x: number, sampleRate: number): number {
    return this.frameAtX(x) / sampleRate;
  }

  xAtFrame(frame: number): number {
    if (!this.totalFrames) return 0;
    return (frame / this.totalFrames) * this.cssWidth;
  }

  sampleAtX(x: number): number {
    if (!this.samplesRef) return 0;
    const frame = Math.min(this.totalFrames - 1, Math.max(0, this.frameAtX(x)));
    return this.samplesRef[frame];
  }

  draw(args: WaveformDrawArgs): void {
    const { samples, sampleRate } = args;
    const width = this.cssWidth;
    const height = this.height;
    const ctx = this.ctx;

    if (this.totalFrames !== samples.length || this.samplesRef !== samples) this.computeEnvelope(samples);
    ctx.clearRect(0, 0, width, height);

    // 中线与网格
    const mid = height / 2;
    ctx.strokeStyle = PALETTE.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, mid + 0.5);
    ctx.lineTo(width, mid + 0.5);
    ctx.stroke();
    this.drawTimeGrid(width, height, sampleRate);

    // 区域底色（缺口、候选段等）
    for (const region of args.regions ?? []) {
      const x1 = this.xAtFrame(region.startFrame);
      const x2 = this.xAtFrame(region.endFrame);
      ctx.fillStyle = region.color;
      ctx.fillRect(x1, 0, Math.max(1, x2 - x1), height);
      if (region.borderColor) {
        ctx.strokeStyle = region.borderColor;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x1 + 0.75, 0.75, Math.max(1, x2 - x1 - 1.5), height - 1.5);
      }
      if (region.label) {
        ctx.fillStyle = PALETTE.inkMuted;
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(region.label, x1 + 4, 11);
      }
    }

    // 分段着色波形
    const segColors = args.segmentColors ?? { copied: PALETTE.series2, blend: PALETTE.series4 };
    for (let col = 0; col < this.envelope.length; col++) {
      const frame = Math.round(((col + 0.5) / this.envelope.length) * this.totalFrames);
      let color = PALETTE.waveform;
      if (args.segments) {
        for (const seg of args.segments) {
          if (frame >= seg.startFrame && frame < seg.endFrame) {
            color = seg.kind === 'copied' ? segColors.copied : segColors.blend;
            break;
          }
        }
      }
      const { min, max } = this.envelope[col];
      const y1 = mid - max * (mid - 4);
      const y2 = mid - min * (mid - 4);
      ctx.fillStyle = color;
      ctx.fillRect(col, y1, 1, Math.max(1, y2 - y1));
    }

    // 事件标记（脉冲三角 / 隐藏事件菱形），文字色用文本令牌而非系列色
    for (const event of args.events ?? []) {
      const x = this.xAtFrame(event.frame);
      const color = event.kind === 'hidden' ? (args.hiddenEventColor ?? PALETTE.statusCritical) : (args.eventColor ?? PALETTE.statusWarning);
      ctx.fillStyle = color;
      if (event.kind === 'hidden') {
        this.drawDiamond(x, 12, 6);
      } else {
        this.drawTriangle(x, height - 4, 7);
      }
    }

    // 播放头
    if (args.playheadFrame != null) {
      const x = this.xAtFrame(args.playheadFrame);
      ctx.strokeStyle = PALETTE.inkPrimary;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
      ctx.stroke();
    }
  }

  private drawTimeGrid(width: number, height: number, sampleRate: number): void {
    const ctx = this.ctx;
    const durationS = this.totalFrames / sampleRate;
    const stepS = durationS > 6 ? 1 : 0.5;
    ctx.strokeStyle = PALETTE.grid;
    ctx.fillStyle = PALETTE.inkMuted;
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (let t = 0; t <= durationS + 1e-6; t += stepS) {
      const x = (t / durationS) * width;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
      ctx.stroke();
      ctx.fillText(`${t.toFixed(1)}s`, x, height - 2);
    }
    ctx.textAlign = 'left';
  }

  private drawTriangle(cx: number, baseY: number, size: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(cx, baseY - size * 2);
    ctx.lineTo(cx - size, baseY);
    ctx.lineTo(cx + size, baseY);
    ctx.closePath();
    ctx.fill();
  }

  private drawDiamond(cx: number, cy: number, size: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size);
    ctx.lineTo(cx + size, cy);
    ctx.lineTo(cx, cy + size);
    ctx.lineTo(cx - size, cy);
    ctx.closePath();
    ctx.fill();
  }
}
