import { BUMP_H, CELL, GROOVE_D, INSET_RATIO } from '../geometry/constants.ts';
import type { DragPath, MarkKind, ProbeConfig, SweepResult, Symbol, Vec2 } from '../types.ts';

export interface RenderOptions {
  probe: ProbeConfig;
  path: DragPath | null;
  sweepResult: SweepResult | null;
  /** 回放进度 0..1;null 表示不回放、整条线画完 */
  replayProgress: number | null;
  hoverCell: { row: number; col: number } | null;
  selectedTool: MarkKind;
}

const COLORS = {
  plate: '#2b2f38',
  plateLight: '#3a404c',
  blank: '#454c59',
  bump: '#d9a441',
  bumpTop: '#f2c66d',
  groove: '#1b1e25',
  grooveEdge: '#566070',
  path: '#57d9c4',
  pathGhost: 'rgba(87,217,196,0.25)',
  cross: '#ff7a6b',
  graze: '#ffd166',
  hover: 'rgba(255,255,255,0.35)',
  probe: 'rgba(125,180,255,0.18)',
  probeEdge: 'rgba(125,180,255,0.7)',
};

/**
 * 斜视角投影:屏幕 y 被压缩,并按表面高度做垂直偏移,
 * 让凸点「立起来」、沟槽「陷下去」。viewAngleDeg=0 时为纯俯视。
 */
