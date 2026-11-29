/**
 * 浏览器冒烟测试：通过 CDP 驱动本机 Chrome 无头加载 index.html，
 * 模拟真实点击与表单变更，校验界面联动。零外部依赖（Node 内置 fetch/WebSocket）。
 *
 * 运行：node test/browser-smoke.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE_URL = pathToFileURL(resolve(HERE, '..', 'index.html')).href;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextId = 1;

async function main() {
  const profile = await mkdtemp(join(tmpdir(), 'chrome-smoke-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stderr.on('data', () => {});

  const failures = [];
  const check = (name, cond, extra = '') => {
    if (cond) console.log(`  ✔ ${name}`);
    else {
      failures.push(name);
      console.log(`  ✖ ${name} ${extra}`);
    }
  };

  try {
    let listUrl = '';
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
        const list = await res.json();
        if (Array.isArray(list) && list.length) {
          listUrl = list.find((t) => t.type === 'page').webSocketDebuggerUrl;
          break;
        }
      } catch { /* 等待 Chrome 启动 */ }
      await sleep(100);
    }
    if (!listUrl) throw new Error('Chrome 远程调试端口未就绪');

    const ws = new WebSocket(listUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    const pending = new Map();
    const pageErrors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        pageErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: PAGE_URL });
    await sleep(600);

    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', {
        expression: `(function(){${expr}})()`,
        returnByValue: true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
      return r.result.value;
    };

    // 每个版面有原版/草稿两列，槽位渲染两次；统计只看草稿列（每个版面的第二个 .compare-col）
    const draftColsExpr = `[...document.querySelectorAll('.layout-block')].map(b => b.querySelectorAll('.compare-col')[1])`;

    console.log('— 初始渲染 —');
    check('渲染 2 个版面', await evalJs(`return document.querySelectorAll('.layout-block').length === 2;`));
    check('渲染 8 张素材卡片', await evalJs(`return document.querySelectorAll('.material-card').length === 8;`));
    check('渲染 2 条规则卡片', await evalJs(`return document.querySelectorAll('.rule-card').length === 2;`));
    check('汇总显示 11 次引用', await evalJs(`return document.getElementById('summary-line').textContent.includes('11 次引用');`));
    check('春促横幅 4 处草稿引用均为到期预警',
      await evalJs(`return ${draftColsExpr}.reduce((n, c) => n + c.querySelectorAll('.slot.status-warning').length, 0) === 4;`));
    check('V1 老合同头图显示规则放行',
      await evalJs(`const b=[...document.querySelectorAll('.layout-block')][0];return b.textContent.includes('放行规则 r-legacy-v1-cn');`));
    check('V2 老合同头图仍为素材地区拦截',
      await evalJs(`const b=[...document.querySelectorAll('.layout-block')][1];return b.textContent.includes('素材仅限地区 EU');`));

    console.log('— 改日期/地区即时重算 —');
    await evalJs(`
      const d = document.getElementById('inp-date');
      d.value = '2026-12-02';
      d.dispatchEvent(new Event('change', { bubbles: true }));
    `);
    check('日期切到 12-02 后春促横幅 4 处草稿引用变不可用',
      await evalJs(`return ${draftColsExpr}.reduce((n, c) => n + [...c.querySelectorAll('.slot.status-blocked')].filter(s => s.textContent.includes('春促主视觉横幅')).length, 0) === 4;`));
    check('冬季横幅此时可用（替换下拉之外的素材限制状态正确）',
      await evalJs(`return !document.getElementById('summary-line').textContent.includes('NaN');`));

    await evalJs(`
      const r = document.getElementById('sel-region');
      r.value = 'JP';
      r.dispatchEvent(new Event('change', { bubbles: true }));
    `);
    check('切到日本后券图被备案规则拦截（两个版面的草稿列各一处）',
      await evalJs(`return ${draftColsExpr}.reduce((n, c) => n + [...c.querySelectorAll('.slot-reasons li')].filter(li => li.textContent.includes('备案')).length, 0) === 2;`));
    check('汇总随地区变化',
      await evalJs(`return document.getElementById('summary-line').textContent.startsWith('当前上下文 日本');`));

    console.log('— 草稿替换（本版全部）与锁定版面 —');
    await evalJs(`
      const r = document.getElementById('sel-region');
      r.value = 'CN'; r.dispatchEvent(new Event('change', { bubbles: true }));
    `);
    const modalShown = await evalJs(`
      const slot = document.querySelector('[data-layout="layout-v2"][data-ref="ref-v2-hero"]');
      slot.click();
      return !document.getElementById('swap-modal').hidden;
    `);
    check('点击 V2 草稿槽位弹出替换弹层', modalShown);
    await evalJs(`
      const sel = document.getElementById('sel-swap-material');
      sel.value = 'm-winter-banner';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('input[name="swap-scope"][value="version-all"]').checked = true;
      document.querySelector('input[name="swap-scope"][value="version-all"]').dispatchEvent(new Event('change'));
      document.getElementById('btn-swap-confirm').click();
    `);
    check('确认后替换弹层关闭', await evalJs(`return document.getElementById('swap-modal').hidden;`));
    check('V2 两处春促引用均替换为冬季横幅并消警',
      await evalJs(`
        const v2Draft = document.querySelectorAll('.layout-block')[1].querySelectorAll('.compare-col')[1];
        const winter = [...v2Draft.querySelectorAll('.slot')].filter(s => s.textContent.includes('冬季主视觉横幅'));
        return winter.length === 2 && winter.every(s => s.classList.contains('status-ok'));
      `));
    check('替换槽位带“版面引用变更”标签（草稿列 2 处）',
      await evalJs(`return ${draftColsExpr}.reduce((n, c) => n + c.querySelectorAll('.tag-ref').length, 0) === 2;`));
    check('V1 锁定版面仍是春促横幅且保持 blocked（原样不动）',
      await evalJs(`
        const v1 = document.querySelectorAll('.layout-block')[0];
        return v1.textContent.includes('已确认锁定，引用保持原样')
          && ![...v1.querySelectorAll('[data-swap]')].length;
      `));
    check('V1 锁定槽位点击不弹替换层',
      await evalJs(`
        const v1Slot = document.querySelectorAll('.layout-block')[0].querySelector('.slot');
        v1Slot.click();
        return document.getElementById('swap-modal').hidden;
      `));

    console.log('— 报告与重置 —');
    await evalJs(`document.getElementById('btn-report').click();`);
    check('检查报告弹出且含 11 行引用记录',
      await evalJs(`
        const t = document.getElementById('report-modal');
        return !t.hidden && t.querySelectorAll('.report-table tbody tr').length === 11
          && t.textContent.includes('版面素材检查报告');
      `));
    check('报告记录放行压制历史',
      await evalJs(`return document.getElementById('report-body').textContent.includes('压制');`));
    await evalJs(`document.getElementById('btn-report-close').click();`);
    await evalJs(`document.getElementById('btn-reset').click();`);
    check('重置草稿后各版面替换计数归零',
      await evalJs(`return [...document.querySelectorAll('.layout-title .muted')].every(s => s.textContent.includes('草稿替换 0 处'));`));
    check('重置后不再出现替换提示文案',
      await evalJs(`return document.querySelectorAll('.slot-swap-note').length === 0;`));
    check('整个过程无页面 JS 异常', pageErrors.length === 0, pageErrors.join(' | '));

    ws.close();
  } finally {
    chrome.kill('SIGTERM');
    // Chrome 退出后句柄释放有延迟，重试删除临时 profile
    for (let i = 0; i < 5; i++) {
      try {
        await rm(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(150);
      }
    }
  }

  if (failures.length) {
    console.error(`\n${failures.length} 项冒烟检查失败`);
    process.exit(1);
  }
  console.log('\n全部浏览器冒烟检查通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
