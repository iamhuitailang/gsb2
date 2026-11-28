// Headless 报告: 用同一份事件跑正确实现与两种故障实现,
// 输出每帧重画像素、逐像素比对结果与第一帧分歧, 并写 JSON 汇总。
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { mainScenario } from "../core/scenarios.js";
import { firstDivergingFrame, replayAndVerify, runScenario } from "../core/runner.js";
import type { FaultMode, FrameResult } from "../core/types.js";

function summarize(results: FrameResult[], fault: FaultMode) {
  const firstBad = firstDivergingFrame(results);
  return {
    fault,
    frames: results.map((r) => ({
      frame: r.frameIndex,
      title: r.title,
      fullRepaintPixels: r.fullRepaintPixels,
      partialRepaintPixels: r.dirty.repaintPixels,
      sumRectArea: r.dirty.sumRectArea,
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
    firstDivergingFrame: firstBad
      ? {
          frame: firstBad.frameIndex,
          title: firstBad.title,
          diffPixels: firstBad.diff.diffPixels,
          diffBounds: firstBad.diff.diffBounds,
          firstDiffCoord: firstBad.diff.firstDiffCoord,
        }
      : null,
  };
}

const outputPath = new URL("../../dist/report.json", import.meta.url);
const report = {
  scenario: {
    id: mainScenario.id,
    name: mainScenario.name,
    width: mainScenario.width,
    height: mainScenario.height,
  },
  runs: {
    correct: summarize(runScenario(mainScenario, { fault: "none" }), "none"),
    ghostOldRect: summarize(
      runScenario(mainScenario, { fault: "ghost-old-rect" }),
      "ghost-old-rect",
    ),
    skipBelow: summarize(
      runScenario(mainScenario, { fault: "skip-below" }),
      "skip-below",
    ),
  },
  replayDeterministic: replayAndVerify(mainScenario).every((r) => r.identical),
};

mkdirSync(dirname(outputPath.pathname), { recursive: true });
writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf8");

console.log(`场景: ${report.scenario.name} (${mainScenario.width}x${mainScenario.height})`);
for (const f of report.runs.correct.frames) {
  console.log(
    `帧${f.frame} ${f.title.padEnd(14)} ` +
      `全量=${String(f.fullRepaintPixels).padStart(6)} ` +
      `局部=${String(f.partialRepaintPixels).padStart(6)} ` +
      `重叠=${String(f.overlapArea).padStart(5)} ` +
      `图外=${String(f.offscreenArea).padStart(5)} ` +
      `差异=${f.diffPixels}`,
  );
}
console.log(`回放确定性: ${report.replayDeterministic ? "通过" : "失败"}`);
console.log(
  `ghost-old-rect 首个分歧帧: ${report.runs.ghostOldRect.firstDivergingFrame?.frame ?? "无"}`,
);
console.log(
  `skip-below 首个分歧帧: ${report.runs.skipBelow.firstDivergingFrame?.frame ?? "无"}`,
);
console.log(`JSON 汇总已写入: ${outputPath.pathname}`);
