import { mainScenario } from "../core/scenarios.js";
import { firstDivergingFrame, replayAndVerify, runScenario } from "../core/runner.js";
import type { FaultMode, FrameResult } from "../core/types.js";
import { buildDiffVisual, drawDirtyOutlines, putBuffer } from "./diffview.js";
import { exportFramePngs, exportSummaryJson } from "./export.js";

const scenario = mainScenario;

const els = {
  full: document.getElementById("canvas-full") as HTMLCanvasElement,
  partial: document.getElementById("canvas-partial") as HTMLCanvasElement,
  diff: document.getElementById("canvas-diff") as HTMLCanvasElement,
  prev: document.getElementById("btn-prev") as HTMLButtonElement,
  next: document.getElementById("btn-next") as HTMLButtonElement,
  replay: document.getElementById("btn-replay") as HTMLButtonElement,
  exportPng: document.getElementById("btn-export-png") as HTMLButtonElement,
  exportJson: document.getElementById("btn-export-json") as HTMLButtonElement,
  fault: document.getElementById("fault-mode") as HTMLSelectElement,
  showOutlines: document.getElementById("show-outlines") as HTMLInputElement,
  frameTitle: document.getElementById("frame-title") as HTMLElement,
  frameNote: document.getElementById("frame-note") as HTMLElement,
  framePos: document.getElementById("frame-pos") as HTMLElement,
  verdict: document.getElementById("verdict") as HTMLElement,
  stats: document.getElementById("stats-grid") as HTMLElement,
  rectList: document.getElementById("rect-list") as HTMLElement,
  timeline: document.getElementById("timeline") as HTMLElement,
  replayStatus: document.getElementById("replay-status") as HTMLElement,
};

for (const c of [els.full, els.partial, els.diff]) {
  c.width = scenario.width;
  c.height = scenario.height;
}

let results: FrameResult[] = [];
let current = 0;
let fault: FaultMode = "none";

function rerun(): void {
  results = runScenario(scenario, { fault });
  const replay = replayAndVerify(scenario, { fault });
  const deterministic = replay.every((r) => r.identical);
  els.replayStatus.textContent = deterministic
    ? "回放校验: 同一份事件重跑, 逐帧像素哈希完全一致 ✓"
    : "回放校验: 两次运行结果不一致 ✗";
  els.replayStatus.dataset.ok = String(deterministic);
  renderTimeline();
  if (current >= results.length) current = results.length - 1;
  renderFrame();
}

function renderTimeline(): void {
  els.timeline.innerHTML = "";
  results.forEach((r) => {
    const btn = document.createElement("button");
    btn.className = "timeline-item";
    btn.classList.toggle("active", r.frameIndex === current);
    btn.classList.toggle("bad", !r.diff.equal);
    btn.innerHTML =
      `<span class="t-index">${r.frameIndex}</span>` +
      `<span class="t-title">${r.title}</span>` +
      `<span class="t-badge">${r.diff.equal ? "一致" : `分歧 ${r.diff.diffPixels}px`}</span>`;
    btn.addEventListener("click", () => {
      current = r.frameIndex;
      renderFrame();
      renderTimeline();
    });
    els.timeline.appendChild(btn);
  });
}

function renderFrame(): void {
  const r = results[current];
  const fullCtx = els.full.getContext("2d")!;
  const partialCtx = els.partial.getContext("2d")!;
  const diffCtx = els.diff.getContext("2d")!;

  putBuffer(fullCtx, r.full);
  putBuffer(partialCtx, r.partial);
  if (els.showOutlines.checked) drawDirtyOutlines(partialCtx, r.dirty);
  const visual = buildDiffVisual(r.full, r.partial, r.diff.diffBounds);
  putBuffer(diffCtx, visual);

  els.framePos.textContent = `${r.frameIndex} / ${results.length - 1}`;
  els.frameTitle.textContent = r.title;
  els.frameNote.textContent = r.note;
  els.prev.disabled = current === 0;
  els.next.disabled = current === results.length - 1;

  const ratio = (r.dirty.repaintPixels / r.fullRepaintPixels) * 100;
  els.verdict.classList.toggle("ok", r.diff.equal);
  els.verdict.classList.toggle("bad", !r.diff.equal);
  if (r.diff.equal) {
    els.verdict.textContent = `本帧逐像素一致 ✓ 局部只重画 ${ratio.toFixed(1)}% 的像素`;
  } else {
    const c = r.diff.firstDiffCoord!;
    const b = r.diff.diffBounds!;
    els.verdict.textContent =
      `发现分歧 ✗ 首个差异像素 (${c.x}, ${c.y}), ` +
      `共 ${r.diff.diffPixels} 像素, 差异范围 [${b.x},${b.y} ${b.w}x${b.h}]`;
  }

  const d = r.dirty;
  els.stats.innerHTML = statRows([
    ["全量模式重画像素", r.fullRepaintPixels.toLocaleString()],
    ["局部模式重画像素(并集)", d.repaintPixels.toLocaleString()],
    ["各脏矩形面积直接相加", d.sumRectArea.toLocaleString()],
    ["两处重叠像素(只算一次的部分)", d.overlapArea.toLocaleString()],
    ["图外裁剪像素", d.totalOffscreenArea.toLocaleString()],
    ["脏矩形数量", String(d.rects.length)],
    ["全量哈希 / 局部哈希", `${r.diff.hashFull} / ${r.diff.hashPartial}`],
  ]);

  els.rectList.innerHTML = "";
  if (d.rects.length === 0) {
    els.rectList.innerHTML = '<p class="muted">本帧无脏矩形, 局部模式不触碰任何像素。</p>';
  } else {
    d.rects.forEach((s, i) => {
      const div = document.createElement("div");
      div.className = "rect-row";
      const clipText = s.clipped
        ? `裁剪后 (${s.clipped.x},${s.clipped.y}) ${s.clipped.w}×${s.clipped.h}`
        : "完全在图外";
      div.innerHTML =
        `<span class="rect-no">#${i + 1}</span>` +
        `<span class="rect-detail">原始 (${s.rect.x},${s.rect.y}) ${s.rect.w}×${s.rect.h}<br>${clipText}</span>` +
        `<span class="rect-area">图外 ${s.offscreenArea}px</span>`;
      els.rectList.appendChild(div);
    });
  }
}

function statRows(rows: Array<[string, string]>): string {
  return rows
    .map(
      ([k, v]) =>
        `<div class="stat"><dt>${k}</dt><dd>${v}</dd></div>`,
    )
    .join("");
}

els.prev.addEventListener("click", () => {
  if (current > 0) {
    current--;
    renderFrame();
    renderTimeline();
  }
});
els.next.addEventListener("click", () => {
  if (current < results.length - 1) {
    current++;
    renderFrame();
    renderTimeline();
  }
});
els.fault.addEventListener("change", () => {
  fault = els.fault.value as FaultMode;
  current = 0;
  rerun();
});
els.showOutlines.addEventListener("change", renderFrame);
els.replay.addEventListener("click", () => {
  current = 0;
  rerun();
  const firstBad = firstDivergingFrame(results);
  if (firstBad) {
    current = firstBad.frameIndex;
    renderFrame();
    renderTimeline();
  }
});
els.exportPng.addEventListener("click", () => {
  void exportFramePngs(results[current]);
});
els.exportJson.addEventListener("click", () => {
  const deterministic = replayAndVerify(scenario, { fault }).every((r) => r.identical);
  exportSummaryJson(scenario, results, fault, deterministic);
});

rerun();
