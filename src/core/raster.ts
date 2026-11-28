import { cardRect, insideRoundedRect } from "./geometry.js";
import type { Card, PixelBuffer, RGBAColor, Rect } from "./types.js";

export function createBuffer(width: number, height: number): PixelBuffer {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  };
}

export function cloneBuffer(buf: PixelBuffer): PixelBuffer {
  return {
    width: buf.width,
    height: buf.height,
    data: new Uint8ClampedArray(buf.data),
  };
}

/**
 * Source-over 混合, 全程整数运算保证浏览器与 Node 结果逐字节一致。
 * 画布底色不透明, 因此混合结果 alpha 恒为 255。
 */
function blendPixel(
  data: Uint8ClampedArray,
  idx: number,
  fill: RGBAColor,
  alpha255: number,
): void {
  const inv = 255 - alpha255;
  data[idx] = (fill.r * alpha255 + data[idx] * inv + 127) >> 8;
  data[idx + 1] = (fill.g * alpha255 + data[idx + 1] * inv + 127) >> 8;
  data[idx + 2] = (fill.b * alpha255 + data[idx + 2] * inv + 127) >> 8;
  data[idx + 3] = 255;
}

function fillBackground(
  buf: PixelBuffer,
  region: Rect,
  background: RGBAColor,
): void {
  const { data, width } = buf;
  for (let y = region.y; y < region.y + region.h; y++) {
    let idx = (y * width + region.x) * 4;
    for (let x = 0; x < region.w; x++) {
      data[idx] = background.r;
      data[idx + 1] = background.g;
      data[idx + 2] = background.b;
      data[idx + 3] = 255;
      idx += 4;
    }
  }
}

function paintCard(buf: PixelBuffer, card: Card, region: Rect): void {
  const rect = cardRect(card);
  const alpha255 = Math.max(0, Math.min(255, Math.round(card.alpha * 255)));
  if (alpha255 === 0) return;
  const { data, width } = buf;
  const x0 = Math.max(region.x, rect.x);
  const x1 = Math.min(region.x + region.w, rect.x + rect.w);
  const y0 = Math.max(region.y, rect.y);
  const y1 = Math.min(region.y + region.h, rect.y + rect.h);
  for (let y = y0; y < y1; y++) {
    let idx = (y * width + x0) * 4;
    for (let x = x0; x < x1; x++) {
      if (insideRoundedRect(rect, card.radius, x, y)) {
        blendPixel(data, idx, card.fill, alpha255);
      }
      idx += 4;
    }
  }
}

/** 全画布重画: 从底色开始按 z 序叠完全部卡片。 */
export function renderFull(
  width: number,
  height: number,
  cards: Card[],
  background: RGBAColor,
): PixelBuffer {
  const buf = createBuffer(width, height);
  const region: Rect = { x: 0, y: 0, w: width, h: height };
  fillBackground(buf, region, background);
  for (const card of cards) paintCard(buf, card, region);
  return buf;
}

/**
 * 在给定区域内从零重画: 先铺底色再按 z 序叠所有与区域相交的卡片。
 * 这是局部更新正确性的关键 —— 区域内该叠在上面的半透明物件必须全部参与,
 * 而不能只画「本帧发生变化」的那张卡片。
 */
export function renderRegion(
  buf: PixelBuffer,
  region: Rect,
  cards: Card[],
  background: RGBAColor,
): void {
  fillBackground(buf, region, background);
  for (const card of cards) {
    const rect = cardRect(card);
    const x0 = Math.max(region.x, rect.x);
    const x1 = Math.min(region.x + region.w, rect.x + rect.w);
    const y0 = Math.max(region.y, rect.y);
    const y1 = Math.min(region.y + region.h, rect.y + rect.h);
    if (x1 > x0 && y1 > y0) paintCard(buf, card, region);
  }
}

/**
 * 故障注入: 重画时跳过未在 changedIds 中的卡片,
 * 模拟「只重画变动卡片、漏掉底下半透明物件」的错误实现。
 */
export function renderRegionChangedOnly(
  buf: PixelBuffer,
  region: Rect,
  cards: Card[],
  background: RGBAColor,
  changedIds: ReadonlySet<string>,
): void {
  fillBackground(buf, region, background);
  for (const card of cards) {
    if (!changedIds.has(card.id)) continue;
    const rect = cardRect(card);
    const x0 = Math.max(region.x, rect.x);
    const x1 = Math.min(region.x + region.w, rect.x + rect.w);
    const y0 = Math.max(region.y, rect.y);
    const y1 = Math.min(region.y + region.h, rect.y + rect.h);
    if (x1 > x0 && y1 > y0) paintCard(buf, card, region);
  }
}
