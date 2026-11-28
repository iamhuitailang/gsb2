import type { DiffResult, PixelBuffer, Rect } from "./types.js";

/** FNV-1a 32bit 哈希, 对像素字节流做指纹, 用于回放一致性校验。 */
export function hashPixels(buf: PixelBuffer): string {
  let hash = 0x811c9dc5;
  const data = buf.data;
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    // 无符号 32 位乘法, Math.imul 保证跨环境结果一致。
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a-${hash.toString(16).padStart(8, "0")}`;
}

/** 逐像素(逐字节)比对全量与局部两块缓冲。 */
export function diffBuffers(full: PixelBuffer, partial: PixelBuffer): DiffResult {
  if (full.width !== partial.width || full.height !== partial.height) {
    throw new Error("比对的两块缓冲尺寸不一致");
  }
  const a = full.data;
  const b = partial.data;
  let diffPixels = 0;
  let firstDiffIndex = -1;
  let minX = full.width;
  let minY = full.height;
  let maxX = -1;
  let maxY = -1;

  const pixelCount = full.width * full.height;
  for (let p = 0; p < pixelCount; p++) {
    const i = p * 4;
    if (
      a[i] !== b[i] ||
      a[i + 1] !== b[i + 1] ||
      a[i + 2] !== b[i + 2] ||
      a[i + 3] !== b[i + 3]
    ) {
      diffPixels++;
      if (firstDiffIndex < 0) firstDiffIndex = p;
      const x = p % full.width;
      const y = (p / full.width) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  const diffBounds: Rect | null =
    diffPixels === 0
      ? null
      : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };

  return {
    equal: diffPixels === 0,
    diffPixels,
    firstDiffIndex,
    firstDiffCoord:
      firstDiffIndex < 0
        ? null
        : {
            x: firstDiffIndex % full.width,
            y: (firstDiffIndex / full.width) | 0,
          },
    diffBounds,
    hashFull: hashPixels(full),
    hashPartial: hashPixels(partial),
  };
}