export class BoardRenderer {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  origin: Vec2 = { x: 0, y: 0 };
  scale = 1;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 画布上下文');
    this.ctx = ctx;
    this.width = canvas.width;
    this.height = canvas.height;
  }

  private project(x: number, y: number, h: number, viewDeg: number): Vec2 {
    const skew = Math.sin((viewDeg * Math.PI) / 180);
    return {
      x: this.origin.x + x * this.scale,
      y: this.origin.y + (y - h * skew * 1.6) * this.scale,
    };
  }

  /** 屏幕坐标 -> 画板坐标(投影只压缩 y 方向且编辑按平面落点取格,忽略高度项反算) */
  screenToBoard(sx: number, sy: number): Vec2 {
    return {
      x: (sx - this.origin.x) / this.scale,
      y: (sy - this.origin.y) / this.scale,
    };
  }

  render(symbol: Symbol, opts: RenderOptions): void {
    const { ctx } = this;
    const n = symbol.size;
    const board = n * CELL;
    this.scale = Math.min(this.width / (board + 24), this.height / (board + 30));
    this.origin = {
      x: (this.width - board * this.scale) / 2,
      y: (this.height - board * this.scale) / 2 + 8,
    };

    ctx.clearRect(0, 0, this.width, this.height);
    this.drawPlate(n, opts.probe.viewAngleDeg);

    // 先画沟槽(凹陷),再画凸点(凸起),保证遮挡顺序合理
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (symbol.cells[r * n + c] === 'groove') this.drawCell(r, c, 'groove', opts.probe.viewAngleDeg);
      }
    }
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const k = symbol.cells[r * n + c];
        if (k === 'bump' || k === 'blank') this.drawCell(r, c, k, opts.probe.viewAngleDeg);
      }
    }

    if (opts.hoverCell) this.drawHover(opts.hoverCell.row, opts.hoverCell.col, opts.probe.viewAngleDeg);
    if (opts.sweepResult) this.drawTouchHighlights(opts.sweepResult, opts.probe.viewAngleDeg);
    if (opts.path) this.drawPath(opts.path, opts.probe, opts.replayProgress);
  }

  private drawPlate(n: number, viewDeg: number): void {
    const { ctx } = this;
    const p0 = this.project(0, 0, 0, viewDeg);
    const p1 = this.project(n * CELL, n * CELL, 0, viewDeg);
    ctx.fillStyle = COLORS.plate;
    ctx.fillRect(p0.x, p0.y - 6 * this.scale, p1.x - p0.x, p1.y - p0.y + 6 * this.scale);
    ctx.strokeStyle = COLORS.plateLight;
    ctx.lineWidth = 1;
    for (let i = 1; i < n; i++) {
      const g = i * CELL;
      const a = this.project(g, 0, 0, viewDeg);
      const b = this.project(g, n * CELL, 0, viewDeg);
      const c = this.project(0, g, 0, viewDeg);
      const d = this.project(n * CELL, g, 0, viewDeg);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(d.x, d.y);
      ctx.stroke();
    }
  }

  private drawCell(row: number, col: number, kind: MarkKind, viewDeg: number): void {
    const { ctx } = this;
    const m = CELL * INSET_RATIO;
    const x0 = col * CELL + (kind === 'blank' ? 0.6 : m);
    const y0 = row * CELL + (kind === 'blank' ? 0.6 : m);
    const x1 = (col + 1) * CELL - (kind === 'blank' ? 0.6 : m);
    const y1 = (row + 1) * CELL - (kind === 'blank' ? 0.6 : m);

    if (kind === 'bump') {
      const base = this.project(x0, y0, 0, viewDeg);
      const top = this.project(x0, y0, BUMP_H, viewDeg);
      const w = (x1 - x0) * this.scale;
      const h = (y1 - y0) * this.scale;
      // 侧壁
      ctx.fillStyle = '#a87a2c';
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(top.x, top.y);
      ctx.lineTo(top.x + w, top.y);
      ctx.lineTo(base.x + w, base.y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#8f6424';
      ctx.beginPath();
      ctx.moveTo(base.x + w, base.y);
      ctx.lineTo(top.x + w, top.y);
      ctx.lineTo(top.x + w, top.y + h);
      ctx.lineTo(base.x + w, base.y + h);
      ctx.closePath();
      ctx.fill();
      // 顶面
      const t = this.project(x0, y0, BUMP_H, viewDeg);
      ctx.fillStyle = COLORS.bumpTop;
      ctx.fillRect(t.x, t.y, w, h);
      ctx.strokeStyle = COLORS.bump;
      ctx.strokeRect(t.x, t.y, w, h);
    } else if (kind === 'groove') {
      const t = this.project(x0, y0, -GROOVE_D, viewDeg);
      const w = (x1 - x0) * this.scale;
      const h = (y1 - y0) * this.scale;
      // 槽口边缘
      const rim = this.project(x0, y0, 0, viewDeg);
      ctx.fillStyle = COLORS.grooveEdge;
      ctx.fillRect(rim.x - 1, rim.y - 1, w + 2, h + 2);
      ctx.fillStyle = COLORS.groove;
      ctx.fillRect(t.x, t.y, w, h);
    } else {
      const t = this.project(x0, y0, 0, viewDeg);
      ctx.fillStyle = COLORS.blank;
      ctx.fillRect(t.x, t.y, (x1 - x0) * this.scale, (y1 - y0) * this.scale);
    }
  }

  private drawHover(row: number, col: number, viewDeg: number): void {
    const t = this.project(col * CELL, row * CELL, 0, viewDeg);
    this.ctx.fillStyle = COLORS.hover;
    this.ctx.fillRect(t.x, t.y, CELL * this.scale, CELL * this.scale);
  }

  private drawTouchHighlights(result: SweepResult, viewDeg: number): void {
    const { ctx } = this;
    for (const tc of result.touched) {
      const m = CELL * INSET_RATIO;
      const pad = tc.level === 'cross' ? m : 0;
      const t = this.project(tc.col * CELL + pad, tc.row * CELL + pad, 0, viewDeg);
      const side = (CELL - pad * 2) * this.scale;
      ctx.strokeStyle = tc.level === 'cross' ? COLORS.cross : COLORS.graze;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(t.x, t.y, side, side);
    }
  }

  private drawPath(path: DragPath, probe: ProbeConfig, replayProgress: number | null): void {
    if (path.length < 2) return;
    const { ctx } = this;
    const count = replayProgress === null ? path.length : Math.max(2, Math.ceil(replayProgress * (path.length - 1)) + 1);
    const shown = path.slice(0, count);

    // 触针宽度带(取首段方向近似;逐段方向在采样引擎里精确处理)
    if (shown.length >= 2) {
      ctx.strokeStyle = COLORS.probe;
      ctx.lineWidth = probe.width * this.scale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const p0 = this.project(shown[0].x, shown[0].y, 0, probe.viewAngleDeg);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < shown.length; i++) {
        const p = this.project(shown[i].x, shown[i].y, 0, probe.viewAngleDeg);
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    // 中心线
    ctx.strokeStyle = COLORS.path;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    const p0 = this.project(shown[0].x, shown[0].y, 0, probe.viewAngleDeg);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < shown.length; i++) {
      const p = this.project(shown[i].x, shown[i].y, 0, probe.viewAngleDeg);
      ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // 起终点
    const start = this.project(shown[0].x, shown[0].y, 0, probe.viewAngleDeg);
    const end = this.project(shown[shown.length - 1].x, shown[shown.length - 1].y, 0, probe.viewAngleDeg);
    ctx.fillStyle = COLORS.path;
    ctx.beginPath();
    ctx.arc(start.x, start.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = COLORS.cross;
    ctx.beginPath();
    ctx.arc(end.x, end.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}
