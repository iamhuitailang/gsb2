import { drawFrame } from './animator';
import { Recorder, RecResult } from './recorder';
import { FRAME_MS } from './timeline';
import { verifyExport, VerifyResult } from './verify';

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const logEl = document.getElementById('log')!;
const reportEl = document.getElementById('report')!;
const downloadsEl = document.getElementById('downloads')!;

let recorder = new Recorder(canvas, ctx);
/** 上一轮已结束时换一个新 Recorder(编码器/封装器都不可复用) */
function freshIfStopped(): void {
  if (recorder.state === 'stopped') recorder = new Recorder(canvas, ctx);
}

function log(msg: string): void {
  const line = document.createElement('div');
  line.textContent = `[${new Date().toLocaleTimeString()}.${String(Date.now() % 1000).padStart(3, '0')}] ${msg}`;
  logEl.prepend(line);
}

// 预览循环:不管是否在录制,画面始终按墙上时钟走(暂停时编号继续走)
function previewLoop(): void {
  if (recorder.state === 'idle') {
    drawFrame(ctx, { wallMs: performance.now() % 60000, recMs: 0, paused: false, recording: false, segments: [] });
  } else if (recorder.state !== 'stopped') {
    const wall = recorder.wallNow();
    drawFrame(ctx, {
      wallMs: wall,
      recMs: recorder.timeline.recordedTotal(wall),
      paused: recorder.state === 'paused',
      recording: true,
      segments: recorder.timeline.segments,
    });
  }
  requestAnimationFrame(previewLoop);
}
requestAnimationFrame(previewLoop);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntilWall(targetMs: number): Promise<number> {
  while (recorder.wallNow() < targetMs - 2) await sleep(1);
  return recorder.wallNow();
}

export interface DemoReport {
  demo: string;
  format: { mime: string; ext: string; videoCodec: string };
  expectedDurationMs: number;
  wallDurationMs: number;
  videoDurationMs: number;
  audioDurationMs: number;
  decodedAudioDurationMs: number;
  frames: number;
  lastFrameRecMs: number;
  segments: RecResult['segments'];
  pauses: RecResult['pauses'];
  beats: { index: number; wallMs: number; kept: boolean; recMs: number | null }[];
  keptBeatIndices: number[];
  verify: VerifyResult;
  pass: boolean;
}

let lastResult: { report: DemoReport; blob: Blob } | null = null;

async function finishAndReport(demo: string): Promise<DemoReport> {
  const res = await recorder.stop();
  const verify = await verifyExport(res.blob, res.beats, res.videoBeatRecMs);

  const report: DemoReport = {
    demo,
    format: { mime: res.mime, ext: res.ext, videoCodec: res.videoCodec },
    expectedDurationMs: res.expectedDurationMs,
    wallDurationMs: res.wallDurationMs,
    videoDurationMs: res.videoDurationMs,
    audioDurationMs: res.audioDurationMs,
    decodedAudioDurationMs: verify.audioDurationMs,
    frames: res.frames,
    lastFrameRecMs: res.lastFrameRecMs,
    segments: res.segments,
    pauses: res.pauses,
    beats: res.beats.map((b) => ({ index: b.index, wallMs: b.wallMs, kept: b.kept, recMs: b.recMs })),
    keptBeatIndices: res.beats.filter((b) => b.kept).map((b) => b.index),
    verify,
    pass: false,
  };

  if (demo === 'A') {
    const durOk =
      Math.abs(report.videoDurationMs - report.expectedDurationMs) <= FRAME_MS &&
      Math.abs(report.decodedAudioDurationMs - report.expectedDurationMs) <= FRAME_MS;
    report.pass = verify.pass && report.pauses.length === 2 && durOk;
  } else if (demo === 'B') {
    // 暂停中结束:成片必须止于暂停边界,不多一帧黑场、不多一声重播
    const pauseStart = report.pauses.length > 0 ? report.pauses[report.pauses.length - 1].wallStartMs : Infinity;
    const endsAtPauseBoundary =
      Math.abs(report.expectedDurationMs - pauseStart) <= 1 &&
      report.videoDurationMs <= report.expectedDurationMs + FRAME_MS;
    const noBeatAfterPause = report.beats.every((b) => !b.kept || b.wallMs < pauseStart);
    report.pass = verify.pass && endsAtPauseBoundary && noBeatAfterPause;
  }

  renderReport(report);
  offerDownloads(report, res.blob);
  lastResult = { report, blob: res.blob };
  return report;
}

function fmt(ms: number | null): string {
  return ms === null ? '—' : `${(ms / 1000).toFixed(3)}s`;
}

