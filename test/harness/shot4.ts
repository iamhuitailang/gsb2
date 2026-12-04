/* 可视化验证：进出场小样跳到拍 4（三人重叠），输出遮挡与导出状态。 */
import { mountAppShell } from '../shell';
import type { App } from '../../src/app';

mountAppShell();

declare global {
  interface Window {
    shadowApp: App;
  }
}

await import('../../src/main');

async function run(): Promise<void> {
  const app = window.shadowApp;
  const presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#presetBtns button'));
  presetBtns.find((b) => b.textContent?.includes('进出场'))!.click();
  await new Promise((r) => setTimeout(r, 60));
  app.setTimePublic(4);
  await new Promise((r) => setTimeout(r, 60));

  const exported = app.exportDataPublic();
  const report = {
    time: exported.meta.time,
    overlapPairs: app.overlaps.map((o) => `${o.frontName} > ${o.backName} (${o.coveredArea.toFixed(0)})`),
    pieces: exported.pieces.map((p) => ({
      name: p.name,
      z: p.backstage.z,
      k: p.imageScale.toFixed(3),
      offScreen: p.crop.offScreen,
      croppedArea: p.crop.croppedArea.toFixed(1),
    })),
  };
  document.getElementById('shot4-output')!.textContent = JSON.stringify(report, null, 2);
}

void run();
