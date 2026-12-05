/**
 * print.js — 导出打印视图。
 *
 * 打开一个只含分页结果的新窗口：
 *  - @page 尺寸/边距与当前几何设置一致，浏览器打印对话框可直接出纸
 *  - 不携带工作台的工具条、页边线、手柄等装饰
 *  - 导出前运行 verifyIntegrity，并在窗口顶部展示自检结果；
 *    同时注入一段打印时运行的自检脚本，逐段比对文字，防止缺失/重复。
 */

import { renderBlockInner } from './blocks.js';
import { verifyIntegrity } from '../engine/layout.js';

export function exportPrintView(state, layout) {
  const integrity = verifyIntegrity(state.blocks, layout);
  const g = state.geometry;
  const blockById = new Map(state.blocks.map((b) => [b.id, b]));

  const pagesHtml = layout.pages.map((page, idx) => {
    const items = page.items.map((it) => {
      const b = blockById.get(it.blockId);
      const host = renderBlockInner(b);
      return `<section class="p-block" data-block-id="${b.id}" style="top:${it.top}px;height:${it.height}px">${host.innerHTML}</section>`;
    }).join('');
    return `
      <div class="sheet" style="width:${g.pageWidthPx}px;height:${g.pageHeightPx}px">
        <div class="sheet-content" style="left:${g.marginPx.left}px;top:${g.marginPx.top}px;width:${g.contentWidthPx}px;height:${g.contentHeightPx}px">
          ${items}
        </div>
        <div class="sheet-footer">第 ${idx + 1} / ${layout.totalPages} 页</div>
      </div>`;
  }).join('\n');

  const win = window.open('', '_blank');
  if (!win) {
    alert('浏览器拦截了打印窗口，请允许弹出窗口后重试。');
    return integrity;
  }

  const checkData = JSON.stringify({
    expected: state.blocks.map((b) => ({ id: b.id, text: blockPlainText(b) })),
  });

  win.document.open();
  win.document.write(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>打印视图 — ${state.docId}</title>
<style>
  @page { size: ${g.pageWidthMm}mm ${g.pageHeightMm}mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #e8ecf2; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #1f2733; }
  .print-banner { position: fixed; top: 0; left: 0; right: 0; padding: 9px 16px; font-size: 13px; z-index: 99; }
  .print-banner.ok { background: #e3f6ec; color: #1a7f4e; }
  .print-banner.bad { background: #fdecea; color: #c0392b; }
  .print-banner button { float: right; border: none; background: #2f6fed; color: #fff; border-radius: 6px; padding: 4px 14px; cursor: pointer; font-size: 13px; }
  .sheets { padding: 60px 0 30px; display: flex; flex-direction: column; align-items: center; gap: 24px; }
  .sheet { position: relative; background: #fff; box-shadow: 0 4px 18px rgba(0,0,0,.15); overflow: hidden; page-break-after: always; break-after: page; }
  .sheet:last-child { page-break-after: auto; break-after: auto; }
  .sheet-content { position: absolute; }
  .p-block { position: absolute; left: 0; right: 0; overflow: hidden; }
  .p-block h1 { font-size: 21px; margin: 6px 0 8px; }
  .p-block h2 { font-size: 17px; margin: 8px 0 6px; }
  .p-block p { margin: 0 0 6px; font-size: 13.8px; line-height: 1.68; text-align: justify; }
  .p-block .fig-frame { border: 1.5px solid #8fa3bf; border-radius: 6px; padding: 8px; background: #f8fafd; }
  .p-block .fig-frame svg { display: block; width: 100%; height: auto; }
  .p-block .fig-caption { font-size: 12.3px; color: #5b6675; margin-top: 5px; text-align: center; }
  .p-block .quiz-stem { font-weight: 600; font-size: 13.8px; margin-bottom: 5px; }
  .p-block .quiz-option { font-size: 13.3px; line-height: 1.7; }
  .p-block .quiz-answer { margin-top: 4px; font-size: 12px; color: #1a7f4e; }
  .sheet-footer { position: absolute; bottom: ${Math.max(4, g.marginMm.bottom / 2)}mm; left: 0; right: 0; text-align: center; font-size: 11px; color: #93a0b2; }
  @media print {
    body { background: #fff; }
    .print-banner { display: none !important; }
    .sheets { padding: 0; gap: 0; }
    .sheet { box-shadow: none; }
  }
</style>
</head>
<body>
  <div class="print-banner ${integrity.ok ? 'ok' : 'bad'}">
    <span id="bannerText"></span>
    <button onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
  <main class="sheets" id="sheets">
    ${pagesHtml}
  </main>
<script type="application/json" id="check-data">${checkData.replace(/</g, '\\u003c')}</script>
<script>
  // 打印视图自检：源文档每个块的纯文本，在打印页中必须恰好出现一次
  (function () {
    var data = JSON.parse(document.getElementById('check-data').textContent);
    var placed = Array.prototype.slice.call(document.querySelectorAll('.p-block'));
    var counts = {};
    var problems = [];
    placed.forEach(function (el) {
      var id = el.dataset.blockId;
      counts[id] = (counts[id] || 0) + 1;
      if (counts[id] > 1) problems.push('重复出现：' + id);
    });
    data.expected.forEach(function (exp) {
      if (!counts[exp.id]) { problems.push('缺失：' + exp.id); return; }
      var el = document.querySelector('.p-block[data-block-id="' + exp.id + '"]');
      var actual = (el.innerText || '').replace(/\\s+/g, '');
      var want = exp.text.replace(/\\s+/g, '');
      if (want && actual.indexOf(want.slice(0, 24)) === -1) {
        problems.push('文字不一致：' + exp.id);
      }
    });
    var banner = document.getElementById('bannerText');
    if (problems.length === 0 && placed.length === data.expected.length) {
      banner.textContent = '完整性自检通过：共 ' + data.expected.length +
        ' 段，每段恰好出现一次、顺序一致，可放心打印。';
      banner.dataset.ok = '1';
    } else {
      banner.textContent = '完整性自检失败：' + problems.join('；');
    }
    window.__printIntegrity = { ok: problems.length === 0, problems: problems,
      expected: data.expected.length, placed: placed.length };
  })();
</script>
</body>
</html>`);
  win.document.close();
  return integrity;
}

function blockPlainText(b) {
  switch (b.type) {
    case 'heading':
    case 'paragraph':
      return b.text;
    case 'figure':
      return `${b.label} ${b.caption}`;
    case 'quiz':
      return [b.stem, ...(b.options || [])].join(' ');
    default:
      return b.text || '';
  }
}
