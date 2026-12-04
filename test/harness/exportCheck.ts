/* 拦截下载，验证导出帧的 PNG + JSON 内容。 */
import { mountAppShell } from '../shell';
import type { App } from '../../src/app';

mountAppShell();

declare global {
  interface Window {
    shadowApp: App;
  }
}

interface Download {
  filename: string;
  type: string;
  size: number;
  text?: string;
}

await import('../../src/main');

async function run(): Promise<void> {
  const app = window.shadowApp;
  const downloads: Download[] = [];

  const origCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob: Blob) => {
    const url = origCreate(blob);
    const rec: Download = { filename: '', type: blob.type, size: blob.size };
    if (blob.type === 'application/json') blob.text().then((t) => (rec.text = t));
    downloads.push(rec);
    return url;
  };
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    const last = downloads[downloads.length - 1];
    if (last && !last.filename) last.filename = this.download;
  };

  document.querySelector<HTMLButtonElement>('#exportFrameBtn')!.click();
  await new Promise((r) => setTimeout(r, 400));

  const jsonRec = downloads.find((d) => d.type === 'application/json');
  const pngRec = downloads.find((d) => d.type === 'image/png');
  const parsed = jsonRec?.text ? JSON.parse(jsonRec.text) : null;

  const result = {
    downloads: downloads.map((d) => ({ filename: d.filename, type: d.type, size: d.size })),
    jsonHasTime: typeof parsed?.meta?.time === 'number',
    jsonHasImageScale: typeof parsed?.pieces?.[0]?.imageScale === 'number',
    jsonHasCrop: !!parsed?.pieces?.[0]?.crop && 'croppedArea' in parsed.pieces[0].crop,
    pngIsValid: !!pngRec && pngRec.size > 1000,
  };
  document.getElementById('export-output')!.textContent = JSON.stringify(result, null, 2);
}

void run();
