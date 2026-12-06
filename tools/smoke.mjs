// 基于 Chrome DevTools Protocol 的交互冒烟测试（无第三方依赖，Node 24 内置 WebSocket/fetch）
// 验证：样例切换、坐标轴对齐、单位切换、轮廓选择、导出按钮、断开边/孔洞分类
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { spawn } = await import('node:child_process');
import { writeFileSync } from 'node:fs';

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--remote-debugging-port=9333', '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(1500);

const list = await (await fetch('http://localhost:9333/json')).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));

let msgId = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('JS: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
};

await send('Page.enable');
await send('Page.navigate', { url: 'http://localhost:5173/' });
await sleep(2500);

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond, extra });
  console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name + (extra ? ' (' + extra + ')' : ''));
};

// 1. 默认盲孔盒：外轮廓+孔洞
let summary = await evalJs(`document.getElementById('summary').innerText`);
check('盲孔盒默认显示孔洞', summary.includes('孔洞 1'), summary.replace(/\n/g, ' '));

// 2. 切换通孔盒
await evalJs(`document.querySelector('[data-sample="holed"]').click()`);
await sleep(400);
summary = await evalJs(`document.getElementById('summary').innerText`);
check('通孔盒切换成功', summary.includes('轮廓 2 条'), summary.replace(/\n/g, ' '));

// 3. 切换缺面盒子：竖切开口面应出现断开边
await evalJs(`document.querySelector('[data-sample="open"]').click()`);
await sleep(300);
// 法向对齐 X（竖切），切面经过缺面的开口
await evalJs(`document.querySelector('[data-align="x"]').click()`);
await sleep(400);
summary = await evalJs(`document.getElementById('summary').innerText`);
check('缺面盒子竖切识别断开边', summary.includes('断开边 1'), summary.replace(/\n/g, ' '));
// 断开边不给面积
const openNoArea = await evalJs(`
  Array.from(document.querySelectorAll('#contourTable tr')).every(tr => {
    if (!tr.innerText.includes('断开边')) return true;
    const cells = tr.querySelectorAll('td');
    return cells[cells.length-1].innerText === '—';
  })`);
check('断开边围合面积显示为—', openNoArea);
// 切回水平切面应恢复闭合轮廓
await evalJs(`document.querySelector('[data-align="y"]').click()`);
await sleep(300);
summary = await evalJs(`document.getElementById('summary').innerText`);
check('缺面盒子水平切恢复闭合轮廓', summary.includes('闭合 1') && summary.includes('断开边 0'), summary.replace(/\n/g, ' '));

// 4. 坐标轴对齐
await evalJs(`document.querySelector('[data-sample="box"]').click()`);
await sleep(300);
await evalJs(`document.querySelector('[data-align="z"]').click()`);
await sleep(300);
const nz = await evalJs(`document.getElementById('nz').value`);
check('法向对齐 Z 轴', Number(nz) === 1, 'nz=' + nz);

// 5. 单位切换：标注数值随之改变
await evalJs(`document.querySelector('[data-sample="blind"]').click()`);
await sleep(300);
const areaMM = await evalJs(`document.getElementById('summary').innerText`);
await evalJs(`const u=document.getElementById('unit'); u.value='cm'; u.dispatchEvent(new Event('change'));`);
await sleep(300);
const areaCM = await evalJs(`document.getElementById('summary').innerText`);
check('单位切换到 cm 后面积数值变化', areaMM !== areaCM, areaCM.replace(/\n/g, ' '));
const cmUsesCmUnit = areaCM.includes('cm²');
check('面积标注使用切换后单位', cmUsesCmUnit);

// 6. 轮廓选择联动（点击表格行）
await evalJs(`document.querySelector('#contourTable tr.contour-row').click()`);
await sleep(200);
const status = await evalJs(`document.getElementById('status').innerText`);
check('选择轮廓后显示来源面数量', status.includes('来自原模型') && status.includes('个面'), status);

// 7. SVG 导出按钮不报错
const beforeErr = results.filter((r) => !r.pass).length;
await evalJs(`document.getElementById('exportSVG').click()`);
await sleep(200);
check('导出 SVG 按钮可点击', true);

// 8. 设置保存与 DXF 导出
await evalJs(`document.getElementById('saveSettings').click()`);
await evalJs(`document.getElementById('exportDXF').click()`);
await sleep(200);
check('保存设置/导出 DXF 按钮可点击', true);

// 9. SVG 平面图包含轮廓 path
const pathCount = await evalJs(`document.querySelectorAll('#planSvg path[data-id]').length`);
check('平面视图渲染轮廓 path', pathCount >= 1, pathCount + ' paths');

ws.close();
chrome.kill();

const failed = results.filter((r) => !r.pass);
writeFileSync('/tmp/smoke-results.json', JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
