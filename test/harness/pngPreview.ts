/* 渲染导出画布并挂到页面，供截图核对 PNG 帧图内容。 */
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
  app.setTimePublic(4);
  await new Promise((r) => setTimeout(r, 120));
  const canvas = app.buildExportCanvas();
  canvas.style.width = '820px';
  document.getElementById('png-preview')!.appendChild(canvas);
}

void run();
