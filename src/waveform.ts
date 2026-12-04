/**
 * Canvas 波形渲染：同一时间窗内多层折线叠加。
 * - 逐像素列做 min/max 抽取画波形柱，样点再多也不糊
 * - 反射到达时刻虚线标记、样点级光标、悬停十字线与逐层数值得
 * - 颜色只承担分组，名称同时出现在图例与 tooltip，不靠颜色单独传意
 */

export interface WaveformLayer {
  name: string;
  data: Float32Array;
  color: string;
  visible: boolean;
}

export interface WaveformMarker {
  /** 相对窗口起点的样点序号 */
  sample: number;
  color: string;
  label: string;
}

export interface HoverInfo {
  /** 相对窗口起点的样点序号 */
  sample: number;
  /** 全局样点序号（加上窗口起点） */
  globalSample: number;
  timeMs: number;
  x: number;
  y: number;
  values: { name: string; value: number; color: string }[];
}

export interface WaveformOptions {
  sampleRate: number;
  windowStart: number;
  cursorSample: number | null;
  markers: WaveformMarker[];
  onHover?: (info: HoverInfo | null) => void;
  onPick?: (sample: number) => void;
}

const PADDING = { top: 14, right: 12, bottom: 22, left: 44 };

export class WaveformView {
  private canvas: HTMLCanvasElement;
  private layers: WaveformLayer[] = [];
  private opts: WaveformOptions | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.addEventListener('pointermove', (e) => this.handleMove(e));
    canvas.addEventListener('pointerleave', () => this.opts?.onHover?.(null));
    canvas.addEventListener('pointerdown', (e) => {
      const s = this.eventToSample(e);
      if (s !== null) this.opts?.onPick?.(s);
    });
  }

  render(layers: WaveformLayer[], opts: WaveformOptions): void {
    this.layers = layers;
    this.opts = opts;
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const styles = getComputedStyle(canvas);
    const surface = styles.getPropertyValue('--surface-1').trim() || '#fcfcfb';
    const grid = styles.getPropertyValue('--gridline').trim() || '#e1e0d9';
    const baseline = styles.getPropertyValue('--baseline').trim() || '#c3c2b7';
    const ink = styles.getPropertyValue('--text-muted').trim() || '#898781';

    ctx.fillStyle = surface;
    ctx.fillRect(0, 0, w, h);

    const plotX = PADDING.left;
    const plotW = w - PADDING.left - PADDING.right;
    const plotY = PADDING.top;
    const plotH = h - PADDING.top - PADDING.bottom;
    const midY = plotY + plotH / 2;
    const n = layers[0]?.data.length ?? 1;

    // 网格与幅度刻度（固定 ±1、±0.5、0）
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (const amp of [1, 0.5, 0, -0.5, -1]) {
      const y = midY - (amp * plotH) / 2;
      ctx.strokeStyle = amp === 0 ? baseline : grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.textAlign = 'right';
      ctx.fillText(amp.toFixed(1), plotX - 6, y);
    }

    // 时间轴刻度（取整齐的毫秒间隔）
    ctx.textAlign = 'center';
    const msPerSample = 1000 / opts.sampleRate;
    const targetTicks = 8;
    const spanMs = n * msPerSample;
    const stepMs = niceStep(spanMs / targetTicks);
    const startMs = opts.windowStart * msPerSample;
    const firstTick = Math.ceil(startMs / stepMs) * stepMs;
    for (let t = firstTick; t < startMs + spanMs; t += stepMs) {
      const x = plotX + ((t - startMs) / msPerSample / n) * plotW;
      ctx.strokeStyle = grid;
      ctx.beginPath();
      ctx.moveTo(x, plotY);
      ctx.lineTo(x, plotY + plotH);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.fillText(`${Math.round(t)}`, x, plotY + plotH + 11);
    }

    // 各层波形（先画参考层、最后画混音，靠顺序保证主次）
    for (const layer of layers) {
      if (!layer.visible || layer.data.length === 0) continue;
      this.drawLayer(ctx, layer, plotX, plotW, midY, plotH, n);
    }

    // 到达时刻标记
    for (const m of opts.markers) {
      if (m.sample < 0 || m.sample >= n) continue;
      const x = plotX + (m.sample / n) * plotW;
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = m.color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, plotY);
      ctx.lineTo(x, plotY + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = m.color;
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      const label = `${m.label} · #${opts.windowStart + m.sample}`;
      ctx.fillText(label, Math.min(x + 4, plotX + plotW - 90), plotY + 8);
      ctx.restore();
    }

    // 样点光标
    if (opts.cursorSample !== null && opts.cursorSample >= 0 && opts.cursorSample < n) {
      const x = plotX + (opts.cursorSample / n) * plotW;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, plotY);
      ctx.lineTo(x, plotY + plotH);
      ctx.stroke();
    }
  }

  private drawLayer(
    ctx: CanvasRenderingContext2D,
    layer: WaveformLayer,
    plotX: number,
    plotW: number,
    midY: number,
    plotH: number,
    n: number,
  ): void {
    const toY = (v: number) => midY - (Math.max(-1, Math.min(1, v)) * plotH) / 2;
    ctx.strokeStyle = layer.color;
    ctx.fillStyle = layer.color;
    ctx.lineWidth = 1.1;
    const samplesPerPx = n / plotW;

    if (samplesPerPx <= 1) {
      // 放大到样点级：折线 + 样点圆点
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = plotX + (i / n) * plotW;
        const y = toY(layer.data[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = plotX + (i / n) * plotW;
        ctx.arc(x, toY(layer.data[i]), 1.6, 0, Math.PI * 2);
      }
      ctx.fill();
      return;
    }

    // 每像素列画 min/max 竖柱，保留窄尖峰
    for (let px = 0; px < Math.ceil(plotW); px++) {
      const i0 = Math.floor((px / plotW) * n);
      const i1 = Math.max(i0 + 1, Math.ceil(((px + 1) / plotW) * n));
      let min = Infinity;
      let max = -Infinity;
      for (let i = i0; i < i1 && i < n; i++) {
        const v = layer.data[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (min === Infinity) continue;
      const x = plotX + px;
      ctx.fillRect(x, toY(max), 1, Math.max(1, toY(min) - toY(max)));
    }
  }

  private eventToSample(e: PointerEvent): number | null {
    const rect = this.canvas.getBoundingClientRect();
    const plotW = rect.width - PADDING.left - PADDING.right;
    const x = e.clientX - rect.left - PADDING.left;
    if (x < 0 || x > plotW || !this.opts || this.layers.length === 0) return null;
    const n = this.layers[0].data.length;
    return Math.min(n - 1, Math.max(0, Math.round((x / plotW) * n)));
  }

  private handleMove(e: PointerEvent): void {
    if (!this.opts) return;
    const s = this.eventToSample(e);
    if (s === null) {
      this.opts.onHover?.(null);
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    this.opts.onHover?.({
      sample: s,
      globalSample: s + this.opts.windowStart,
      timeMs: ((s + this.opts.windowStart) / this.opts.sampleRate) * 1000,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      values: this.layers
        .filter((l) => l.visible)
        .map((l) => ({ name: l.name, value: l.data[s], color: l.color })),
    });
  }
}

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10;
  return nice * pow;
}
