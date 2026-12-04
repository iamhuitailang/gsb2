/**
 * 无依赖 CDP 冒烟：驱动本机 headless Chrome 打开页面，
 * 验证渲染、页面内验算、抵消预设、导出下载，并收集控制台错误。
 * 用法：node scripts/smoke.mjs <url>
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const URL = process.argv[2] ?? 'http://localhost:5173/';
const PORT = 9222;
const chromeBin =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const userDir = await mkdtemp(join(tmpdir(), 'echo-lab-chrome-'));
const downloadDir = await mkdtemp(join(tmpdir(), 'echo-lab-dl-'));
const chrome = spawn(
  chromeBin,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDir}`,
    '--no-first-run',
    '--disable-gpu',
    '--window-size=1280,2200',
    '--autoplay-policy=no-user-gesture-required',
    '--allow-file-access-from-files',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
chrome.stderr.on('data', () => {});

const errors = [];
try {
  // 等调试端口
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/version`);
      break;
    } catch {
      await sleep(100);
    }
  }
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails));
    }
    return r.result.value;
  };
  const waitFor = async (fn, label, tries = 40) => {
    for (let i = 0; i < tries; i++) {
      if (await evalJs(`(${fn.toString()})()`)) return;
      await sleep(100);
    }
    throw new Error(`等待超时: ${label}`);
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('exception: ' + (msg.params.exceptionDetails.exception?.description ?? JSON.stringify(msg.params.exceptionDetails)));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('log: ' + msg.params.entry.text);
    }
  });
  await send('Page.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloadDir,
    eventsEnabled: true,
  });

  await send('Page.navigate', { url: URL });
  await waitFor(() => document.readyState === 'complete' && document.querySelectorAll('.channel-card').length === 3, '页面渲染');

  // 1) 静态结构
  const cardCount = await evalJs(`document.querySelectorAll('.channel-card').length`);
  assert(cardCount === 3, `通道卡片数 ${cardCount} ≠ 3`);
  const layerCount = await evalJs(`document.querySelectorAll('#legend input').length`);
  assert(layerCount === 5, `图层数 ${layerCount} ≠ 5`);

  // 2) 页面内验算全部通过
  await evalJs(`document.getElementById('run-check').click()`);
  await waitFor(() => document.querySelectorAll('#check-results .check-row').length === 7, '验算结果出现');
  const fails = await evalJs(
    `Array.from(document.querySelectorAll('#check-results .check-badge.fail')).map(e=>e.textContent)`,
  );
  assert(fails.length === 0, `验算存在失败项: ${fails.join(', ')}`);
  const checkText = await evalJs(`document.getElementById('check-results').innerText`);
  assert(checkText.includes('2400'), '验算未包含 2400 样点落点');
  assert(checkText.includes('完全抵消'), '验算未包含反相抵消项');

  // 3) 抵消预设：窗口混音峰值严格为 0
  await evalJs(`document.getElementById('preset-cancel').click()`);
  await sleep(200);
  const note = await evalJs(`document.getElementById('preview-note').textContent`);
  assert(/窗口混音峰值 0\.00000/.test(note), `抵消预设后混音峰值非 0: ${note}`);

  // 4) 同相加强：把反射2反相关掉后，两路同幅同刻应为 0.8*2
  await evalJs(`
    (() => {
      const cards = document.querySelectorAll('.channel-card');
      cards[2].querySelector('[data-role="invert"]').click();
    })()
  `);
  await sleep(200);
  const note2 = await evalJs(`document.getElementById('preview-note').textContent`);
  assert(/窗口混音峰值 1\.60000/.test(note2), `同相加强峰值不是 1.6: ${note2}`);

  // 5) 导出：文件真实落盘
  await evalJs(`document.getElementById('export').click()`);
  let downloaded = [];
  for (let i = 0; i < 30 && downloaded.length === 0; i++) {
    await sleep(100);
    downloaded = (await readdir(downloadDir)).filter((f) => f.endsWith('.wav'));
  }
  assert(downloaded.length === 1, `未发现导出的 WAV，目录内容: ${downloaded.join(',')}`);
  const readback = await evalJs(`document.getElementById('readback').innerText`);
  assert(readback.includes('48000 Hz'), '回读信息缺少采样率');
  assert(readback.includes('1.600000'), `回读峰值信息异常: ${readback}`);

  // 6) 切到短扫频：canvas 必须真的画出了波形像素
  await evalJs(`
    (() => {
      const r = document.querySelector('input[name="source"][value="chirp"]');
      r.checked = true; r.dispatchEvent(new Event('change', {bubbles:true}));
    })()
  `);
  await sleep(150);
  const painted = await evalJs(`
    (() => {
      const c = document.getElementById('waveform');
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let nonBg = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) nonBg++;
      return nonBg;
    })()
  `);
  assert(painted > 2000, `扫频波形像素过少（${painted}），可能未渲染`);

  // 7) 限制峰值：1.6 的峰值应被压到 ≤0.99
  await evalJs(`
    (() => {
      const r = document.querySelector('input[name="preview"][value="limit"]');
      r.checked = true; r.dispatchEvent(new Event('change', {bubbles:true}));
    })()
  `);
  await sleep(100);
  const limitNote = await evalJs(`document.getElementById('preview-note').textContent`);
  const limitedPeak = Number(limitNote.match(/预览后峰值 ([0-9.]+)/)?.[1]);
  assert(limitedPeak <= 0.99 + 1e-6, `限峰后峰值仍为 ${limitedPeak}`);

  // 8) 保留响度：归一后 RMS 应等于干声参考响度，且叠加反射后增益 <1
  await evalJs(`
    (() => {
      const r = document.querySelector('input[name="preview"][value="loudness"]');
      r.checked = true; r.dispatchEvent(new Event('change', {bubbles:true}));
    })()
  `);
  await sleep(100);
  const loud = await evalJs(`
    (() => {
      const note = document.getElementById('preview-note').textContent;
      const m = note.match(/目标响度 ([0-9.]+).*?当前 RMS=([0-9.]+)/);
      const rms = Number(note.match(/RMS ([0-9.]+)$/)?.[1]);
      return { target: m ? Number(m[1]) : NaN, normalizedRms: rms };
    })()
  `);
  assert(Number.isFinite(loud.target) && loud.target > 0, '缺少干声目标响度');
  assert(Math.abs(loud.normalizedRms - loud.target) < 1e-3,
    `归一后 RMS ${loud.normalizedRms} ≠ 干声参考 ${loud.target}`);
  await evalJs(`
    (() => {
      const r = document.querySelector('input[name="preview"][value="off"]');
      r.checked = true; r.dispatchEvent(new Event('change', {bubbles:true}));
    })()
  `);

  // 9) 拖动试听长度：起点不变、长度变化、播放读数随之变化
  const beforeLen = await evalJs(`document.getElementById('window-length').value`);
  await evalJs(`
    (() => {
      const el = document.getElementById('window-length');
      el.value = Math.round(Number(el.max) * 0.5);
      el.dispatchEvent(new Event('input', {bubbles:true}));
    })()
  `);
  await sleep(100);
  const startKept = await evalJs(`document.getElementById('window-start').value`);
  const afterLen = await evalJs(`document.getElementById('window-length').value`);
  assert(startKept === '0', `缩短窗口后起点漂移为 ${startKept}`);
  assert(Number(afterLen) < Number(beforeLen), '窗口长度未随拖动变化');

  // 10) 采样率切到 44100：50ms 延迟按时间守恒换算为 2205
  await evalJs(`
    (() => {
      const sel = document.getElementById('sample-rate');
      sel.value = '44100'; sel.dispatchEvent(new Event('change', {bubbles:true}));
    })()
  `);
  await sleep(150);
  const delay441 = await evalJs(
    `document.querySelectorAll('.channel-card')[1].querySelector('[data-role="delay-num"]').value`,
  );
  assert(delay441 === '2205', `44.1kHz 下 50ms 延迟应为 2205，实际 ${delay441}`);
  const srReadback = await evalJs(`document.getElementById('sample-rate').value`);
  assert(srReadback === '44100', '采样率选择未生效');

  // 11) 到达跳转按钮：光标落到准确样点
  await evalJs(`document.querySelectorAll('#jump-buttons .jump-btn')[1].click()`);
  await sleep(100);
  const cursor = await evalJs(`document.getElementById('cursor-readout').textContent`);
  assert(cursor.includes('#2205'), `跳转后光标读数异常: ${cursor}`);

  // 12) 悬停波形：tooltip 必须出现且带逐层数值（回归 showTooltip 选择器 bug）
  await evalJs(`
    (() => {
      const c = document.getElementById('waveform');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.4,
      }));
    })()
  `);
  await sleep(100);
  const tipVisible = await evalJs(`!document.getElementById('tooltip').hidden`);
  assert(tipVisible, '波形悬停后 tooltip 未出现');
  const tipText = await evalJs(`document.getElementById('tooltip').innerText`);
  assert(tipText.includes('叠加混音') && tipText.includes('反射 1'), `tooltip 内容异常: ${tipText}`);
  await evalJs(`document.getElementById('waveform').dispatchEvent(new PointerEvent('pointerleave', {bubbles:true}))`);
  assert(await evalJs(`document.getElementById('tooltip').hidden`), 'pointerleave 后 tooltip 未隐藏');

  // 13) 播放：Web Audio 真实启动不抛异常，停止后按钮复位
  await evalJs(`document.getElementById('play').click()`);
  await sleep(400);
  const playLabel = await evalJs(`document.getElementById('play').textContent`);
  assert(playLabel.includes('播放'), `播放按钮状态异常: ${playLabel}`);
  await evalJs(`document.getElementById('stop').click()`);
  await sleep(150);
  assert(
    (await evalJs(`document.getElementById('play').textContent`)) === '播放当前窗口',
    '停止后按钮未复位',
  );

  // 14) 截图：浅色与深色（模拟系统暗色偏好）各一张整页
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await sleep(150);
  const metrics = await send('Page.getLayoutMetrics');
  const shotLight = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1280, height: Math.min(metrics.contentSize.height, 4000), scale: 1 },
  });
  const { writeFileSync } = await import('node:fs');
  writeFileSync('smoke-screenshot.png', Buffer.from(shotLight.data, 'base64'));

  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await sleep(150);
  const shotDark = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 1280, height: Math.min(metrics.contentSize.height, 4000), scale: 1 },
  });
  writeFileSync('smoke-screenshot-dark.png', Buffer.from(shotDark.data, 'base64'));

  console.log('冒烟通过：渲染/验算/抵消/加强/导出 全部正常');
  console.log('验算摘录:', checkText.split('\n').slice(0, 4).join(' | '));
  console.log('导出文件:', downloaded[0]);
} catch (e) {
  console.error('冒烟失败:', e.message);
  process.exitCode = 1;
} finally {
  if (errors.length) {
    console.error('控制台错误:');
    for (const e of errors) console.error(' -', e);
    process.exitCode = 1;
  } else {
    console.log('控制台无错误');
  }
  chrome.kill();
  await sleep(300);
  await rm(userDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  await rm(downloadDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  setTimeout(() => process.exit(process.exitCode ?? 0), 100);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
