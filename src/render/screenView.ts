import type { Frame, FramePiece, Scene } from '../types';
import { paintOrder } from '../projection';
import { centroid, makeTransform, polygonPath, prepareCtx, pxToWorld, worldToPx, type Transform } from './common';

/** 幕布视图固定按幕布尺寸的 1.4 倍取景，保证跨出边缘的投影也画得下。 */
export function screenViewTransform(canvas: HTMLCanvasElement, scene: Scene): Transform {
  return makeTransform(canvas, scene.screen.width * 1.4, scene.screen.height * 1.4, 14);
}

export function screenViewToUV(canvas: HTMLCanvasElement, scene: Scene, px: number, py: number) {
  return pxToWorld(screenViewTransform(canvas, scene), px, py);
}

export function drawScreenView(
  canvas: HTMLCanvasElement,
  scene: Scene,
  frame: Frame,
  selectedId: string | null,
  queryPoint: { x: number; y: number } | null,
): void {
  const ctx = prepareCtx(canvas);
  const t = screenViewTransform(canvas, scene);
  ctx.clearRect(0, 0, t.cssWidth, t.cssHeight);

  const sw = scene.screen.width;
  const sh = scene.screen.height;
  const tl = worldToPx(t, -sw / 2, sh / 2);
  const br = worldToPx(t, sw / 2, -sh / 2);

  // 幕外区域提示
  ctx.fillStyle = '#111a2b';
  ctx.fillRect(0, 0, t.cssWidth, t.cssHeight);
  // 幕布面
  ctx.fillStyle = '#f3e9d2';
  ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

  // 先画跨出幕外的部分（半透明虚线轮廓），再按 z 从前往后正常画裁切后的像
  const order = paintOrder(frame);

  for (const fp of order) {
    const pxPts = fp.projected.map((p) => worldToPx(t, p.x, p.y));
    if (fp.offScreen) {
      ctx.save();
      polygonPath(ctx, pxPts);
      ctx.fillStyle = hexWithAlpha(fp.color, 0.12);
      ctx.fill();
      ctx.strokeStyle = '#e63946';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  // 幕上可见像：从前到后，后画的在更上层？
  // 皮影里靠近光源（z 小）的挡住后面的，所以先画最底层（z 大），最后画最前层。
  for (let i = order.length - 1; i >= 0; i--) {
    const fp = order[i];
    if (fp.clipped.length < 3) continue;
    const pxPts = fp.clipped.map((p) => worldToPx(t, p.x, p.y));
    ctx.save();
    polygonPath(ctx, pxPts);
    ctx.fillStyle = hexWithAlpha(fp.color, 0.92);
    ctx.fill();
    ctx.strokeStyle = fp.id === selectedId ? '#ffffff' : 'rgba(15,23,38,0.55)';
    ctx.lineWidth = fp.id === selectedId ? 2.5 : 1;
    ctx.stroke();
    ctx.restore();
  }

  // 覆盖序号（1 = 最前），写在各片可见区域中心
  order.forEach((fp, idx) => {
    const region = fp.clipped.length >= 3 ? fp.clipped : fp.projected;
    const c = centroid(region);
    const cpx = worldToPx(t, c.x, c.y);
    ctx.fillStyle = '#0f1726';
    ctx.beginPath();
    ctx.arc(cpx.x, cpx.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), cpx.x, cpx.y + 0.5);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  });

  // 跨出边缘的菱形标记：可点，点中即选中所属剪影片
  for (const fp of order) {
    if (!fp.offScreen) continue;
    for (const op of fp.outsidePoints) {
      const ppx = worldToPx(t, op.x, op.y);
      drawDiamond(ctx, ppx.x, ppx.y, 7, '#e63946');
    }
    const c = centroid(fp.projected);
    const cpx = worldToPx(t, c.x, c.y);
    ctx.fillStyle = '#e63946';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(`⚠ ${fp.name} 跨出边缘`, cpx.x + 10, cpx.y - 10);
  }

  // 幕布边框（最后画，压在投影上，明确裁切线）
  ctx.strokeStyle = '#c9a227';
  ctx.lineWidth = 3;
  ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
  ctx.fillStyle = '#8a754a';
  ctx.font = '11px sans-serif';
  ctx.fillText('幕布边缘（超出即被裁掉）', tl.x, tl.y - 6);

  // 点查位置标记
  if (queryPoint) {
    const qpx = worldToPx(t, queryPoint.x, queryPoint.y);
    ctx.strokeStyle = '#00b4d8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(qpx.x, qpx.y, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(qpx.x - 12, qpx.y);
    ctx.lineTo(qpx.x + 12, qpx.y);
    ctx.moveTo(qpx.x, qpx.y - 12);
    ctx.lineTo(qpx.x, qpx.y + 12);
    ctx.stroke();
  }
}

function drawDiamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function hexWithAlpha(hex: string, alpha: number): string {
  const m = hex.replace('#', '');
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 命中测试：点中某片幕上投影（含幕外部分）即返回该片，最上层优先。 */
export function hitTestScreen(frame: Frame, canvas: HTMLCanvasElement, scene: Scene, px: number, py: number): FramePiece | null {
  const uv = screenViewToUV(canvas, scene, px, py);
  const order = paintOrder(frame); // 前→后
  for (const fp of order) {
    let inside = false;
    const poly = fp.projected;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.y > uv.y !== b.y > uv.y && uv.x < ((b.x - a.x) * (uv.y - a.y)) / (b.y - a.y) + a.x) {
        inside = !inside;
      }
    }
    if (inside) return fp;
  }
  return null;
}
