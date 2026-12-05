/**
 * cdp.js — 极简 Chrome DevTools Protocol 客户端（零依赖，使用 Node 全局 WebSocket）。
 * 仅供 tests/e2e.test.js 使用。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let chromeProc = null;
let baseUrl = null;

export function chromePort() {
  return baseUrl ? Number(new URL(baseUrl).port) : null;
}

export async function launchChrome() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'handout-cdp-'));
  const port = 9222 + Math.floor(Math.random() * 100);
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  chromeProc = spawn(chrome, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--allow-file-access-from-files',
    '--popup-blocking-disabled',
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/json/version`);
      if (res.ok) break;
    } catch { /* 等待启动 */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    profile,
    close: async () => {
      chromeProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      try { await rm(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

export class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.eventHandlers.get(msg.method) || [];
        handlers.forEach((h) => h(msg.params));
      }
    });
  }

  static async newPage(url) {
    // 通过 HTTP /json/new 开标签页（Chrome 要求 PUT/GET，headless 下 GET 可用）
    const res = await fetch(`${baseUrl}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
      .catch(() => fetch(`${baseUrl}/json/new?${encodeURIComponent(url)}`));
    const target = await res.json();
    const cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    return cdp;
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(handler);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const desc = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
      throw new Error(`页面异常: ${desc}`);
    }
    return r.result.value;
  }

  /** 轮询直到表达式为真值或超时 */
  async waitFor(expression, { timeout = 10000, interval = 120 } = {}) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      last = await this.eval(expression).catch(() => undefined);
      if (last) return last;
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new Error(`等待超时: ${expression}（最后值: ${JSON.stringify(last)}）`);
  }

  async close() {
    this.ws.close();
  }
}
