/** 面板 6：导出 WAV / 接缝元数据 JSON / 各段样点 CSV */
import { fillGap } from '../audio/fill';
import { AudioClip, Candidate } from '../audio/types';
import { store } from '../state/store';
import { buildExportMeta, buildSegmentSamplesCsv, downloadText, downloadBlob, encodeWav } from '../audio/export';
import { el } from './dom';

export function initExportPanel(
  container: HTMLElement,
  mainClip: AudioClip,
  candidates: Candidate[],
): void {
  const sr = mainClip.sampleRate;

  const wavBtn = el('button', { class: 'btn btn-primary', type: 'button' }, ['导出成品 WAV']);
  const metaBtn = el('button', { class: 'btn', type: 'button' }, ['导出接缝/分段 JSON']);
  const csvBtn = el('button', { class: 'btn', type: 'button' }, ['导出各段样点 CSV（抽稀 1/8）']);
  const fullCsvBtn = el('button', { class: 'btn', type: 'button' }, ['导出完整样点 CSV']);
  const status = el('span', { class: 'hint' }, ['']);
  container.append(wavBtn, metaBtn, csvBtn, fullCsvBtn, status);

  const build = () => fillGap({ clip: mainClip, candidates, config: store.buildConfig(sr) });

  wavBtn.addEventListener('click', () => {
    try {
      const result = build();
      downloadBlob(encodeWav(result.output, sr), 'gap-filled.wav');
      status.textContent = '已导出 gap-filled.wav';
    } catch (err) {
      status.textContent = `⚠ ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  metaBtn.addEventListener('click', () => {
    try {
      const result = build();
      const meta = buildExportMeta(result, sr);
      downloadText(JSON.stringify(meta, null, 2), 'seams-and-segments.json');
      status.textContent = '已导出 seams-and-segments.json（含接缝位置与各段帧范围）';
    } catch (err) {
      status.textContent = `⚠ ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  csvBtn.addEventListener('click', () => {
    try {
      const result = build();
      const csv = buildSegmentSamplesCsv(mainClip.samples, result, sr, 8);
      downloadText(csv, 'segment-samples.csv', 'text/csv');
      status.textContent = '已导出 segment-samples.csv（每 8 个样点 1 行）';
    } catch (err) {
      status.textContent = `⚠ ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  fullCsvBtn.addEventListener('click', () => {
    try {
      const result = build();
      const csv = buildSegmentSamplesCsv(mainClip.samples, result, sr, 1);
      downloadText(csv, 'segment-samples-full.csv', 'text/csv');
      status.textContent = `已导出完整 CSV，共 ${result.output.length} 个样点`;
    } catch (err) {
      status.textContent = `⚠ ${err instanceof Error ? err.message : String(err)}`;
    }
  });
}
