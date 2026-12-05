/**
 * layout.js — 纯逻辑分页引擎，不依赖 DOM，可在 Node 下单测。
 *
 * 输入:
 *   blocks:        [{ id, height, keepWithNext }]  height 为已测量的像素高
 *   manualBreaks:  [{ id, afterBlockId }]          用户强制分页（按块 ID 绑定，跨纸张可复用）
 *   contentHeight: 单页正文区高度（px）
 *
 * 输出:
 *   pages:     每页包含块的定位信息（top/height）、占用高度、页上的强制分页
 *   blockPage: 块 id -> 页码（0 起）
 *   conflicts: 无法兼顾的规则 / 失效分页，含 kind、位置与原因
 *
 * 冲突类型:
 *   keep-overflow    保留组比整页还高，保留规则物理上无法满足
 *   keep-conflict    强制分页切开了「与下段同页」保留组（显式分页优先，保留规则让位）
 *   break-redundant  强制分页落在自然分页点 / 文档末尾，已无实际效果
 *   break-stale      强制分页引用的块已不存在（内容被删除等）
 *   block-overflow   单个块比整页还高，只能溢出展示
 */

export function paginate(blocks, manualBreaks = [], contentHeight = 0) {
  const conflicts = [];
  const breakByAfter = new Map();
  for (const br of manualBreaks) breakByAfter.set(br.afterBlockId, br);

  // 1) 失效分页：引用的块已不存在
  const idSet = new Set(blocks.map((b) => b.id));
  for (const br of manualBreaks) {
    if (!idSet.has(br.afterBlockId)) {
      conflicts.push({
        kind: 'break-stale',
        breakId: br.id,
        afterBlockId: br.afterBlockId,
        reason: `强制分页引用的块「${br.afterBlockId}」已不存在，该分页意图无法定位，已被忽略。`,
      });
    }
  }

  const pages = [makePage(0)];
  const blockPage = {};
  const n = blocks.length;
  let cur = 0;
  let y = 0;

  const startNewPage = (breakAfterId = null) => {
    pages[cur].usedHeight = y;
    cur += 1;
    pages.push(makePage(cur));
    y = 0;
    if (breakAfterId) pages[cur].openedByBreak = breakAfterId;
  };

  let i = 0;
  while (i < n) {
    const b = blocks[i];

    // 2) 处理「上一块之后」的强制分页
    if (i > 0 && breakByAfter.has(blocks[i - 1].id)) {
      const prev = blocks[i - 1];
      // 若没有这条强制分页，当前块是否本来就会从新页开始？
      // （自然流已换页：上一块结束时当前页为空，或当前块/保留组在页底放不下）
      let groupEndNatural = i;
      if (b.keepWithNext && i + 1 < n) {
        let j = i;
        while (j < n - 1 && blocks[j].keepWithNext) j += 1;
        groupEndNatural = j;
      }
      let naturalHeight = 0;
      for (let k = i; k <= groupEndNatural; k += 1) naturalHeight += blocks[k].height;
      const naturalBreak = y === 0 || (y > 0 && y + naturalHeight > contentHeight);

      if (naturalBreak) {
        // 自然流已经换了页，这条强制分页没有额外效果
        conflicts.push({
          kind: 'break-redundant',
          afterBlockId: prev.id,
          page: cur + 1,
          reason: `「${prev.id}」之后的强制分页与自然分页位置重合（第 ${cur + 1} 页本就从这里开始），不再产生额外分页。`,
        });
      } else {
        if (prev.keepWithNext) {
          conflicts.push({
            kind: 'keep-conflict',
            afterBlockId: prev.id,
            blockId: b.id,
            page: cur + 2,
            reason: `强制分页把「${prev.id}」与其后一段「${b.id}」拆开，与「与下段同页」规则冲突；显式分页优先，保留规则在此处让位。`,
          });
        }
        startNewPage(prev.id);
      }
    }

    // 3) 计算保留组：从 b 起沿 keepWithNext 链向后合并
    let groupEnd = i;
    if (b.keepWithNext && i + 1 < n) {
      let j = i;
      while (j < n - 1 && blocks[j].keepWithNext) j += 1;
      groupEnd = j;

      // 强制分页落在保留组内部（组首之前的情况已在第 2 步处理）
      for (let k = i; k < groupEnd; k += 1) {
        if (breakByAfter.has(blocks[k].id)) {
          conflicts.push({
            kind: 'keep-conflict',
            afterBlockId: blocks[k].id,
            blockId: blocks[k + 1].id,
            reason: `「${blocks[k].id}」处的强制分页切断了同页保留组（至「${blocks[groupEnd].id}」），显式分页优先。`,
          });
        }
      }
    }

    let groupHeight = 0;
    for (let k = i; k <= groupEnd; k += 1) groupHeight += blocks[k].height;
    const isKeptGroup = groupEnd > i;

    if (isKeptGroup && groupHeight > contentHeight) {
      conflicts.push({
        kind: 'keep-overflow',
        blockIds: blocks.slice(i, groupEnd + 1).map((x) => x.id),
        reason: `保留组「${blocks[i].id} … ${blocks[groupEnd].id}」总高 ${Math.round(groupHeight)}px，` +
          `超过单页可用高度 ${Math.round(contentHeight)}px，无法整体同页，已按自然位置分页。`,
      });
    }

    const honorKeep = isKeptGroup && groupHeight <= contentHeight;
    if (honorKeep && y > 0 && y + groupHeight > contentHeight) {
      // 整组换到下一页，避免组首标题/图框/题干成为页尾孤行
      startNewPage();
    }

    for (let k = i; k <= groupEnd; k += 1) {
      const g = blocks[k];
      // 保留组内部的强制分页：与保留冲突时显式分页优先
      if (k > i && breakByAfter.has(blocks[k - 1].id) && y > 0) {
        startNewPage(blocks[k - 1].id);
      }
      if (g.height > contentHeight) {
        conflicts.push({
          kind: 'block-overflow',
          blockId: g.id,
          reason: `块「${g.id}」自身高度 ${Math.round(g.height)}px 超过单页可用高度 ${Math.round(contentHeight)}px，只能跨页溢出显示。`,
        });
      }
      if (!honorKeep && y > 0 && y + g.height > contentHeight) {
        startNewPage();
      }
      pages[cur].items.push({
        blockId: g.id,
        top: y,
        height: g.height,
        bottom: y + g.height,
        keptWithPrevious: honorKeep && k > i,
      });
      blockPage[g.id] = cur;
      y += g.height;
    }

    i = groupEnd + 1;
  }

  // 3.5) 文档末尾的强制分页：没有“下一块”触发第 2 步，这里显式产生一个空页
  if (n > 0 && breakByAfter.has(blocks[n - 1].id) && y > 0) {
    startNewPage(blocks[n - 1].id);
  }

  // 4) 文档末尾的强制分页：会制造一个空尾页，标记为失效
  const hasEmptyTail = pages.some((p) => p.items.length === 0);
  if (n > 0 && breakByAfter.has(blocks[n - 1].id) && hasEmptyTail) {
    conflicts.push({
      kind: 'break-redundant',
      afterBlockId: blocks[n - 1].id,
      page: pages.length + 1,
      reason: `「${blocks[n - 1].id}」是最后一块，其后的强制分页只会制造空白页，已被移除。`,
    });
  }
  // 移除尾部空页
  while (pages.length > 1 && pages[pages.length - 1].items.length === 0) {
    pages.pop();
  }
  for (const p of pages) p.usedHeight = p.items.reduce((s, it) => Math.max(s, it.bottom), 0);

  return {
    pages,
    blockPage,
    conflicts,
    contentHeight,
    totalPages: pages.length,
  };
}

function makePage(index) {
  return { index, items: [], usedHeight: 0, openedByBreak: null };
}

/**
 * 完整性自检：每个块在所有页面中恰好出现一次，且顺序与源文档一致。
 * 打印导出前与每次重排后都调用；任何缺失 / 重复都会被捕获。
 */
export function verifyIntegrity(blocks, layout) {
  const seen = new Map(); // id -> 出现次数
  const flat = [];
  for (const page of layout.pages) {
    for (const it of page.items) {
      seen.set(it.blockId, (seen.get(it.blockId) || 0) + 1);
      flat.push(it.blockId);
    }
  }
  const missing = blocks.filter((b) => !seen.has(b.id)).map((b) => b.id);
  const duplicated = [...seen.entries()].filter(([, c]) => c > 1).map(([id]) => id);
  const orderOk = blocks.map((b) => b.id).join('') === flat.join('');
  return {
    ok: missing.length === 0 && duplicated.length === 0 && orderOk,
    blockCount: blocks.length,
    placedCount: flat.length,
    missing,
    duplicated,
    orderOk,
  };
}
