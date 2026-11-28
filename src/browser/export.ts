import { putBuffer } from "./diffview.js";
import type { FaultMode, FrameResult, Scenario } from "../core/types.js";

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bufferToPngBlob(buf: FrameResult["full"]): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = buf.width;
  canvas.height = buf.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  putBuffer(ctx, buf);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
}

/** 导出当前帧全量/局部两块画面为 PNG。 */
export async function exportFramePngs(result: FrameResult): Promise<void> {
  const tag = `frame${result.frameIndex}`;
  const fullBlob = await bufferToPngBlob(result.full);
  const partialBlob = await bufferToPngBlob(result.partial);
  if (fullBlob) download(fullBlob, `full-${tag}.png`);
  if (partialBlob) {
    // 错开一个事件循环, 避免浏览器合并下载。
    await new Promise((r) => setTimeout(r, 50));
    download(partialBlob, `partial-${tag}.png`);
  }
}

interface ExportSummary {
  generatedAt: string;
  scenario: { id: string; name: string; width: number; height: number };
  fault: FaultMode;
  deterministic: boolean;
  frames: Array<{
    frame: number;
    title: string;
    fullRepaintPixels: number;
    partialRepaintPixels: number;
    sumRectArea: number;
    unionArea: number;
    overlapArea: number;
    offscreenArea: number;
    dirtyRectCount: number;
    diffPixels: number;
    equal: boolean;
    firstDiffCoord: { x: number; y: number } | null;
    diffBounds: FrameResult["diff"]["diffBounds"];
    hashFull: string;
    hashPartial: string;
  }>;
  firstDivergingFrame: number | null;
}

/** 导出整段运行的差异汇总 JSON(含像素哈希, 供离线核对)。 */
export function exportSummaryJson(
  scenario: Scenario,
  results: FrameResult[],
  fault: FaultMode,
  deterministic: boolean,
): void {
  const firstBad = results.find((r) => !r.diff.equal) ?? null;
  const summary: ExportSummary = {
    generatedAt: new Date().toISOString(),
    scenario: {
      id: scenario.id,
      name: scenario.name,
      width: scenario.width,
      height: scenario.height,
    },
    fault,
    deterministic,
    frames: results.map((r) => ({
      frame: r.frameIndex,
      title: r.title,
      fullRepaintPixels: r.fullRepaintPixels,
      partialRepaintPixels: r.dirty.repaintPixels,
      sumRectArea: r.dirty.sumRectArea,
      unionArea: r.dirty.unionArea,
      overlapArea: r.dirty.overlapArea,
      offscreenArea: r.dirty.totalOffscreenArea,
      dirtyRectCount: r.dirty.rects.length,
      diffPixels: r.diff.diffPixels,
      equal: r.diff.equal,
      firstDiffCoord: r.diff.firstDiffCoord,
      diffBounds: r.diff.diffBounds,
      hashFull: r.diff.hashFull,
      hashPartial: r.diff.hashPartial,
    })),
    firstDivergingFrame: firstBad ? firstBad.frameIndex : null,
  };
  const blob = new Blob([JSON.stringify(summary, null, 2)], {
    type: "application/json",
  });
  download(blob, `dirty-rect-summary-${fault}.json`);
}
