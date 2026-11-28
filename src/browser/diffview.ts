import type { DirtyStats, PixelBuffer, Rect } from "../core/types.js";

/** 把引擎像素缓冲绘制到 canvas(尺寸假定已与缓冲对齐)。 */
export function putBuffer(ctx: CanvasRenderingContext2D, buf: PixelBuffer): void {
  const image = new ImageData(
    new Uint8ClampedArray(buf.data),
    buf.width,
    buf.height,
  );
  ctx.putImageData(image, 0, 0);
}

/** 生成差异可视化: 一致像素压暗为灰, 差异像素标红, 差异包围盒描黄边。 */
export function buildDiffVisual(
  full: PixelBuffer,
  partial: PixelBuffer,
  bounds: Rect | null,
): PixelBuffer {
  const out: PixelBuffer = {
    width: full.width,
    height: full.height,
    data: new Uint8ClampedArray(full.data.length),
  };
  const n = full.width * full.height;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const same =
      full.data[i] === partial.data[i] &&
      full.data[i + 1] === partial.data[i + 1] &&
      full.data[i + 2] === partial.data[i + 2] &&
      full.data[i + 3] === partial.data[i + 3];
    if (same) {
      const gray =
        (full.data[i] * 299 + full.data[i + 1] * 587 + full.data[i + 2] * 114) /
        1000;
      const v = 120 + gray * 0.25;
      out.data[i] = v;
      out.data[i + 1] = v;
      out.data[i + 2] = v;
      out.data[i + 3] = 255;
    } else {
      out.data[i] = 255;
      out.data[i + 1] = 32;
      out.data[i + 2] = 32;
      out.data[i + 3] = 255;
    }
  }
  if (bounds) {
    strokeRectInto(out, bounds, { r: 255, g: 230, b: 0 });
  }
  return out;
}

/** 直接在像素缓冲上画一圈 1 像素矩形描边。 */
function strokeRectInto(buf: PixelBuffer, r: Rect, color: { r: number; g: number; b: number }): void {
  const set = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return;
    const i = (y * buf.width + x) * 4;
    buf.data[i] = color.r;
    buf.data[i + 1] = color.g;
    buf.data[i + 2] = color.b;
    buf.data[i + 3] = 255;
  };
  for (let x = r.x; x < r.x + r.w; x++) {
    set(x, r.y);
    set(x, r.y + r.h - 1);
  }
  for (let y = r.y; y < r.y + r.h; y++) {
    set(r.x, y);
    set(r.x + r.w - 1, y);
  }
}

/** 在局部重画画布上叠加脏矩形描边, 不同矩形用不同颜色区分。 */
export function drawDirtyOutlines(ctx: CanvasRenderingContext2D, dirty: DirtyStats): void {
  const palette = [
    "#ff3b30",
    "#007aff",
    "#34c759",
    "#af52de",
    "#ff9500",
    "#5ac8fa",
  ];
  ctx.save();
  dirty.rects.forEach((stat, idx) => {
    const r = stat.clipped ?? stat.rect;
    ctx.strokeStyle = palette[idx % palette.length];
    ctx.lineWidth = 1;
    ctx.setLineDash(stat.clipped ? [] : [4, 3]);
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  });
  ctx.restore();
}
