/**
 * 真实浏览器端到端核对（Playwright，复用本机缓存的 Chromium，不联网下载）。
 * 前置：先 `npm run dev`（默认占用 5199 端口，见下 URL）。
 * 运行：npm run e2e
 */
import { chromium } from 'playwright';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

function findChromium() {
  const base = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium-')).sort();
  for (const dir of dirs.reverse()) {
    const candidate = path.join(
      base,
      dir,
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到缓存的 Chromium');
}

const URL = 'http://localhost:5199/';
let passed = 0;
const failures = [];

function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name} ${extra}`);
  }
}

const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(String(err)));

try {
  await page.goto(URL, { waitUntil: 'networkidle' });

  // ---------- 场景 1：默认载入 1 ÷ 28 ----------
  console.log('场景 1：1 ÷ 28 默认载入与逐步核对');
  await page.waitForSelector('.long-division .ld-grid');
  const metaText = await page.locator('.problem-meta').innerText();
  check('题面显示 1 ÷ 28', metaText.includes('1 ÷ 28'));
  check('整数化后仍为 1 ÷ 28', metaText.includes('同步移动小数点后') && metaText.includes('1 ÷ 28'));

  // 图例包含“原题数字”和“添的 0”
  const legend = await page.locator('.legend').innerText();
  check('图例区分原题数字与添的 0', legend.includes('原题数字') && legend.includes('添的 0'));

  // 第一步来源区：移下数字 1、原题数字
  const firstSrc = await page.locator('.step-card').first().innerText();
  check('第 1 步移下数字为 1 且标为原题数字', firstSrc.includes('移下来的数字') && firstSrc.includes('1') && firstSrc.includes('原题数字'));

  // 走到第 3 步并核对添零标记（1÷28：k=1 起就是添的 0）
  await page.getByRole('button', { name: '下一步 →' }).click();
  await page.getByRole('button', { name: '下一步 →' }).click();
  const cards = page.locator('.step-card');
  check('揭示到 3 张步骤卡', (await cards.count()) === 3);
  const secondCard = cards.nth(1);
  const secondText = await secondCard.innerText();
  check('第 2 步移下的是“添的 0”', secondText.includes('添的 0'));

  // 在第 1 步故意答错商位
  const firstInputs = cards.first().locator('input');
  await firstInputs.nth(0).fill('9'); // 商位应为 0
  await firstInputs.nth(1).fill('0');
  await firstInputs.nth(2).fill('1');
  const firstCardText = await cards.first().innerText();
  check('错误商位标红并给正确值', firstCardText.includes('应商 0'));

  // 定位误差
  await page.getByRole('button', { name: '定位误差从哪步开始' }).click();
  const banner = await page.locator('.status-banner.error').innerText();
  check('误差定位指向第 1 步商位', banner.includes('第 1 步') && banner.includes('商位'));

  // 改对第 1 步
  await firstInputs.nth(0).fill('0');
  const corrected = await cards.first().innerText();
  check('改对后显示全部正确', corrected.includes('全部正确'));

  // ---------- 场景 2：stale 依赖标记 ----------
  console.log('场景 2：修改较早一步，后续依赖项标 stale 且内容保留');
  // 先在第 2、3 步填写内容
  const c2 = cards.nth(1).locator('input');
  await c2.nth(0).fill('0');
  await c2.nth(1).fill('0');
  await c2.nth(2).fill('10');
  const c3 = cards.nth(2).locator('input');
  await c3.nth(0).fill('3');
  // 回头改第 1 步的余数
  await firstInputs.nth(2).fill('2'); // 原本对的 1 改成错的
  const staleCards = await page.locator('.step-card.stale').count();
  check('第 2、3 步被标为 stale', staleCards >= 2);
  const keptValue = await cards.nth(1).locator('input').nth(2).inputValue();
  check('被依赖的填项内容保留未清空', keptValue === '10');
  // 改回正确值
  await firstInputs.nth(2).fill('1');

  // ---------- 场景 3：退回再前进，结果一致 ----------
  console.log('场景 3：退回一步后再前进');
  const before = await page.locator('.ld-grid').innerText();
  await page.getByRole('button', { name: '← 退回一步' }).click();
  check('退回后步骤卡减少为 2', (await cards.count()) === 2);
  const keptAfterUndo = await page.locator('.step-card').first().locator('input').nth(2).inputValue();
  check('退回不清答案', keptAfterUndo === '1');
  await page.getByRole('button', { name: '下一步 →' }).click();
  const after = await page.locator('.ld-grid').innerText();
  check('再前进竖式结果一致', before === after);

  // ---------- 场景 4：循环提示 ----------
  console.log('场景 4：循环检测提示');
  // 一直点到循环节出现（1÷28 循环起点 k=3，约第 10 步确认）
  for (let i = 0; i < 10; i++) {
    const btn = page.getByRole('button', { name: '下一步 →' });
    if (await btn.isDisabled()) break;
    await btn.click();
  }
  const cycleBanner = page.locator('.status-banner.cycle');
  check('出现循环提示横幅', (await cycleBanner.count()) === 1);
  if (await cycleBanner.count()) {
    const t = await cycleBanner.innerText();
    check('循环提示包含起点与循环节 571428', t.includes('571428') && t.includes('小数点后第 3 位'));
  }
  await page.screenshot({ path: 'e2e/shots/one-over-28-cycle.png', fullPage: true });

  // ---------- 场景 5：1.20 ÷ 0.30 尾零与除尽补零 ----------
  console.log('场景 5：1.20 ÷ 0.30 尾零、除尽、停住/补零');
  await page.getByRole('button', { name: /1\.20 ÷ 0\.30/ }).click();
  await page.waitForSelector('.step-card');
  const meta2 = await page.locator('.problem-meta').innerText();
  check('原题 1.20 与 0.30 原样显示（尾零保留）', meta2.includes('1.20 ÷ 0.30'));
  check('同步移位后为 120 ÷ 30', meta2.includes('120 ÷ 30'));

  // 走到除尽（3 步）
  await page.getByRole('button', { name: '下一步 →' }).click();
  await page.getByRole('button', { name: '下一步 →' }).click();
  const cardsNow = page.locator('.step-card');
  const third = cardsNow.nth(2);
  const thirdText = await third.innerText();
  check('第 3 步移下原题尾零 0（非添的 0）', thirdText.includes('移下来的数字') && thirdText.includes('原题数字'));

  // 除尽后“下一步”默认停住（禁用），出现“继续添 0”按钮
  const nextDisabled = await page.getByRole('button', { name: '下一步 →' }).isDisabled();
  check('除尽后默认停住：下一步禁用', nextDisabled);
  const appendBtn = page.getByRole('button', { name: /继续添 0/ });
  check('出现“继续添 0 对照”按钮', (await appendBtn.count()) === 1);

  // 点继续添零，再前进
  await appendBtn.click();
  const nextEnabled = await page.getByRole('button', { name: '下一步 →' }).isEnabled();
  check('继续添零后下一步可用', nextEnabled);
  await page.getByRole('button', { name: '下一步 →' }).click();
  const appendedCard = page.locator('.step-card').nth(3);
  const appendedText = await appendedCard.innerText();
  check('第 4 步明确是“添的 0 + 除尽后补零”', appendedText.includes('添的 0') && appendedText.includes('除尽后补零'));
  await page.screenshot({ path: 'e2e/shots/decimal-trailing-zero.png', fullPage: true });

  // ---------- 场景 6：负数自定义题 ----------
  console.log('场景 6：负数题目');
  await page.fill('#dividend', '-1');
  await page.fill('#divisor', '8');
  await page.getByRole('button', { name: '开始练习' }).click();
  await page.waitForSelector('.step-card');
  const negMeta = await page.locator('.problem-meta').innerText();
  check('负数题显示符号说明', negMeta.includes('负数') || negMeta.includes('负号'));

  // ---------- 场景 7：非法输入与位数限制 ----------
  console.log('场景 7：非法输入被拦截');
  await page.fill('#dividend', '1');
  await page.fill('#divisor', '0');
  await page.getByRole('button', { name: '开始练习' }).click();
  const errBox = await page.locator('.form-error').innerText();
  check('除零给出错误提示', errBox.includes('除数不能为 0'));

  await page.fill('#divisor', '1.2.3');
  await page.getByRole('button', { name: '开始练习' }).click();
  const errBox2 = await page.locator('.form-error').innerText();
  check('非法小数格式被拦截', errBox2.length > 0);

  // ---------- 控制台无报错 ----------
  check('浏览器控制台无错误', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  failures.push('脚本异常: ' + (err && err.message ? err.message : String(err)));
  console.error(err);
} finally {
  await browser.close();
}

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`);
if (failures.length) {
  console.log('失败项：\n - ' + failures.join('\n - '));
  process.exit(1);
}