function renderReport(r: DemoReport): void {
  const segRows = r.segments
    .map(
      (s) =>
        `<tr><td>段${s.index}</td><td>${fmt(s.wallStartMs)} → ${fmt(s.wallEndMs)}</td>` +
        `<td>${fmt(s.recStartMs)} → ${fmt(s.recEndMs)}</td><td>${fmt(s.durMs)}</td></tr>`,
    )
    .join('');
  const pauseRows = r.pauses
    .map(
      (p, i) =>
        `<tr><td>暂停${i + 1}</td><td>${fmt(p.wallStartMs)} → ${fmt(p.wallEndMs)}</td>` +
        `<td colspan="2">丢弃 ${fmt(p.durMs)}</td></tr>`,
    )
    .join('');
  const beatRows = r.beats
    .map((b) => {
      const check = r.verify.beatChecks.find((c) => c.index === b.index);
      const kept = b.kept ? `保留 @ ${fmt(b.recMs)}` : '跳过(落在暂停里)';
      const av = check?.avErrMs != null ? `${check.avErrMs.toFixed(1)}ms` : '—';
      return `<tr><td>拍 #${b.index}</td><td>${fmt(b.wallMs)}</td><td>${kept}</td><td>${av}</td></tr>`;
    })
    .join('');
  reportEl.innerHTML = `
    <h2>演示 ${r.demo} 报告 ${r.pass ? '✅ PASS' : '❌ FAIL'}</h2>
    <p>格式:${r.format.mime}(${r.format.videoCodec} + Opus)|
       墙上总时长 ${fmt(r.wallDurationMs)}|成片应有 ${fmt(r.expectedDurationMs)}|
       视频轨 ${fmt(r.videoDurationMs)}(${r.frames} 帧)|合成音频 ${fmt(r.audioDurationMs)}|
       导出文件实测音频 ${fmt(r.decodedAudioDurationMs)}</p>
    <p>声画最大误差 ${r.verify.maxAbsAvErrMs.toFixed(1)}ms(预算 ${r.verify.frameBudgetMs.toFixed(1)}ms)|
       计划外响声 ${r.verify.extraOnsets}|丢失拍 ${r.verify.missingBeats}</p>
    <h3>实测录制区间表</h3>
    <table><tr><th></th><th>墙上区间</th><th>成片区间</th><th>时长</th></tr>${segRows}${pauseRows}</table>
    <h3>报拍逐一对照(应该留下的: #${r.keptBeatIndices.join(', #')})</h3>
    <table><tr><th>报拍</th><th>墙上时刻</th><th>去留</th><th>声画误差</th></tr>${beatRows}</table>`;
}

function offerDownloads(r: DemoReport, blob: Blob): void {
  downloadsEl.innerHTML = '';
  const video = document.createElement('a');
  video.textContent = `下载成片 demo-${r.demo.toLowerCase()}.${r.format.ext}`;
  video.href = URL.createObjectURL(blob);
  video.download = `demo-${r.demo.toLowerCase()}.${r.format.ext}`;
  const json = document.createElement('a');
  json.textContent = '下载区间表 JSON';
  json.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }));
  json.download = `demo-${r.demo.toLowerCase()}-report.json`;
  downloadsEl.append(video, ' ', json);
}

function setButtons(recording: boolean): void {
  for (const id of ['btn-start', 'btn-pause', 'btn-resume', 'btn-stop', 'btn-demo-a', 'btn-demo-b']) {
    (document.getElementById(id) as HTMLButtonElement).disabled = recording;
  }
}

/** 演示 A:总共 6 秒成片,暂停两次(约 0.7s / 1.3s),暂停卡在帧/报拍边界旁 */
async function runDemoA(): Promise<DemoReport> {
  setButtons(true);
  freshIfStopped();
  log('演示A:开始录制');
  await recorder.start();
  await waitUntilWall(2000); // 帧 60 / 拍 #4 边界旁
  recorder.pause();
  log(`演示A:第 1 次暂停 @ wall ${fmt(recorder.wallNow())}`);
  await waitUntilWall(2700);
  recorder.resume();
  log(`演示A:继续 @ wall ${fmt(recorder.wallNow())}(暂停约 0.7s)`);
  await waitUntilWall(4700); // 帧 141 边界旁,成片时刻约 4.0s
  recorder.pause();
  log(`演示A:第 2 次暂停 @ wall ${fmt(recorder.wallNow())}`);
  await waitUntilWall(6000);
  recorder.resume();
  log(`演示A:继续 @ wall ${fmt(recorder.wallNow())}(暂停约 1.3s)`);
  while (recorder.timeline.recordedTotal(recorder.wallNow()) < 6000) await sleep(2);
  log(`演示A:成片到达 6.0s,结束 @ wall ${fmt(recorder.wallNow())}`);
  const report = await finishAndReport('A');
  setButtons(false);
  return report;
}

/** 演示 B:暂停中直接结束,结束点以暂停边界为准 */
async function runDemoB(): Promise<DemoReport> {
  setButtons(true);
  freshIfStopped();
  log('演示B:开始录制');
  await recorder.start();
  await waitUntilWall(2000);
  recorder.pause();
  log(`演示B:暂停 @ wall ${fmt(recorder.wallNow())}`);
  await waitUntilWall(3000); // 暂停中停留 1s
  log(`演示B:暂停中结束 @ wall ${fmt(recorder.wallNow())}`);
  const report = await finishAndReport('B');
  setButtons(false);
  return report;
}

// 手动按钮
document.getElementById('btn-start')!.onclick = async () => {
  freshIfStopped();
  await recorder.start();
  log('手动:开始录制');
};
document.getElementById('btn-pause')!.onclick = () => {
  recorder.pause();
  log(`手动:暂停 @ wall ${fmt(recorder.wallNow())}`);
};
document.getElementById('btn-resume')!.onclick = () => {
  recorder.resume();
  log(`手动:继续 @ wall ${fmt(recorder.wallNow())}`);
};
document.getElementById('btn-stop')!.onclick = async () => {
  log(`手动:结束 @ wall ${fmt(recorder.wallNow())}`);
  await finishAndReport('手动');
};
document.getElementById('btn-demo-a')!.onclick = () => void runDemoA();
document.getElementById('btn-demo-b')!.onclick = () => void runDemoB();

// 供自动化测试调用
declare global {
  interface Window {
    __runDemo: (name: 'A' | 'B') => Promise<DemoReport>;
    __lastBlobBase64: () => Promise<string | null>;
  }
}
window.__runDemo = (name) => (name === 'A' ? runDemoA() : runDemoB());
window.__lastBlobBase64 = () =>
  new Promise((resolve) => {
    if (!lastResult) return resolve(null);
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1]);
    reader.readAsDataURL(lastResult.blob);
  });
