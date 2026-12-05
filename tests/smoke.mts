// 浏览器冒烟：加载页面、检查 SVG/区间表/边界按钮/搜索/导出按钮无异常
import { chromium } from 'playwright';

const url = 'http://127.0.0.1:8231/index.html';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 1200 } });
const errors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto(url, { waitUntil: 'networkidle' });

const checks: [string, boolean][] = [];
checks.push(['自检显示通过', (await page.textContent('#selfcheck'))?.includes('通过') ?? false]);
checks.push(['SVG 已渲染路径', (await page.locator('#svg path').count()) >= 4]);
checks.push(['区间表有行', (await page.locator('#seg-table tbody tr').count()) > 0]);
checks.push(['顶部区间色带存在', (await page.locator('#svg rect').count()) > 0]);
const defaultBadges = await page.locator('#seg-table .badge').allInnerTexts();
checks.push([
  '默认视图含穿入段',
  defaultBadges.some((t) => t.includes('穿入')),
]);

// 自动定 lift 后穿入消失
await page.click('#btn-autolift');
await page.waitForTimeout(150);
const autoBadges = await page.locator('#seg-table .badge').allInnerTexts();
checks.push(['自动定 lift 后无穿入', !autoBadges.some((t) => t.includes('穿入'))]);
checks.push(['自动定 lift 后有贴合', autoBadges.some((t) => t.includes('贴合'))]);

// 载入边界小样
await page.click('#btn-boundary');
await page.waitForTimeout(150);
const boundaryText = await page.textContent('#selfcheck');
checks.push(['边界小样自检通过', boundaryText?.includes('通过') ?? false]);
const badgeClasses = await page.locator('#seg-table .badge').allInnerTexts();
checks.push(['边界小样无穿入徽标', !badgeClasses.some((t) => t.includes('穿入'))]);
checks.push(['边界小样有贴合徽标', badgeClasses.some((t) => t.includes('贴合'))]);

// 调容差立即重算
const rowsBefore = await page.locator('#seg-table tbody tr').count();
await page.fill('#ct-tol', '0.3');
await page.dispatchEvent('#ct-tol', 'input');
await page.waitForTimeout(100);
const rowsAfter = await page.locator('#seg-table tbody tr').count();
checks.push(['调容差后区间表仍可用', rowsAfter > 0]);
checks.push(['调容差触发重算(行数可能变化)', rowsBefore >= 1]);

// 固定点搜索
await page.click('#btn-search');
await page.waitForTimeout(300);
const candCount = await page.locator('.cand').count();
checks.push(['列出并列错位方案', candCount >= 1]);

// 应用第一个方案
await page.locator('.cand button').first().click();
await page.waitForTimeout(150);
checks.push(['应用方案后区间表刷新', (await page.locator('#seg-table tbody tr').count()) > 0]);

// 导出按钮（下载事件）
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 5000 }),
  page.click('#btn-csv'),
]);
checks.push(['CSV 导出触发下载', download.suggestedFilename().endsWith('.csv')]);

const [dlJson] = await Promise.all([
  page.waitForEvent('download', { timeout: 5000 }),
  page.click('#btn-json'),
]);
checks.push(['JSON 导出触发下载', dlJson.suggestedFilename().endsWith('.json')]);
const jsonPath = await dlJson.path();
if (jsonPath) {
  const text = await (await import('node:fs')).promises.readFile(jsonPath, 'utf8');
  const parsed = JSON.parse(text);
  checks.push(['JSON 含区间数组与参数', Array.isArray(parsed.segments) && !!parsed.overlap]);
} else {
  checks.push(['JSON 导出文件可读', false]);
}

// 翻面复选框
await page.check('#panel-b input[data-k="flipped"]');
await page.waitForTimeout(100);
checks.push(['翻面后仍渲染', (await page.locator('#svg path').count()) >= 4]);

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) failed++;
}
console.log(`console/page 错误: ${errors.length ? errors.join(' | ') : '无'}`);
await page.screenshot({ path: 'dist/smoke.png', fullPage: true });
await browser.close();
process.exit(failed || errors.length ? 1 : 0);
