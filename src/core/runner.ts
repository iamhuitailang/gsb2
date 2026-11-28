import { buildDirtyStats, cardRect, emptyDirtyStats, rectsEqual } from "./geometry.js";
import {
  cloneBuffer,
  createBuffer,
  renderFull,
  renderRegion,
  renderRegionChangedOnly,
} from "./raster.js";
import { computeDirtyRects, expandFrames } from "./scene.js";
import type {
  DirtyStats,
  FaultMode,
  FrameResult,
  RunOptions,
  Scenario,
} from "./types.js";
import { diffBuffers } from "./verify.js";

function runOnePass(scenario: Scenario, fault: FaultMode) {
  const { width, height, background } = scenario;
  const frames = expandFrames(scenario);
  const results: FrameResult[] = [];

  // 局部模式持续维护的画布缓冲; 全量模式每帧独立重画。
  let partialBuf = createBuffer(width, height);

  frames.forEach((frame, i) => {
    const fullBuf = renderFull(width, height, frame.cards, background);

    let dirty: DirtyStats;
    if (i === 0) {
      // 首帧两块缓冲都从零画整幅, 结果必然一致。
      partialBuf = renderFull(width, height, frame.cards, background);
      dirty = {
        ...emptyDirtyStats(),
        repaintPixels: width * height,
        unionArea: width * height,
        sumRectArea: width * height,
      };
    } else {
      const prev = frames[i - 1];
      let rawRects = computeDirtyRects(prev.cards, frame.cards);

      if (fault === "ghost-old-rect") {
        const prevById = new Map(prev.cards.map((c) => [c.id, c]));
        const oldPositions: typeof rawRects = [];
        for (const card of frame.cards) {
          const before = prevById.get(card.id);
          if (before && !rectsEqual(cardRect(before), cardRect(card))) {
            oldPositions.push(cardRect(before));
          }
        }
        rawRects = rawRects.filter(
          (r) => !oldPositions.some((o) => rectsEqual(o, r)),
        );
      }

      dirty = buildDirtyStats(rawRects, width, height);
      const changedIds = new Set(frame.events.map((e) => e.id));

      for (const stat of dirty.rects) {
        if (!stat.clipped) continue;
        if (fault === "skip-below") {
          renderRegionChangedOnly(
            partialBuf,
            stat.clipped,
            frame.cards,
            background,
            changedIds,
          );
        } else {
          renderRegion(partialBuf, stat.clipped, frame.cards, background);
        }
      }
    }

    const diff = diffBuffers(fullBuf, partialBuf);
    results.push({
      frameIndex: i,
      title: frame.title,
      note: frame.note,
      full: fullBuf,
      partial: cloneBuffer(partialBuf),
      diff,
      dirty,
      fullRepaintPixels: width * height,
    });
  });

  return results;
}

/** 用同一份场景事件分别跑全量与局部模式, 返回逐帧对照结果。 */
export function runScenario(scenario: Scenario, options: RunOptions = {}): FrameResult[] {
  return runOnePass(scenario, options.fault ?? "none");
}

/** 用同一份事件再跑一遍, 逐帧比较像素哈希, 验证结果可复现。 */
export function replayAndVerify(scenario: Scenario, options: RunOptions = {}) {
  const first = runScenario(scenario, options);
  const second = runScenario(scenario, options);
  return first.map((r, i) => ({
    frameIndex: i,
    identical:
      r.diff.hashFull === second[i].diff.hashFull &&
      r.diff.hashPartial === second[i].diff.hashPartial,
    hashFull: r.diff.hashFull,
    hashPartial: r.diff.hashPartial,
  }));
}

/** 找到第一个与全量结果不一致的帧(没有则返回 null)。 */
export function firstDivergingFrame(results: FrameResult[]) {
  return results.find((r) => !r.diff.equal) ?? null;
}
