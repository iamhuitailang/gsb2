#!/usr/bin/env node
/*
 * 浏览器端到端测试运行器(零依赖):
 *  - 自动寻找本机 Chrome/Chromium,用独立临时 profile 启动 headless 实例;
 *  - 先在临时端口起静态服务,跑 tests/browser 下的 smoke / reload 两套页面;
 *  - 从 dump-dom 的 <title> 与 <pre id="result"> 解析断言,失败则非零退出。
 * 用法:node tests/browser/run.js
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json'
};

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  throw new Error('找不到 Chrome/Chromium,可设置环境变量 CHROME_BIN 指定浏览器路径');
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(req.url.split('?')[0].split('#')[0]);
      const file = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
      if (!file.startsWith(ROOT)) {
        res.writeHead(403); res.end('forbidden'); return;
      }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function runPage(chromeBin, profileDir, url) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless', '--disable-gpu', '--no-sandbox',
      '--user-data-dir=' + profileDir,
      '--virtual-time-budget=20000',
      '--dump-dom', url
    ];
    const child = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('exit', () => resolve(out));
  });
}

function parseResult(dom) {
  const title = (dom.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
  const block = dom.match(/<pre id="result"[^>]*>([\s\S]*?)<\/pre>/);
  const lines = block
    ? block[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'").replace(/&quot;/g, '"').split('\n')
    : [];
  const failed = lines.filter((l) => l.startsWith('FAIL'));
  return { title, lines, failed };
}

async function main() {
  const chrome = findChrome();
  const server = await startServer();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/tests/browser`;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inspection-e2e-'));
  let hasFailure = false;

  const pages = [
    { name: '冒烟测试(图↔表单/重叠保存/失败重试/场景脚本)', url: `${base}/smoke.html`, expectPrefix: 'SMOKE-DONE' },
    { name: '刷新持久化(草稿/选中编号/多设备隔离)', url: `${base}/reload.html?phase=set`, expectPrefix: 'RELOAD-' }
  ];

  try {
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      const profile = path.join(tmpRoot, 'profile-' + i);
      const dom = await runPage(chrome, profile, page.url);
      const result = parseResult(dom);
      console.log('\n=== ' + page.name + ' ===');
      console.log('页面标题:' + result.title);
      result.lines.forEach((l) => console.log('  ' + l));
      if (!result.title.startsWith(page.expectPrefix) || result.failed.length > 0) {
        hasFailure = true;
        console.log('  >>> 本页存在失败断言');
      }
    }
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  if (hasFailure) {
    console.error('\n浏览器端到端测试存在失败项');
    process.exit(1);
  }
  console.log('\n全部浏览器端到端测试通过');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
