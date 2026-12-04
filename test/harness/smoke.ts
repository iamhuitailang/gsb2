/* 浏览器内冒烟验证：由 headless Chrome 执行，输出 JSON 结果。 */
import { mountAppShell } from '../shell';
import type { App } from '../../src/app';

mountAppShell();

declare global {
  interface Window {
    shadowApp: App;
  }
}

interface SmokeResult {
  ok: boolean;
  checks: Record<string, unknown>;
  errors: string[];
}

// main.ts 在 import 时实例化 App 并挂到 window.shadowApp
await import('../../src/main');

async function run(): Promise<void> {
  const errors: string[] = [];
  const checks: Record<string, unknown> = {};
  const app = window.shadowApp;

  try {
    // 1. 小样①正好重合：中心像素覆盖栈为 2 层，前→后
    const presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#presetBtns button'));
    presetBtns.find((b) => b.textContent?.includes('正好重合'))!.click();
    await new Promise((r) => setTimeout(r, 50));
    const stackExact = app.queryStackPublic(0, 0);
    checks.exactOverlapStack = stackExact.map((s) => `${s.pieceId}:${s.name}:hidden=${s.hidden}`);

    // 2. 隐藏前片，栈仍有 2 层（被压住的不消失）
    const eye = document.querySelector<HTMLButtonElement>('#pieceList .eye-btn')!;
    eye.click();
    await new Promise((r) => setTimeout(r, 50));
    const stackAfterHide = app.queryStackPublic(0, 0);
    checks.stackAfterHide = stackAfterHide.map((s) => `${s.pieceId}:hidden=${s.hidden}`);
    document.querySelector<HTMLButtonElement>('#showAllBtn')!.click();

    // 3. 小样②半身：有遮挡报告且面积小于后片全面积
    presetBtns.find((b) => b.textContent?.includes('只遮半身'))!.click();
    await new Promise((r) => setTimeout(r, 50));
    checks.halfCoverOverlaps = app.overlaps.map((o) => `${o.frontName}>${o.backName}:${o.coveredArea.toFixed(0)}`);

    // 4. 前后对调：前片换人
    document.querySelector<HTMLButtonElement>('#swapDepthBtn')!.click();
    await new Promise((r) => setTimeout(r, 50));
    checks.afterSwap = app.overlaps.map((o) => `${o.frontName}>${o.backName}`);

    // 5. 小样③：移动光源不改站位（拍 3）
    presetBtns.find((b) => b.textContent?.includes('进出场'))!.click();
    await new Promise((r) => setTimeout(r, 50));
    app.setTimePublic(3);
    const before = JSON.stringify(app.sceneSnapshot().pieces.map((p) => p.keyframes));
    app.moveLightPublic({ x: 150 });
    const after = JSON.stringify(app.sceneSnapshot().pieces.map((p) => p.keyframes));
    checks.lightMoveKeepsStance = before === after;
    checks.offscreenCount = app.offscreen.length;

    // 6. 导出数据结构
    const exported = app.exportDataPublic();
    checks.exportMeta = {
      time: exported.meta.time,
      pieceCount: exported.pieces.length,
      fields: Object.keys(exported.pieces[0]).concat(Object.keys(exported.pieces[0].crop)),
    };

    // 7. Canvas 实际有像素（非空白）
    const screen = document.getElementById('screenCanvas') as HTMLCanvasElement;
    const ctx = screen.getContext('2d')!;
    const img = ctx.getImageData(0, 0, screen.width, screen.height).data;
    let nonBlank = 0;
    for (let i = 3; i < img.length; i += 4) if (img[i] > 0) nonBlank++;
    checks.screenNonBlankPixels = nonBlank;
  } catch (e) {
    errors.push((e as Error).stack ?? String(e));
  }

  const result: SmokeResult = { ok: errors.length === 0, checks, errors };
  document.getElementById('smoke-output')!.textContent = JSON.stringify(result, null, 2);
}

void run();
