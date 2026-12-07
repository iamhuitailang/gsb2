// Canvas 渲染：世界坐标(米, y 向上) <-> 屏幕像素(向下)，含高分屏处理与命中测试。

import { DEG, Mic, Polyline, Vec2, dist, pointAt, sub, tangentAt } from './lib/geometry';
import { RouteSegment } from './lib/coverage';
import { Room } from './scenarios';

export interface ViewTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

const KIND_COLORS: Record<RouteSegment['kind'], string> = {
  none: '#d8483c',
  one: '#e8b52b',
  both: '#2f9e54',
};

export function computeTransform(canvas: HTMLCanvasElement, room: Room): ViewTransform {
  const pad = 46;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const scale = Math.min((w - pad * 2) / room.width, (h - pad * 2) / room.height);
  const offsetX = (w - room.width * scale) / 2;
  const offsetY = (h + room.height * scale) / 2;
  return { scale, offsetX, offsetY };
}

export function worldToScreen(p: Vec2, t: ViewTransform): Vec2 {
  return { x: t.offsetX + p.x * t.scale, y: t.offsetY - p.y * t.scale };
}

export function screenToWorld(p: Vec2, t: ViewTransform): Vec2 {
  return { x: (p.x - t.offsetX) / t.scale, y: (t.offsetY - p.y) / t.scale };
}

export interface RenderInput {
  ctx: CanvasRenderingContext2D;
  room: Room;
  path: Polyline;
  mics: Mic[];
  segments: RouteSegment[];
  transform: ViewTransform;
  selectedS: number | null;
  hoverS: number | null;
  timeCursorS: number | null;
  ghostMics?: Mic[];
  showTimeLabels?: boolean;
  /** 导出模式：打印级分辨率与标注。 */
  forExport?: boolean;
}

function sectorPath(ctx: CanvasRenderingContext2D, m: Mic, t: ViewTransform): void {
  const c = worldToScreen(m.pos, t);
  const r = m.range * t.scale;
  const a0 = (m.heading - m.halfAngle) * DEG;
  const a1 = (m.heading + m.halfAngle) * DEG;
  ctx.beginPath();
  ctx.moveTo(c.x, c.y);
  ctx.arc(c.x, c.y, r, -a1, -a0); // 屏幕 y 向下，角度取负
  ctx.closePath();
}

