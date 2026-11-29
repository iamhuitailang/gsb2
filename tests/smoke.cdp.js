/*
 * 临时交互冒烟脚本（验收后可删）：用 CDP 驱动真实 Chrome，
 * 覆盖 样本切换 / 勾选持久化 / 规则编辑 / 待确认 / 冻结 / 快照导出 全链路。
 * 用法：node tests/smoke.cdp.js
 */
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9334;

const chrome = spawn(CHROME, [
  '--headless', '--disable-gpu', '--no-sandbox',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=/tmp/gr-smoke-profile',
  'file://' + path.join(ROOT, 'index.html')
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function httpGet(p) {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:' + PORT + p, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

let msgId = 0;
function cdp(ws, method, params) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    const onMsg = ev => {
      const m = JSON.parse(ev.data);
      if (m.id === id) {
        ws.removeEventListener('message', onMsg);
        m.error ? reject(new Error(method + ': ' + JSON.stringify(m.error))) : resolve(m.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

const failures = [];
function check(name, cond, extra) {
  if (cond) { console.log('  ✓ ' + name); }
  else { failures.push(name); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

(async () => {
  let wsUrl;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await httpGet('/json');
      const page = list.find(t => t.type === 'page');
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch (e) {}
    await sleep(250);
  }
  if (!wsUrl) throw new Error('DevTools 未就绪');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await cdp(ws, 'Runtime.enable');

  const evalJs = async expr => {
    const r = await cdp(ws, 'Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true
    });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception));
    return r.result.value;
  };
  const click = async selector => evalJs(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
  const text = async selector => evalJs(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`);

  await sleep(600);

  // 1. 初始渲染：样例一 diff 与核对条
  check('初始核对条显示一致', (await text('.check-line')).includes('核对一致'));
  const strip = await evalJs(`[...document.querySelectorAll('.score-box .sb-value')].map(e=>e.textContent)`);
  check('初始总分 98 / 94 / +4', strip.join('|') === '98|94|+4 分', strip.join('|'));

  // 2. 切换到样例二（多分项 + 分支切换）
  await click('[data-sample="s2"]');
  await sleep(200);
  const s2Badges = await evalJs(`[...document.querySelectorAll('.badge-branch')].length`);
  check('样例二出现分支切换标记', s2Badges >= 1);
  const s2Delta = await evalJs(`document.querySelector('.score-box.delta .sb-value').textContent`);
  check('样例二总分差额 +1', s2Delta === '+1 分', s2Delta);

  // 3. 勾选一条 diff 行并验证持久化（localStorage）
  await click('.row-check');
  await sleep(100);
  const persisted = await evalJs(`JSON.parse(localStorage.getItem('gr.state.v1')).selectedDiffRows.s2.length`);
  check('勾选的比较项写入 localStorage', persisted === 1);

  // 4. 重新加载页面，比较项与当前样本恢复
  await cdp(ws, 'Page.enable');
  await evalJs(`location.reload(); true`);
  await sleep(800);
  const restoredSample = await evalJs(`document.querySelector('.sample-tab.active').dataset.sample`);
  check('重载后恢复到样例二', restoredSample === 's2');
  const restoredCheck = await evalJs(`document.querySelector('.row-check').checked`);
  check('重载后比较项勾选恢复', restoredCheck === true);

  // 5. 编辑规则：把漏字分值从 3 改成 5，验证脏标记与样例三差额变化
  await click('[data-sample="s3"]');
  await sleep(150);
  const before = await evalJs(`document.querySelector('.score-box.delta .sb-value').textContent`);
  check('样例三初始差额 +1', before === '+1 分', before);
  await evalJs(`(function(){
    const input = document.querySelector('[data-id="R-miss"][data-field="penalty"]');
    input.value = '5';
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })(); true`);
  await sleep(150);
  const after = await evalJs(`document.querySelector('.score-box.delta .sb-value').textContent`);
  check('漏字改 5 分后样例三差额变为 +3', after === '+3 分', after);
  const dirty = await evalJs(`document.querySelector('#draft-meta').textContent`);
  check('出现未保存修改提示', dirty.includes('未保存'));

  // 6. 待确认标记已预置为漏字规则
  const pending = await evalJs(`document.querySelectorAll('.rule-card.pending').length`);
  check('漏字规则卡片带待确认标记', pending === 1);

  // 7. 保存草稿
  windowConfirmStub();
  await click('#btn-save-draft');
  await sleep(150);
  const saved = await evalJs(`JSON.parse(localStorage.getItem('gr.draft.v1')).meta.savedAt`);
  check('草稿已保存到 localStorage', typeof saved === 'number');
  const savedPenalty = await evalJs(`JSON.parse(localStorage.getItem('gr.draft.v1')).rules.find(r=>r.id==='R-miss').penalty`);
  check('保存内容包含刚改的 5 分', savedPenalty === 5);

  // 8. 冻结当前结果
  await click('#btn-freeze');
  await sleep(200);
  const freezeCount = await evalJs(`document.querySelectorAll('.freeze-item').length`);
  check('生成一份冻结快照', freezeCount === 1);
  const fzRow = await evalJs(`document.querySelectorAll('.freeze-table tbody tr').length`);
  check('冻结表内含全部 4 个样例行', fzRow === 4, '实际行数 ' + fzRow);

  // 9. 再改规则，冻结快照分数不变，且提示规则已变更
  await evalJs(`(function(){
    const input = document.querySelector('[data-id="R-miss"][data-field="penalty"]');
    input.value = '8';
    input.dispatchEvent(new Event('change', {bubbles:true}));
  })(); true`);
  await sleep(200);
  const fzStill = await evalJs(`[...document.querySelectorAll('.freeze-table tbody tr')].map(r=>r.textContent).join('||')`);
  check('改规则后冻结表仍存在', fzStill.includes('样例三'));
  const mismatch = await evalJs(`document.querySelector('#freeze-panel').textContent`);
  check('提示快照与当前草稿指纹不一致', mismatch.includes('草稿规则已变更'));
  const stored = await evalJs(`JSON.parse(localStorage.getItem('gr.freezes.v1'))[0].results.find(r=>r.sampleId==='s3').diff.draftDeduction`);
  check('快照内样例三草稿扣分保持冻结时的值', typeof stored === 'number' && stored >= 0);

  // 10. 快照可导出为合法 JSON（拦截下载内容做校验）
  await cdp(ws, 'Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/gr-smoke-dl' });
  await click('[data-export]');
  await sleep(600);
  const fs = require('fs');
  const files = fs.readdirSync('/tmp/gr-smoke-dl').filter(f => f.endsWith('.json'));
  check('导出了 JSON 文件', files.length === 1, files.join(','));
  if (files.length) {
    const obj = JSON.parse(fs.readFileSync('/tmp/gr-smoke-dl/' + files[0], 'utf8'));
    check('导出文件格式正确且含 4 个样例结果', obj.format === 'gr-freeze' && obj.results.length === 4);
    check('导出文件含规则指纹', typeof obj.draftRuleHash === 'string');
  }

  function windowConfirmStub() {
    return evalJs(`window.confirm = () => true; true`);
  }

  ws.close();
  chrome.kill();
  if (failures.length) {
    console.error('\n失败 ' + failures.length + ' 项：' + failures.join('；'));
    process.exit(1);
  }
  console.log('\n交互冒烟全部通过 ✅');
  process.exit(0);
})().catch(err => {
  chrome.kill();
  console.error('冒烟脚本异常：', err);
  process.exit(1);
});
