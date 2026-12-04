/* 按 URL 参数 ?preset=exact|half 切换小样，供截图核对。 */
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
  const key = new URLSearchParams(location.search).get('preset') ?? 'exact';
  const app = window.shadowApp;
  const presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#presetBtns button'));
  const labelMap: Record<string, string> = { exact: '正好重合', half: '只遮半身' };
  presetBtns.find((b) => b.textContent?.includes(labelMap[key]))!.click();
  await new Promise((r) => setTimeout(r, 80));
  app.renderAll();
}

void run();
