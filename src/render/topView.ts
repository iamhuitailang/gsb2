import type { Frame, Scene } from '../types';
import { polygonBounds } from '../geometry';
import { makeTransform, prepareCtx, pxToWorld, worldToPx, type Transform } from './common';

const WORLD_W = 820; // x: -410..410
const WORLD_MIN_Z = -20;
const WORLD_MAX_Z = 320;

export function topViewTransform(canvas: HTMLCanvasElement): Transform {
  return makeTransform(canvas, WORLD_W, WORLD_MAX_Z - WORLD_MIN_Z, 22, -WORLD_W / 2, WORLD_MIN_Z);
}

export function topViewToWorld(canvas: HTMLCanvasElement, px: number, py: number) {
  return pxToWorld(topViewTransform(canvas), px, py);
}

/** 后台俯视图：横轴 x（布帘左右），纵轴 z（光源→幕的深度）。 */
export function drawTopView(
  canvas: HTMLCanvasElement,
  scene: Scene,
  frame: Frame,
  selectedId: string | null,
): void {
  const ctx = prepareCtx(canvas);
  const t = topViewTransform(canvas);
  ctx.clearRect(0, 0, t.cssWidth, t.cssHeight);

  // 背景网格
  ctx.strokeStyle = '#263145';
  ctx.lineWidth = 1;
  for (let gx = -400; gx <= 400; gx += 100) {
    const a = worldToPx(t, gx, WORLD_MIN_Z);
    const b = worldToPx(t, gx, WORLD_MAX_Z);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let gz = 0; gz <= 300; gz += 50) {
    const a = worldToPx(t, -410, gz);
    const b = worldToPx(t, 410, gz);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // 幕线（z = D）
  const sl1 = worldToPx(t, -410, scene.screen.distance);
  const sl2 = worldToPx(t, 410, scene.screen.distance);
  ctx.strokeStyle = '#e9c46a';
  ctx.lineWidth = 3;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(sl1.x, sl1.y);
  ctx.lineTo(sl2.x, sl2.y);
  ctx.stroke();
  const slLabel = worldToPx(t, 330, scene.screen.distance + 14);
  ctx.fillStyle = '#e9c46a';
  ctx.font = '12px sans-serif';
  ctx.fillText('幕线 z=' + scene.screen.distance, slLabel.x, slLabel.y);

  const lightPx = worldToPx(t, scene.light.x, scene.light.z);

  // 光源穿过片端延伸到幕线的投影视线（虚线），幕上落点画小刻度
  ctx.strokeStyle = 'rgba(233,196,106,0.35)';
  ctx.fillStyle = 'rgba(233,196,106,0.6)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const fp of frame.pieces) {
    if (fp.hidden) continue;
    const shape = scene.pieces.find((p) => p.id === fp.id)!.shape;
    const b = polygonBounds(shape);
    const halfW = ((b.maxX - b.minX) / 2) * fp.shapeScale;
    for (const ex of [fp.x - halfW, fp.x + halfW]) {
      // 视线与幕线交点（中心投影，与 projectPoint 同公式）
      const k = (scene.screen.distance - scene.light.z) / (fp.z - scene.light.z);
      const u = scene.light.x + (ex - scene.light.x) * k;
      const end = worldToPx(t, u, scene.screen.distance);
      ctx.beginPath();
      ctx.moveTo(lightPx.x, lightPx.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.fillRect(end.x - 1.5, end.y - 3, 3, 6);
    }
  }
  ctx.setLineDash([]);

  // 片的俯视足迹：z 深度上的一条横段（片平面平行幕布，俯视只见宽度）
  for (const fp of frame.pieces) {
    const shape = scene.pieces.find((p) => p.id === fp.id)!.shape;
    const b = polygonBounds(shape);
    const halfW = ((b.maxX - b.minX) / 2) * fp.shapeScale;
    const left = worldToPx(t, fp.x - halfW, fp.z);
    const right = worldToPx(t, fp.x + halfW, fp.z);
    const c = worldToPx(t, fp.x, fp.z);

    ctx.lineWidth = fp.id === selectedId ? 5 : 3;
    ctx.strokeStyle = fp.hidden ? '#5b6b85' : fp.color;
    ctx.setLineDash(fp.hidden ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // 中心抓手
    ctx.fillStyle = fp.hidden ? '#5b6b85' : fp.color;
    ctx.beginPath();
    ctx.arc(c.x, c.y, fp.id === selectedId ? 7 : 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#0f1726';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = fp.hidden ? '#7c8aa3' : '#dbe4f3';
    ctx.font = '11px sans-serif';
    ctx.fillText(fp.name, c.x + 9, c.y - 7);
    ctx.fillStyle = '#8fa3c2';
    ctx.fillText(`z=${fp.z.toFixed(0)} k=${fp.scale.toFixed(2)}`, c.x + 9, c.y + 7);
  }

  // 光源
  ctx.fillStyle = '#f4a261';
  ctx.strokeStyle = '#ffd9b0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(lightPx.x, lightPx.y, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffd9b0';
  ctx.font = '12px sans-serif';
  ctx.fillText('● 光源', lightPx.x + 12, lightPx.y + 4);
}

/** 命中测试：返回点击位置最近的片 id（10px 容差）或 'light'。 */
export function hitTestTop(
  canvas: HTMLCanvasElement,
  scene: Scene,
  frame: Frame,
  px: number,
  py: number,
): string | 'light' | null {
  const t = topViewTransform(canvas);
  const lightPx = worldToPx(t, scene.light.x, scene.light.z);
  if (Math.hypot(px - lightPx.x, py - lightPx.y) < 14) return 'light';

  let best: { id: string; d: number } | null = null;
  for (const fp of frame.pieces) {
    const c = worldToPx(t, fp.x, fp.z);
    const d = Math.hypot(px - c.x, py - c.y);
    if (d < 16 && (!best || d < best.d)) best = { id: fp.id, d };
  }
  return best?.id ?? null;
}
