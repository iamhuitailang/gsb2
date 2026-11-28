// 自动化验收:驱动页面跑演示 A/B,保存成片与区间表,再用 ffprobe 独立核对。
// 用法: node test/run-demo.mjs
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 4319;
const OUT = new URL('../out/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
  stdio: 'pipe',
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes('Local') && resolve());
  server.stderr.on('data', (d) => process.stderr.write(d));
  setTimeout(() => reject(new Error('vite preview 启动超时')), 15000);
});

const FRAME_MS = 1000 / 30;
let failures = 0;
function check(name, cond, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
}

function ffprobe(file) {
  const out = execFileSync('ffprobe', [
    '-v', 'error', '-count_packets', '-show_entries', 'format=duration',
    '-show_entries', 'stream=codec_type,codec_name,duration,nb_read_packets',
    '-of', 'json', file,
  ]).toString();
  return JSON.parse(out);
}

try {
  execFileSync('npm', ['run', 'build', '--silent'], { stdio: 'inherit' });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--mute-audio', '--disable-gpu-sandbox'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('页面异常:', e.message));
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle0' });

  for (const demo of ['A', 'B']) {
    console.log(`\n===== 演示 ${demo} =====`);
    const report = await page.evaluate((d) => window.__runDemo(d), demo);
    const b64 = await page.evaluate(() => window.__lastBlobBase64());
    const videoPath = `${OUT}demo-${demo.toLowerCase()}.webm`;
    writeFileSync(videoPath, Buffer.from(b64, 'base64'));
    writeFileSync(`${OUT}demo-${demo.toLowerCase()}-report.json`, JSON.stringify(report, null, 2));

    const probe = ffprobe(videoPath);
    const containerMs = parseFloat(probe.format.duration) * 1000;
    const vStream = probe.streams.find((s) => s.codec_type === 'video');
    const aStream = probe.streams.find((s) => s.codec_type === 'audio');
    console.log(
      `成片:容器 ${containerMs.toFixed(0)}ms | 视频 ${vStream.codec_name} ${vStream.nb_read_packets}帧 | ` +
        `音频 ${aStream.codec_name} | 页面期望 ${report.expectedDurationMs.toFixed(0)}ms | ` +
        `声画最大误差 ${report.verify.maxAbsAvErrMs.toFixed(1)}ms`,
    );
    console.log(`应留下的报拍: #${report.keptBeatIndices.join(', #')}`);

    check('页面自检通过', report.pass);
    check('容器时长 ≈ 期望成片时长(±1 帧)', Math.abs(containerMs - report.expectedDurationMs) <= FRAME_MS,
      `差 ${(containerMs - report.expectedDurationMs).toFixed(1)}ms`);
    check('视频帧数与时长吻合', Math.abs(Number(vStream.nb_read_packets) - report.frames) <= 1,
      `${vStream.nb_read_packets} vs ${report.frames}`);

    if (demo === 'A') {
      check('暂停两次', report.pauses.length === 2);
      check('两次暂停长度不同(≈0.7s / ≈1.3s)',
        Math.abs(report.pauses[0].durMs - 700) < 120 && Math.abs(report.pauses[1].durMs - 1300) < 120,
        report.pauses.map((p) => p.durMs.toFixed(0) + 'ms').join(' / '));
      check('成片总时长 ≈ 6s', Math.abs(report.expectedDurationMs - 6000) < 100,
        `${report.expectedDurationMs.toFixed(0)}ms`);
      check('暂停期间的报拍被跳过', report.beats.some((b) => !b.kept));
    } else {
      const pause = report.pauses[report.pauses.length - 1];
      check('结束点 = 暂停边界', Math.abs(report.expectedDurationMs - pause.wallStartMs) <= 1,
        `成片 ${report.expectedDurationMs.toFixed(0)}ms vs 暂停点 ${pause.wallStartMs.toFixed(0)}ms`);
      check('尾部无黑帧(视频轨不超期望一帧以上)',
        report.videoDurationMs <= report.expectedDurationMs + FRAME_MS,
        `视频轨 ${report.videoDurationMs.toFixed(0)}ms`);
      check('暂停边界后无保留报拍(无重播)',
        report.beats.every((b) => !b.kept || b.wallMs < pause.wallStartMs));
      check('容器时长 ≈ 2s', Math.abs(containerMs - 2000) < 150, `${containerMs.toFixed(0)}ms`);
    }
  }
  await browser.close();
} finally {
  server.kill();
}

console.log(failures === 0 ? '\n全部通过 🎉' : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
