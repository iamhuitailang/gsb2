/**
 * 界面冒烟测试：在 jsdom 里加载校样页，走一遍主要交互。
 * 运行：node scripts/smoke.mjs（需先 npm run build）
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost/' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;

let failures = 0;
const check = (name, cond) => {
  if (!cond) failures += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
};

await import('../dist/app.js');

const $ = (s) => dom.window.document.querySelector(s);
const $$ = (s) => [...dom.window.document.querySelectorAll(s)];

// 初始渲染：示范教案、双栏、有纸面有报表
check('工具栏已生成', $$('#controls select').length >= 3);
check('纸面有栏', $$('#paperArea .column').length >= 1);
check('纸面有块', $$('#paperArea .blk').length >= 5);
check('有手工留白且与自动补齐可分辨',
  $$('#paperArea .blk-space.manual').length >= 1 && $$('#paperArea .blk-space.auto').length >= 1);
check('分配报表有行', $$('#report table.alloc tr.space-row').length >= 1);
check('无冲突时显示通过', $('#conflicts').textContent.includes('无冲突'));

// 改字级到 18pt：应出现跨栏续接标记
const fontRange = $$('#controls input[type=range]')[0];
fontRange.value = '18';
fontRange.dispatchEvent(new dom.window.Event('input'));
check('18pt 出现续接标记（可点回）', $$('#paperArea .cont.to').length >= 1);

// 点选一段留白 → 编辑器出现 min/理想/max
const space = $('#paperArea .blk-space.manual');
space.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
check('选中留白后编辑器出现', $('#editor').textContent.includes('min'));
check('编辑器有组名输入', $('#editor input[type=text]') !== null);

// 锁定一块到当前位置 → 出现「已固定」标记
const lockBtn = $$('#editor button')[0];
lockBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
check('锁定后纸面有已固定标记', $$('#paperArea .blk.locked').length >= 1);

// 切到 100 格小样：留白① 应分得 6 格、留白② 4 格
const docSel = $('#controls select');
docSel.value = 'sample';
docSel.dispatchEvent(new dom.window.Event('change'));
const sampleText = $('#paperArea').textContent;
check('小样留白① 分得 6 格', sampleText.includes('分得 6 格'));
check('小样留白② 分得 4 格', sampleText.includes('分得 4 格'));
check('小样手算提示在', $('#paperArea .sample-note') !== null);

// 打印核对：两种纸宽并列
const pc = $('#printCheck');
pc.checked = true;
pc.dispatchEvent(new dom.window.Event('change'));
check('打印核对输出两种纸宽', $$('#paperArea .sheet-head').length === 2);

console.log(failures === 0 ? '\n冒烟测试全部通过 ✅' : `\n${failures} 项不符 ❌`);
process.exit(failures === 0 ? 0 : 1);
