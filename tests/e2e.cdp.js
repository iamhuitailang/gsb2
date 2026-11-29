/*
 * 端到端冒烟：通过 CDP 驱动无头 Chrome，验证真实页面交互。
 * 用法：先 python3 -m http.server 8765，再 node tests/e2e.cdp.js
 */
'use strict';

const { spawn } = require('child_process');
const http = require('http');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = 'http://127.0.0.1:8765/';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function get(path) {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222' + path, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

async function main() {
  const chrome = spawn(CHROME, [
    '--headless', '--disable-gpu', '--no-sandbox',
    '--remote-debugging-port=9222',
    '--user-data-dir=/tmp/np-chrome-profile',
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    let target;
    for (let i = 0; i < 30; i++) {
      try { target = (await get('/json/list'))[0]; break; } catch (e) { await sleep(200); }
    }
    if (!target) throw new Error('Chrome CDP 未就绪');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve);
      ws.addEventListener('error', reject);
    });

    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    function send(method, params) {
      const mid = ++id;
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
    }
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception));
      return r.result.value;
    };

    await send('Page.enable');
    await send('Page.navigate', { url: URL });
    await sleep(1200);

    const results = [];
    const check = (name, cond) => {
      results.push([name, !!cond]);
      console.log((cond ? '  ✓ ' : '  ✗ ') + name);
      if (!cond) process.exitCode = 1;
    };

    // 1. 初始渲染
    check('初始：6 个名牌 tab', await evalJs(`document.querySelectorAll('.badge-tab').length === 6`));
    check('初始：存在 5 个冲突组', await evalJs(`document.querySelectorAll('.gs-conflict').length === 5`));
    check('初始：撤销按钮禁用', await evalJs(`document.getElementById('undoBtn').disabled === true`));

    // 2. 在替换清单对第一个冲突组选择「保留原样」
    await evalJs(`(() => {
      const firstConflict = document.querySelector('.gs-conflict input[type="radio"][data-type="keep"]');
      firstConflict.click();
      return true;
    })()`);
    await sleep(200);
    check('决定后：冲突组变为 manual', await evalJs(`document.querySelectorAll('.gs-manual').length >= 1`));
    check('决定后：冲突数减为 4', await evalJs(`document.querySelectorAll('.gs-conflict').length === 4`));

    // 3. 切到整批对照，勾选两张并应用
    await evalJs(`document.getElementById('viewBatch').click()`);
    await sleep(200);
    check('整批：渲染 6 张批次卡片', await evalJs(`document.querySelectorAll('.batch-card').length === 6`));
    await evalJs(`document.querySelector('.batch-check[data-badge="b1"]').click()`);
    await sleep(150);
    await evalJs(`document.querySelector('.batch-check[data-badge="b3"]').click()`);
    await sleep(200);
    check('勾选后：应用按钮显示 2 张', await evalJs(`document.getElementById('applySelectedBtn').textContent.includes('2')`));
    const beforeText = await evalJs(`document.querySelector('.batch-table td.source-cell').textContent`);
    await evalJs(`document.getElementById('applySelectedBtn').click()`);
    await sleep(300);
    check('应用后：出现已应用名牌', await evalJs(`document.querySelectorAll('.batch-card.applied').length === 2`));
    check('应用后：其余 4 张仍可勾选（待处理草稿保留）',
      await evalJs(`document.querySelectorAll('.batch-check:not(:disabled)').length === 4`));
    check('应用后：变更日志有记录', await evalJs(`document.querySelectorAll('#changelogBody tr').length > 0`));
    check('应用后：撤销按钮可用', await evalJs(`document.getElementById('undoBtn').disabled === false`));

    // 4. 撤销
    await evalJs(`document.getElementById('undoBtn').click()`);
    await sleep(300);
    check('撤销后：无已应用名牌', await evalJs(`document.querySelectorAll('.batch-card.applied').length === 0`));
    check('撤销后：变更日志清空', await evalJs(`document.getElementById('changelogBody').textContent.includes('还没有应用记录')`));
    check('撤销后：手工决定仍在（撤销只回滚应用，不影响决定）',
      await evalJs(`document.querySelectorAll('.gs-manual').length >= 1`));

    // 5. 投影开关：切回单张，打开应用后文本
    await evalJs(`document.getElementById('viewSingle').click()`);
    await sleep(200);
    await evalJs(`document.getElementById('projectedToggle').click()`);
    await sleep(200);
    check('投影模式：出现 → 箭头', await evalJs(`document.querySelectorAll('.hl .arrow').length > 0`));
    const projected = await evalJs(`document.querySelector('.badge-card').textContent`);
    check('投影文本含替换结果 Laboratory/Artificial Intelligence 等',
      projected.includes('Laboratory') || projected.includes('Artificial Intelligence'));

    // 6. 编辑模式：开启后字段可编辑
    await evalJs(`document.getElementById('projectedToggle').click()`);
    await sleep(150);
    await evalJs(`document.getElementById('editModeToggle').click()`);
    await sleep(200);
    check('编辑模式：字段 contenteditable=true',
      await evalJs(`document.querySelectorAll('.field-text[contenteditable="true"]').length === 8`));

    // 7. 规则增删后手工决定不丢
    const manualBefore = await evalJs(`document.querySelectorAll('.gs-manual').length`);
    await evalJs(`(() => {
      document.getElementById('ruleFind').value = 'Forum';
      document.getElementById('ruleReplace').value = 'Forum 2026';
      document.getElementById('ruleForm').dispatchEvent(new Event('submit', { cancelable: true }));
      return true;
    })()`);
    await sleep(200);
    check('新增规则后：规则数 14', await evalJs(`document.querySelectorAll('.rule-item').length === 14`));
    check('新增规则后：手工决定数量不变', await evalJs(`document.querySelectorAll('.gs-manual').length === ${manualBefore}`));

    // 8. 导出 JSON 并重新导入，核对变动范围数据结构
    const exported = await evalJs(`window.NameplateStore.store.exportJSON()`);
    const parsed = JSON.parse(exported);
    check('导出：含 badges/rules/protected/decisions/changeLog 字段',
      Array.isArray(parsed.badges) && Array.isArray(parsed.rules) &&
      Array.isArray(parsed.protected) && parsed.decisions && Array.isArray(parsed.changeLog));
    await evalJs(`window.NameplateStore.store.importJSON(${JSON.stringify(exported)})`);
    await sleep(200);
    const reExported = JSON.parse(await evalJs(`window.NameplateStore.store.exportJSON()`));
    check('导入重读：决定与名牌文本与导出一致',
      JSON.stringify(reExported.decisions) === JSON.stringify(parsed.decisions) &&
      JSON.stringify(reExported.badges) === JSON.stringify(parsed.badges));

    // 9. 例外移除后保护组重新变为可替换
    check('移除例外前：存在保护组', await evalJs(`document.querySelectorAll('.gs-protected').length >= 1`));
    const firstProtId = await evalJs(`document.querySelector('[data-prot-del]').getAttribute('data-prot-del')`);
    await evalJs(`document.querySelector('[data-prot-del="${firstProtId}"]').click()`);
    await sleep(200);
    check('移除例外后：保护组减少', await evalJs(`document.querySelectorAll('.gs-protected').length < 2`));

    const failed = results.filter((r) => !r[1]).length;
    console.log(`\n${results.length - failed}/${results.length} 项端到端检查通过`);
    ws.close();
  } finally {
    chrome.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
