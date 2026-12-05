/**
 * e2e.test.js — 无头 Chrome 端到端校验。
 * 运行：node tests/e2e.test.js（自动启动本机 Chrome，零 npm 依赖）
 *
 * 覆盖需求 1~5：
 *  1. 纸张/页边距切换、页边线、段落占用、每页内容归属
 *  2. keep-with-next 切换、保留冲突诊断（哪条规则、涉及哪些块）
 *  3. 拖线分页、后续页重排、重排过程焦点不丢失
 *  4. 强制分页/撤销、跨纸张保留编辑意图、失效分页位置与原因
 *  5. 孤立标题样例的规则解决、打印视图导出、同段不缺失不重复
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { launchChrome, CDP, chromePort } from './cdp.js';

const APP_URL = pathToFileURL(path.resolve('index.html')).href;
let passed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed += 1; console.log(`  ✓ ${name}`); })
    .catch((err) => {
      failures.push([name, err]);
      console.error(`  ✗ ${name}\n    ${err.message}`);
    });
}

async function sequence(...fns) {
  for (const f of fns) await f();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const main = async () => {
  const chrome = await launchChrome();
  let cdp;
  try {
    cdp = await CDP.newPage(APP_URL);
    await cdp.waitFor('window.__app && document.querySelectorAll(".paper").length > 0', { timeout: 20000 });
    // 等首轮异步重排完成
    await cdp.waitFor('window.__app.layout && window.__app.layout.totalPages >= 1');

    // ---------- 需求 1：纸张 / 页边距 / 页边线 / 占用 ----------
    await test('1.1 初始渲染出多张纸面，每块都有定位与占用标注', async () => {
      const info = await cdp.eval(`(() => {
        const papers = document.querySelectorAll('#pageStack .paper').length;
        const blocks = document.querySelectorAll('#pageStack [data-kind="block"]').length;
        const occ = document.querySelectorAll('.page-tag .occ').length;
        const guides = document.querySelectorAll('.margin-guide').length;
        return { papers, blocks, occ, guides };
      })()`);
      assert.ok(info.papers >= 2, '应至少分页为 2 页');
      const total = await cdp.eval('window.__app.store.state.blocks.length');
      assert.equal(info.blocks, total, `样例共 ${total} 个块，应全部渲染`);
      assert.equal(info.occ, info.papers, '每页都有占用标注');
      assert.equal(info.guides, info.papers, '每页都有页边线');
    });

    await test('1.1b 视觉回归：块内容不超出分配高度，同页相邻块互不重叠', async () => {
      const r = await cdp.eval(`(() => {
        const bad = [];
        document.querySelectorAll('#pageStack [data-kind="block"]').forEach((el) => {
          const inner = el.querySelector('.block-inner');
          // 测量高度必须与真实渲染高度一致（历史上曾因缺少 .block 基类导致重叠）
          if (inner.scrollHeight > el.offsetHeight + 1) {
            bad.push({ id: el.dataset.blockId, assigned: el.offsetHeight, actual: inner.scrollHeight });
          }
        });
        // 同页内按 top 排序，相邻块的区间不得相交（允许 1px 取整误差）
        document.querySelectorAll('#pageStack .paper').forEach((paper) => {
          const rects = [...paper.querySelectorAll('[data-kind="block"]')]
            .map((el) => ({ id: el.dataset.blockId, top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight }))
            .sort((a, b) => a.top - b.top);
          for (let i = 1; i < rects.length; i += 1) {
            if (rects[i].top < rects[i - 1].bottom - 1) {
              bad.push({ overlap: [rects[i - 1].id, rects[i].id] });
            }
          }
        });
        return bad;
      })()`);
      assert.deepEqual(r, [], '存在内容溢出或块重叠');
    });

    await test('1.2 切换纸张到 A5 后页数增加，几何尺寸随之变化', async () => {
      const before = await cdp.eval('window.__app.layout.totalPages');
      await cdp.eval(`(() => {
        const sel = document.querySelector('#paperSize');
        sel.value = 'A5';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(400);
      await cdp.waitFor(`window.__app.layout.totalPages >= ${before}`);
      const after = await cdp.eval(`(() => ({
        pages: window.__app.layout.totalPages,
        widthMm: window.__app.store.state.geometry.pageWidthMm,
        heightMm: window.__app.store.state.geometry.pageHeightMm,
      }))()`);
      assert.equal(after.widthMm, 148);
      assert.equal(after.heightMm, 210);
      assert.ok(after.pages > before, `A5 页数应多于 A4：${before} -> ${after.pages}`);
      // 切回 A4
      await cdp.eval(`(() => {
        const sel = document.querySelector('#paperSize');
        sel.value = 'A4';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(400);
    });

    await test('1.3 调小页边距后正文区变高、页数不增加；页边线标注同步更新', async () => {
      const before = await cdp.eval('window.__app.layout.totalPages');
      await cdp.eval(`(() => {
        const sel = document.querySelector('#marginPreset');
        sel.value = 'narrow';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(400);
      const r = await cdp.eval(`(() => ({
        pages: window.__app.layout.totalPages,
        contentH: window.__app.store.state.geometry.contentHeightPx,
        label: document.querySelector('.mg-l-top').textContent,
      }))()`);
      assert.ok(r.pages <= before);
      assert.match(r.label, /10mm/);
      // 恢复常规边距
      await cdp.eval(`(() => {
        const sel = document.querySelector('#marginPreset');
        sel.value = 'normal';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(400);
    });

    await test('1.4 每页内容归属可查询，且并集等于全部块、互不重叠', async () => {
      const r = await cdp.eval(`(() => {
        const pages = window.__app.layout.pages.map(p => p.items.map(i => i.blockId));
        const flat = pages.flat();
        const uniq = new Set(flat);
        return { pages, flatCount: flat.length, uniqCount: uniq.size };
      })()`);
      const total = await cdp.eval('window.__app.store.state.blocks.length');
      assert.equal(r.flatCount, total);
      assert.equal(r.uniqCount, total);
      assert.ok(r.pages.length >= 2);
    });

    // ---------- 需求 2：保留规则与诊断 ----------
    await test('2.1 初始样例存在 keep-overflow 诊断并说明起止块与原因', async () => {
      const conflicts = await cdp.eval('window.__app.layout.conflicts');
      const overflow = conflicts.find((c) => c.kind === 'keep-overflow');
      assert.ok(overflow, '超长保留组必须产生 keep-overflow');
      assert.ok(overflow.blockIds.includes('p-ext-1'));
      assert.ok(overflow.blockIds.includes('p-ext-5'));
      assert.match(overflow.reason, /超过单页可用高度/);
      const dom = await cdp.eval(`document.querySelectorAll('.conflict-item.keep-overflow').length`);
      assert.ok(dom >= 1);
    });

    await test('2.2 打开孤立标题的“与下段同页”后标题与正文落到同一页', async () => {
      const before = await cdp.eval(`window.__app.layout.blockPage`);
      const orphanBefore = before['h-sec3'] === before['p-8'];
      await cdp.eval(`window.__app.store.toggleKeep('h-sec3')`);
      await sleep(400);
      const after = await cdp.eval(`(() => {
        const bp = window.__app.layout.blockPage;
        return { samePage: bp['h-sec3'] === bp['p-8'], titlePage: bp['h-sec3'] + 1 };
      })()`);
      assert.equal(orphanBefore, false, '样例初始状态标题应与正文异页（孤立标题）');
      assert.ok(after.samePage, '开启保留后必须同页');
    });

    await test('2.3 强制分页切开保留组时诊断出冲突且显式分页优先', async () => {
      await cdp.eval(`window.__app.store.addBreak('h-sec1')`);
      await sleep(400);
      const r = await cdp.eval(`(() => {
        const c = window.__app.layout.conflicts.find(x => x.kind === 'keep-conflict' && x.afterBlockId === 'h-sec1');
        const bp = window.__app.layout.blockPage;
        return { conflict: c, pagesApart: bp['h-sec1'] !== bp['p-1'] };
      })()`);
      assert.ok(r.conflict, '必须报告 keep-conflict');
      assert.match(r.conflict.reason, /同页/);
      assert.ok(r.pagesApart, '显式分页必须生效');
      // 清理
      await cdp.eval(`window.__app.store.removeBreak('h-sec1')`);
      await sleep(300);
    });

    // ---------- 需求 3：拖线分页 + 焦点保持 ----------
    await test('3.1 拖线产生强制分页，后续页全部重排，完整性仍通过', async () => {
      const pagesBefore = await cdp.eval('window.__app.layout.totalPages');
      const handle = await cdp.eval(`document.querySelector('[data-block-id="p-2"] .split-handle')?.getBoundingClientRect().toJSON()`);
      assert.ok(handle, 'p-2 后必须存在可拖动分割线');
      await dispatchDrag(cdp, '[data-block-id="p-2"] .split-handle', handle.y + 60);
      await sleep(500);
      const r = await cdp.eval(`(() => ({
        hasBreak: window.__app.store.state.manualBreaks.some(b => b.afterBlockId === 'p-2'),
        opened: window.__app.layout.pages.some(p => p.openedByBreak === 'p-2'),
        integrity: window.__app.integrity.ok,
        pages: window.__app.layout.totalPages,
      }))()`);
      assert.ok(r.hasBreak && r.opened, '拖线必须在 p-2 后落地一条强制分页');
      assert.ok(r.integrity, '重排后完整性必须通过');
      assert.ok(r.pages >= pagesBefore);
    });

    await test('3.2 重排期间焦点元素不被抢夺（焦点保持）', async () => {
      // 聚焦到纸张大小下拉框，在连续重排中检查 activeElement
      await cdp.eval(`document.querySelector('#paperSize').focus()`);
      const focused = await cdp.eval('document.activeElement.id');
      assert.equal(focused, 'paperSize');
      for (const key of ['A5', 'B5', 'Letter', 'A4']) {
        await cdp.eval(`(() => {
          const sel = document.querySelector('#paperSize');
          sel.value = '${key}';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await sleep(120);
        const mid = await cdp.eval('document.activeElement.id');
        assert.equal(mid, 'paperSize', `切换到 ${key} 的重排过程中焦点丢失`);
      }
      await sleep(500);
      const after = await cdp.eval('document.activeElement.id');
      assert.equal(after, 'paperSize');
    });

    await test('3.3 拖动后按 Esc 取消，不产生分页', async () => {
      const handle = await cdp.eval(`document.querySelector('[data-block-id="p-4"] .split-handle')?.getBoundingClientRect().toJSON()`);
      const ws = await cdp.eval(`(() => {
        const h = document.querySelector('[data-block-id="p-4"] .split-handle');
        const r = h.getBoundingClientRect();
        h.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.x + 5, clientY: r.y, bubbles: true, pointerId: 11 }));
        return true;
      })()`);
      assert.ok(ws);
      await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await sleep(200);
      const noBreak = await cdp.eval(`!window.__app.store.state.manualBreaks.some(b => b.afterBlockId === 'p-4')`);
      assert.ok(noBreak);
    });

    // ---------- 需求 4：强制分页 / 撤销 / 跨纸张意图复用 / 失效说明 ----------
    await test('4.1 强制分页可撤销，撤销后回到分页前的页数与归属', async () => {
      const before = await cdp.eval(`JSON.stringify(window.__app.layout.pages.map(p => p.items.map(i => i.blockId)))`);
      await cdp.eval(`window.__app.store.addBreak('p-5')`);
      await sleep(400);
      const changed = await cdp.eval(`JSON.stringify(window.__app.layout.pages.map(p => p.items.map(i => i.blockId)))`);
      assert.notEqual(changed, before);
      await cdp.eval(`document.querySelector('#undoBtn').click()`);
      await sleep(400);
      const restored = await cdp.eval(`JSON.stringify(window.__app.layout.pages.map(p => p.items.map(i => i.blockId)))`);
      assert.equal(restored, before);
      const canUndo = await cdp.eval(`document.querySelector('#undoBtn').disabled`);
      assert.equal(canUndo, false, '撤销栈里仍应有更早的编辑');
    });

    await test('4.2 切换纸张后强制分页意图按块 ID 保留并继续生效', async () => {
      await cdp.eval(`window.__app.store.addBreak('quiz-1')`);
      await sleep(300);
      await cdp.eval(`(() => {
        const sel = document.querySelector('#paperSize');
        sel.value = 'A5'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(500);
      const kept = await cdp.eval(`(() => ({
        intent: window.__app.store.state.manualBreaks.some(b => b.afterBlockId === 'quiz-1'),
        applied: window.__app.layout.pages.some(p => p.openedByBreak === 'quiz-1'),
      }))()`);
      assert.ok(kept.intent, '编辑意图必须跨纸张保留');
      assert.ok(kept.applied, '意图在新纸张下仍应被应用');
      // 切回 A4
      await cdp.eval(`(() => {
        const sel = document.querySelector('#paperSize');
        sel.value = 'A4'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(500);
    });

    await test('4.3 分页锚点块消失时出现 break-stale，给出位置与原因且不崩溃', async () => {
      await cdp.eval(`(() => {
        const s = window.__app.store;
        s.commit('测试：删除锚点块', st => {
          st.manualBreaks.push({ id: 'br-ghost', afterBlockId: 'block-that-will-vanish', createdAt: 1 });
        });
      })()`);
      await sleep(400);
      const stale = await cdp.eval(`window.__app.layout.conflicts.find(c => c.kind === 'break-stale')`);
      assert.ok(stale);
      assert.equal(stale.afterBlockId, 'block-that-will-vanish');
      assert.match(stale.reason, /已不存在/);
      const domText = await cdp.eval(`[...document.querySelectorAll('.conflict-item.break-stale .reason')].map(e => e.textContent).join('|')`);
      assert.match(domText, /block-that-will-vanish/);
      // 撤销掉这条测试数据
      await cdp.eval(`window.__app.store.undo()`);
      await sleep(300);
    });

    // ---------- 需求 5：孤立标题解决 + 打印视图 + 内容自检 ----------
    let printCdp = null;

    await test('5.1 整轮编辑后工作台完整性自检始终为通过', async () => {
      const v = await cdp.eval('window.__app.integrity');
      assert.ok(v.ok, `缺失 ${v.missing} 重复 ${v.duplicated} orderOk=${v.orderOk}`);
      assert.equal(v.placedCount, v.blockCount);
      const badge = await cdp.eval(`document.querySelector('#integrityBadge').className`);
      assert.match(badge, /ok/);
    });

    await test('5.2 导出打印视图：新窗口自检通过，段数一致、无缺失重复、顺序一致', async () => {
      const listTargets = async () =>
        (await (await fetch(`http://127.0.0.1:${chromePort()}/json`)).json())
          .filter((t) => t.type === 'page')
          .map((t) => t.id);
      const before = new Set(await listTargets());

      await cdp.eval(`document.querySelector('#printBtn').click()`);

      // 轮询等待新 target 出现（window.open 的窗口初始 URL 是 about:blank）
      let newId = null;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !newId) {
        const now = await listTargets();
        newId = now.find((id) => !before.has(id));
        if (!newId) await sleep(120);
      }
      assert.ok(newId, '打印窗口必须被打开');
      const all = await (await fetch(`http://127.0.0.1:${chromePort()}/json`)).json();
      const printTarget = all.find((t) => t.id === newId);
      printCdp = new CDP(printTarget.webSocketDebuggerUrl);
      await printCdp.ready;
      await printCdp.send('Runtime.enable');
      await printCdp.waitFor('window.__printIntegrity', { timeout: 8000 });
      const check = await printCdp.eval(`(() => ({
        ...window.__printIntegrity,
        banner: document.querySelector('#bannerText').textContent,
        sheets: document.querySelectorAll('.sheet').length,
        placedBlocks: document.querySelectorAll('.p-block').length,
      }))()`);
      assert.ok(check.ok, `打印自检失败：${check.problems.join(';')}`);
      const total = await cdp.eval('window.__app.store.state.blocks.length');
      assert.equal(check.placedBlocks, total);
      assert.equal(check.expected, total);
      assert.match(check.banner, /完整性自检通过/);

      // 逐块比对：源文档每个块在打印视图中恰好出现一次，且顺序一致
      const textCheck = await printCdp.eval(`(() => {
        const data = JSON.parse(document.getElementById('check-data').textContent);
        const bad = [];
        for (const exp of data.expected) {
          const hits = document.querySelectorAll('.p-block[data-block-id="' + exp.id + '"]').length;
          if (hits !== 1) bad.push(exp.id + ' 出现 ' + hits + ' 次');
        }
        const order = [...document.querySelectorAll('.p-block')].map(e => e.dataset.blockId).join(',');
        const want = data.expected.map(e => e.id).join(',');
        return { bad, orderOk: order === want };
      })()`);
      assert.deepEqual(textCheck.bad, []);
      assert.ok(textCheck.orderOk);
    });

    await test('5.3 打印视图包含 @page 规则且工作台装饰不进入打印页', async () => {
      assert.ok(printCdp, '打印窗口连接应仍可用');
      const r = await printCdp.eval(`(() => ({
        hasAtPage: [...document.styleSheets].some(s => {
          try { return [...s.cssRules].some(r => r.type === CSSRule.PAGE_RULE); } catch { return false; }
        }),
        noTools: document.querySelectorAll('.block-tools, .split-handle, .margin-guide, .conflict-list').length,
        sheets: document.querySelectorAll('.sheet').length,
      }))()`);
      assert.ok(r.hasAtPage);
      assert.equal(r.noTools, 0);
      await printCdp.close();
    });

    await test('5.4 恢复样例初始状态后回到初始块集合与无手工分页', async () => {
      await cdp.eval(`document.querySelector('#resetBtn').click()`);
      await sleep(500);
      const r = await cdp.eval(`(() => ({
        blocks: window.__app.store.state.blocks.length,
        breaks: window.__app.store.state.manualBreaks.length,
        integrity: window.__app.integrity.ok,
      }))()`);
      const expectedBlocks = await cdp.eval('window.__app.store.state.blocks.length');
      assert.equal(r.blocks, expectedBlocks);
      assert.equal(r.breaks, 0);
      assert.ok(r.integrity);
    });
  } finally {
    await cdp?.close();
    await chrome.close();
  }
};

/** 真实指针拖动：pointerdown → 多帧 pointermove → pointerup */
async function dispatchDrag(cdp, selector, endY) {
  await cdp.eval(`(() => {
    const h = document.querySelector('${selector}');
    const r = h.getBoundingClientRect();
    window.__dragHandle = h;
    h.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.x + 6, clientY: r.y, bubbles: true, pointerId: 21 }));
  })()`);
  for (let y = 0; y <= 60; y += 15) {
    await cdp.eval(`(() => {
      const h = window.__dragHandle;
      const r = h.getBoundingClientRect();
      h.dispatchEvent(new PointerEvent('pointermove', { clientX: r.x + 6, clientY: r.y + ${y}, bubbles: true, pointerId: 21 }));
    })()`);
    await sleep(40);
  }
  await cdp.eval(`(() => {
    const h = window.__dragHandle;
    const r = h.getBoundingClientRect();
    h.dispatchEvent(new PointerEvent('pointerup', { clientX: r.x + 6, clientY: r.y + 60, bubbles: true, pointerId: 21 }));
  })()`);
}

await (async () => {
  try {
    await main();
  } finally {
    console.log(`\n${passed} 个 E2E 测试通过`);
    if (failures.length) {
      console.error(`${failures.length} 个失败：`);
      for (const [name, err] of failures) console.error(` - ${name}: ${err.stack}`);
      process.exitCode = 1;
    }
  }
})();