export function render(input: RenderInput): void {
  const { ctx, room, path, mics, segments, transform: tr } = input;
  const dpr = input.forExport ? 1 : window.devicePixelRatio || 1;
  const W = ctx.canvas.width / dpr;
  const H = ctx.canvas.height / dpr;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // 背景网格
  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#e3e6eb';
  ctx.lineWidth = 1;
  const grid = 1;
  const p0 = worldToScreen({ x: 0, y: 0 }, tr);
  const pRoom = worldToScreen({ x: room.width, y: room.height }, tr);
  ctx.beginPath();
  for (let x = 0; x <= room.width; x += grid) {
    const sx = p0.x + x * tr.scale;
    ctx.moveTo(sx, p0.y);
    ctx.lineTo(sx, pRoom.y);
  }
  for (let y = 0; y <= room.height; y += grid) {
    const sy = p0.y - y * tr.scale;
    ctx.moveTo(p0.x, sy);
    ctx.lineTo(pRoom.x, sy);
  }
  ctx.stroke();

  // 场地边框
  ctx.strokeStyle = '#3a4252';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(p0.x, pRoom.y, room.width * tr.scale, room.height * tr.scale);

  // 障碍物
  for (const b of room.blocks) {
    const a = worldToScreen({ x: b.x, y: b.y + b.h }, tr);
    ctx.fillStyle = '#d9dde4';
    ctx.strokeStyle = '#9aa3b0';
    ctx.lineWidth = 1.5;
    ctx.fillRect(a.x, a.y, b.w * tr.scale, b.h * tr.scale);
    ctx.strokeRect(a.x, a.y, b.w * tr.scale, b.h * tr.scale);
    ctx.fillStyle = '#6a7280';
    ctx.font = `${Math.max(10, 11 * tr.scale / 40)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(b.label, a.x + (b.w * tr.scale) / 2, a.y + (b.h * tr.scale) / 2 + 3);
  }

  // 对照方案的旧话筒（半透明虚影 + 虚线扇区）
  if (input.ghostMics) {
    for (const m of input.ghostMics) drawMicSector(ctx, m, tr, true);
  }

  // 当前扇区
  for (const m of mics) drawMicSector(ctx, m, tr, false);

  // 路线底衬
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  path.points.forEach((p, i) => {
    const s = worldToScreen(p, tr);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.strokeStyle = '#9aa3b0';
  ctx.lineWidth = 12;
  ctx.stroke();

  // 分类色带：按解析区间逐段画，短缺口也完整保留
  for (const seg of segments) drawBand(ctx, path, seg, tr, input.forExport ? 1.5 : 1);

  // 缺口的醒目标记（色带本身可能只有几像素）；短缺口额外标注厘米数
  const noneSegs = segments.filter((s) => s.kind === 'none');
  for (const seg of noneSegs) {
    const mid = (seg.iv.a + seg.iv.b) / 2;
    const c = worldToScreen(pointAt(path, mid), tr);
    ctx.beginPath();
    ctx.arc(c.x, c.y, 7, 0, Math.PI * 2);
    ctx.strokeStyle = '#d8483c';
    ctx.lineWidth = 2;
    ctx.stroke();
    const gapLen = seg.iv.b - seg.iv.a;
    // 只给不足 0.25m 的短缺口打文字标签（长缺口在面板和底部汇总里已可见）
    if (gapLen < 0.25) {
      const ang = tangentAt(path, mid) * DEG;
      // 法向（屏幕坐标）；取朝场地内侧的一侧，避免标签被场地边框裁切
      const center = worldToScreen({ x: room.width / 2, y: room.height / 2 }, tr);
      let nx = Math.sin(ang);
      let ny = Math.cos(ang);
      if ((center.x - c.x) * nx + (center.y - c.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const label = `缺口 ${(gapLen * 100).toFixed(1)}cm`;
      ctx.font = 'bold 11px sans-serif';
      const w = ctx.measureText(label).width;
      const lx = c.x + nx * 15;
      const ly = c.y + ny * 15 - 4;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fillRect(lx - 3, ly - 10, w + 6, 15);
      ctx.fillStyle = '#d8483c';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(label, lx, ly);
    }
  }

  // 拐点与秒数标注
  path.points.forEach((p, i) => {
    const c = worldToScreen(p, tr);
    ctx.beginPath();
    ctx.arc(c.x, c.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#3a4252';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#3a4252';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`P${i}`, c.x, c.y - 9);
  });

  if (input.showTimeLabels) drawTimeTicks(ctx, path, tr);

  // 选中 / 悬停位置
  if (input.selectedS !== null) drawMarker(ctx, path, input.selectedS, tr, '#1f2530', 6);
  if (input.hoverS !== null) drawMarker(ctx, path, input.hoverS, tr, '#5a6472', 4);

  // 时间游标（走位小人）
  if (input.timeCursorS !== null) {
    const c = worldToScreen(pointAt(path, input.timeCursorS), tr);
    ctx.beginPath();
    ctx.arc(c.x, c.y, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#1f2530';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 话筒本体与方向手柄
  for (const m of mics) drawMicBody(ctx, m, tr, false);
  if (input.ghostMics) {
    for (const m of input.ghostMics) drawMicBody(ctx, m, tr, true);
  }

  // 图例
  drawLegend(ctx, W, input.forExport);

  ctx.restore();
}

function drawMicSector(ctx: CanvasRenderingContext2D, m: Mic, tr: ViewTransform, ghost: boolean): void {
  ctx.save();
  sectorPath(ctx, m, tr);
  ctx.globalAlpha = ghost ? 0.12 : 0.22;
  ctx.fillStyle = m.color;
  ctx.fill();
  ctx.globalAlpha = ghost ? 0.5 : 0.9;
  ctx.strokeStyle = m.color;
  ctx.lineWidth = ghost ? 1 : 1.6;
  ctx.setLineDash(ghost ? [5, 4] : []);
  ctx.stroke();
  ctx.setLineDash([]);

  // 完整距离圆（虚线），帮助看圆弧与拐点的关系
  const c = worldToScreen(m.pos, tr);
  ctx.globalAlpha = ghost ? 0.25 : 0.45;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.arc(c.x, c.y, m.range * tr.scale, 0, Math.PI * 2);
  ctx.strokeStyle = m.color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawBand(
  ctx: CanvasRenderingContext2D,
  path: Polyline,
  seg: RouteSegment,
  tr: ViewTransform,
  alpha: number,
): void {
  const color = KIND_COLORS[seg.kind];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 7;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  const start = worldToScreen(pointAt(path, seg.iv.a), tr);
  ctx.moveTo(start.x, start.y);
  // 区间可能跨过拐点，用细分点沿折线连接
  const steps = Math.max(2, Math.ceil((seg.iv.b - seg.iv.a) * 8));
  for (let k = 1; k <= steps; k++) {
    const s = seg.iv.a + ((seg.iv.b - seg.iv.a) * k) / steps;
    const p = worldToScreen(pointAt(path, s), tr);
    ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawMarker(ctx: CanvasRenderingContext2D, path: Polyline, s: number, tr: ViewTransform, color: string, r: number): void {
  const c = worldToScreen(pointAt(path, s), tr);
  ctx.beginPath();
  ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawMicBody(ctx: CanvasRenderingContext2D, m: Mic, tr: ViewTransform, ghost: boolean): void {
  const c = worldToScreen(m.pos, tr);
  const tip = worldToScreen(
    {
      x: m.pos.x + Math.cos(m.heading * DEG) * (m.range * 0.28 + 0.5),
      y: m.pos.y + Math.sin(m.heading * DEG) * (m.range * 0.28 + 0.5),
    },
    tr,
  );
  ctx.save();
  ctx.globalAlpha = ghost ? 0.45 : 1;
  // 方向轴
  ctx.strokeStyle = m.color;
  ctx.lineWidth = 2;
  ctx.setLineDash(ghost ? [4, 3] : []);
  ctx.beginPath();
  ctx.moveTo(c.x, c.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.stroke();
  ctx.setLineDash([]);
  // 方向手柄（可拖）
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, ghost ? 5 : 6, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.strokeStyle = m.color;
  ctx.lineWidth = 2;
  ctx.stroke();
  // 本体
  ctx.beginPath();
  ctx.arc(c.x, c.y, ghost ? 8 : 9, 0, Math.PI * 2);
  ctx.fillStyle = ghost ? '#fff' : m.color;
  ctx.fill();
  ctx.strokeStyle = ghost ? m.color : '#fff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = ghost ? m.color : '#fff';
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(m.name.replace('话筒 ', ''), c.x, c.y + 0.5);
  ctx.textBaseline = 'alphabetic';
  ctx.restore();
}

function drawTimeTicks(ctx: CanvasRenderingContext2D, path: Polyline, tr: ViewTransform): void {
  let total = 0;
  for (let i = 0; i < path.points.length - 1; i++) {
    total += dist(path.points[i], path.points[i + 1]);
  }
  const step = total > 24 ? 4 : total > 12 ? 2 : 1;
  ctx.save();
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let s = 0; s <= total + 1e-9; s += step) {
    const c = worldToScreen(pointAt(path, s), tr);
    ctx.fillStyle = '#1f2530';
    ctx.beginPath();
    ctx.arc(c.x, c.y, 2.4, 0, Math.PI * 2);
    ctx.fill();
    // 沿当前线段切线的法向偏移标签，避免压在竖线/横线上
    const ang = (tangentAt(path, s) * DEG);
    const nx = -Math.sin(ang);
    const ny = -Math.cos(ang); // 屏幕坐标 y 向下，法向取 (-sin, -cos)
    const lx = c.x + nx * 13;
    const ly = c.y + ny * 13;
    const label = `${s}s`;
    const w = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(lx - w / 2 - 2, ly - 7, w + 4, 14);
    ctx.fillStyle = '#1f2530';
    ctx.fillText(label, lx, ly);
  }
  ctx.restore();
  ctx.restore();
}

function drawLegend(ctx: CanvasRenderingContext2D, W: number, forExport?: boolean): void {
  const items: [string, string][] = [
    ['两只都覆盖', KIND_COLORS.both],
    ['仅一只覆盖', KIND_COLORS.one],
    ['谁也没覆盖', KIND_COLORS.none],
  ];
  ctx.save();
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'left';
  const boxW = forExport ? 190 : 170;
  const x = W - boxW - 12;
  const y = 12;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.strokeStyle = '#d0d5dd';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, items.length * 22 + 12, 6);
  ctx.fill();
  ctx.stroke();
  items.forEach(([label, color], i) => {
    const yy = y + 18 + i * 22;
    ctx.fillStyle = color;
    ctx.fillRect(x + 10, yy - 8, 22, 8);
    ctx.fillStyle = '#1f2530';
    ctx.fillText(label, x + 40, yy);
  });
  ctx.restore();
}

// ---- 命中测试 ----

export type HitTarget =
  | { kind: 'mic-body'; micId: string }
  | { kind: 'mic-heading'; micId: string }
  | { kind: 'path'; s: number };

/** 求屏幕点到折线的最近弧长位置。 */
export function nearestArcLength(path: Polyline, screen: Vec2, tr: ViewTransform): { s: number; distPx: number } {
  let best = { s: 0, distPx: Infinity };
  let acc = 0;
  for (let i = 0; i < path.points.length - 1; i++) {
    const a = worldToScreen(path.points[i], tr);
    const b = worldToScreen(path.points[i + 1], tr);
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const l2 = abx * abx + aby * aby || 1e-9;
    const t = Math.min(1, Math.max(0, ((screen.x - a.x) * abx + (screen.y - a.y) * aby) / l2));
    const px = a.x + abx * t;
    const py = a.y + aby * t;
    const d = Math.hypot(px - screen.x, py - screen.y);
    if (d < best.distPx) {
      best = { s: acc + t * Math.sqrt(l2) / tr.scale, distPx: d };
    }
    acc += Math.sqrt(l2) / tr.scale;
  }
  return best;
}

export function hitTest(
  path: Polyline,
  mics: Mic[],
  screen: Vec2,
  tr: ViewTransform,
): HitTarget | null {
  // 话筒优先
  for (const m of mics) {
    const c = worldToScreen(m.pos, tr);
    if (dist(c, screen) <= 11) return { kind: 'mic-body', micId: m.id };
    const tip = worldToScreen(
      {
        x: m.pos.x + Math.cos(m.heading * DEG) * (m.range * 0.28 + 0.5),
        y: m.pos.y + Math.sin(m.heading * DEG) * (m.range * 0.28 + 0.5),
      },
      tr,
    );
    if (dist(tip, screen) <= 9) return { kind: 'mic-heading', micId: m.id };
  }
  const near = nearestArcLength(path, screen, tr);
  if (near.distPx <= 12) return { kind: 'path', s: near.s };
  return null;
}

export function cursorFor(hit: HitTarget | null): string {
  if (!hit) return 'default';
  if (hit.kind === 'mic-body') return 'move';
  if (hit.kind === 'mic-heading') return 'grab';
  return 'pointer';
}

export { sub };
