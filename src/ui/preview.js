/**
 * preview.js — 把布局结果渲染成屏幕上的纸张堆栈。
 *
 * 渲染策略：按 page index / block id 做键控 DOM 复用。
 * 重排时已有块元素只更新位置，不重建，因此 document.activeElement
 * （如正在操作的按钮、输入框）不会被移除，焦点自然保留。
 */

import { renderBlockInner } from './blocks.js';

export class Preview {
  constructor(stackEl, { onToggleKeep, onAddBreak, onRemoveBreak, onSplitDrag, onLocate }) {
    this.stack = stackEl;
    this.cb = { onToggleKeep, onAddBreak, onRemoveBreak, onSplitDrag, onLocate };
    this.zoom = 0.65;
    this.showMargins = true;
    this.showGuides = true;
    this.showBreakMarks = true;
    this.lastBlockIndex = new Map(); // blockId -> 文档序号
  }

  render(state, layout) {
    const { geometry, blocks, manualBreaks } = state;
    blocks.forEach((b, i) => this.lastBlockIndex.set(b.id, i));
    const breakAfterSet = new Set(manualBreaks.map((br) => br.afterBlockId));

    const stack = this.stack;
    const existingPages = new Map(
      [...stack.children].filter((el) => el.dataset.kind === 'page').map((el) => [Number(el.dataset.page), el]),
    );
    const used = new Set();

    layout.pages.forEach((page, pageIdx) => {
      used.add(pageIdx);
      let paper = existingPages.get(pageIdx);
      if (!paper) paper = this.createPage(pageIdx);
      this.updatePage(paper, page, pageIdx, state, layout, breakAfterSet);
      if (paper.parentElement !== stack) stack.appendChild(paper);
    });

    // 删除多余的旧页
    for (const [idx, el] of existingPages) {
      if (!used.has(idx)) el.remove();
    }

    // 重排纸张之间的顺序与间隙手柄
    this.arrangeOrder(layout, blocks);
    this.applyZoom(geometry);
  }

  createPage(pageIdx) {
    const paper = document.createElement('div');
    paper.dataset.kind = 'page';
    paper.dataset.page = String(pageIdx);
    paper.className = 'paper';
    paper.innerHTML = `
      <div class="page-tag">
        <span class="page-no"></span>
        <span class="occ"></span>
        <span class="break-note" hidden></span>
      </div>
      <div class="content-area">
        <div class="margin-guide">
          <div class="mg-line mg-top h"></div>
          <div class="mg-line mg-bottom h"></div>
          <div class="mg-line mg-left v"></div>
          <div class="mg-line mg-right v"></div>
          <span class="mg-label mg-l-top"></span>
          <span class="mg-label mg-l-left"></span>
        </div>
      </div>`;
    return paper;
  }

  updatePage(paper, page, pageIdx, state, layout, breakAfterSet) {
    const { geometry, blocks } = state;
    const g = geometry;
    paper.style.width = `${g.pageWidthPx}px`;
    paper.style.height = `${g.pageHeightPx}px`;

    const tag = paper.querySelector('.page-tag');
    tag.querySelector('.page-no').textContent = `第 ${pageIdx + 1} / ${layout.totalPages} 页`;
    const occ = g.contentHeightPx ? page.usedHeight / g.contentHeightPx : 0;
    const occEl = tag.querySelector('.occ');
    occEl.textContent = `占用 ${Math.round(occ * 100)}% · ${page.items.length} 段`;
    occEl.className = 'occ' + (occ >= 0.98 ? ' full' : occ >= 0.85 ? ' high' : '');
    const note = tag.querySelector('.break-note');
    if (page.openedByBreak) {
      note.hidden = false;
      note.textContent = `↳ 由「${page.openedByBreak}」后的强制分页开启`;
    } else {
      note.hidden = true;
    }

    const area = paper.querySelector('.content-area');
    area.style.left = `${g.marginPx.left}px`;
    area.style.top = `${g.marginPx.top}px`;
    area.style.width = `${g.contentWidthPx}px`;
    area.style.height = `${g.contentHeightPx}px`;

    // 页边线
    const guide = area.querySelector('.margin-guide');
    guide.style.display = this.showMargins ? '' : 'none';
    guide.querySelector('.mg-top').style.top = '0';
    guide.querySelector('.mg-bottom').style.top = `${g.contentHeightPx - 1.5}px`;
    guide.querySelector('.mg-left').style.left = '0';
    guide.querySelector('.mg-right').style.left = `${g.contentWidthPx - 1.5}px`;
    guide.querySelector('.mg-l-top').textContent = `上边距 ${g.marginMm.top}mm`;
    guide.querySelector('.mg-l-top').style.top = '2px';
    guide.querySelector('.mg-l-top').style.left = '4px';
    guide.querySelector('.mg-l-left').textContent = `左 ${g.marginMm.left}mm · 右 ${g.marginMm.right}mm · 下 ${g.marginMm.bottom}mm`;
    guide.querySelector('.mg-l-left').style.bottom = '4px';
    guide.querySelector('.mg-l-left').style.left = '4px';

    const blockById = new Map(blocks.map((b) => [b.id, b]));
    const existingBlocks = new Map(
      [...area.children].filter((el) => el.dataset.kind === 'block').map((el) => [el.dataset.blockId, el]),
    );
    const usedBlocks = new Set();

    page.items.forEach((item) => {
      const block = blockById.get(item.blockId);
      if (!block) return;
      usedBlocks.add(item.blockId);
      let el = existingBlocks.get(item.blockId);
      if (!el) {
        el = this.createBlockEl(block);
        area.appendChild(el);
      }
      this.updateBlockEl(el, block, item, g, breakAfterSet, page, pageIdx);
    });

    for (const [id, el] of existingBlocks) {
      if (!usedBlocks.has(id)) el.remove();
    }
  }

  createBlockEl(block) {
    const el = document.createElement('div');
    el.className = 'block';
    el.dataset.kind = 'block';
    el.dataset.blockId = block.id;
    el.appendChild(renderBlockInner(block));

    const tools = document.createElement('div');
    tools.className = 'block-tools';
    tools.innerHTML = `
      <button type="button" data-act="keep" title="让该标题/图框/题干与后面一段保持在同一页"></button>
      <button type="button" data-act="break" class="danger" title="在该块之后强制分页"></button>`;
    tools.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      e.stopPropagation();
      if (btn.dataset.act === 'keep') this.cb.onToggleKeep(block.id);
      if (btn.dataset.act === 'break') this.cb.onAddBreak(block.id);
    });
    el.appendChild(tools);

    if (block.orphanDemo) {
      const hint = document.createElement('span');
      hint.className = 'orphan-hint';
      hint.textContent = '孤立标题演示点';
      el.appendChild(hint);
    }
    const ribbon = document.createElement('span');
    ribbon.className = 'keep-ribbon';
    el.appendChild(ribbon);

    const meta = document.createElement('span');
    meta.className = 'meta-tag';
    el.appendChild(meta);
    return el;
  }

  updateBlockEl(el, block, item, g, breakAfterSet, page, pageIdx) {
    el.style.top = `${item.top}px`;
    el.style.height = `${item.height}px`;
    el.classList.toggle('flag-keep', !!block.keepWithNext);
    el.classList.toggle('show-guides', this.showGuides);
    el.classList.toggle('orphan-demo', !!block.orphanDemo);

    const keepBtn = el.querySelector('[data-act="keep"]');
    keepBtn.textContent = block.keepWithNext ? '🔗 与下段同页 ✓' : '🔗 与下段同页';
    keepBtn.classList.toggle('on', !!block.keepWithNext);
    const breakBtn = el.querySelector('[data-act="break"]');
    const hasBreak = breakAfterSet.has(block.id);
    breakBtn.textContent = hasBreak ? '✂ 取消分页' : '✂ 强制分页';
    breakBtn.classList.toggle('on', hasBreak);

    el.querySelector('.meta-tag').textContent =
      `${block.id} · ${Math.round(item.height)}px · P${pageIdx + 1}`;

    // 强制分页标记（画在块的下沿）
    let mark = el.querySelector('.break-mark');
    if (hasBreak && this.showBreakMarks) {
      if (!mark) {
        mark = document.createElement('div');
        mark.className = 'break-mark';
        mark.innerHTML = `<span class="bm-label">强制分页</span><button class="bm-remove" type="button">撤销分页</button>`;
        mark.querySelector('.bm-remove').addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onRemoveBreak(block.id);
        });
        el.appendChild(mark);
      }
      mark.style.display = '';
    } else if (mark) {
      mark.style.display = 'none';
    }

    // 分割线手柄：块之间的可拖动分页点（最后一块没有“之后”的间隙可拖）
    let handle = el.querySelector('.split-handle');
    const docIdx = this.lastBlockIndex.get(block.id);
    const isLast = docIdx === this.lastBlockIndex.size - 1;
    if (!isLast) {
      if (!handle) {
        handle = document.createElement('div');
        handle.className = 'split-handle';
        handle.innerHTML = `<span class="split-tip">拖动：把下一段及之后内容移到下一页</span>`;
        this.bindSplitDrag(handle, block);
        el.appendChild(handle);
      }
      handle.style.top = `${item.height}px`;
      handle.dataset.blockId = block.id;
    } else if (handle) {
      handle.remove();
    }
  }

  bindSplitDrag(handle, block) {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      // 合成事件 / 非活动指针下 setPointerCapture 会抛错，忽略即可：
      // move/up 直接监听在手柄自身，元素仍在 DOM 中就能收到事件
      try { handle.setPointerCapture(e.pointerId); } catch { /* no-op */ }
      handle.classList.add('dragging');
      this.cb.onSplitDrag('start', block.id, e, handle);

      const move = (ev) => this.cb.onSplitDrag('move', block.id, ev, handle);
      const up = (ev) => {
        handle.classList.remove('dragging');
        try { handle.releasePointerCapture(ev.pointerId); } catch { /* no-op */ }
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', cancel);
        this.cb.onSplitDrag('end', block.id, ev, handle);
      };
      const cancel = () => {
        handle.classList.remove('dragging');
        this.cb.onSplitDrag('cancel', block.id, null, handle);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', cancel);
    });
  }

  /** 纸张之间插入/更新跨页手柄，并保证 DOM 顺序 */
  arrangeOrder(layout, blocks) {
    // 清掉旧的 gap handle
    [...this.stack.children].filter((el) => el.dataset.kind === 'gap').forEach((el) => el.remove());
    const papers = [...this.stack.children].filter((el) => el.dataset.kind === 'page');
    papers.forEach((paper, idx) => {
      if (idx === 0) return;
      const page = layout.pages[idx];
      const firstBlockId = page.items[0]?.blockId;
      const prevBlock = blocks[this.lastBlockIndex.get(firstBlockId) - 1];
      const gap = document.createElement('div');
      gap.dataset.kind = 'gap';
      gap.className = 'page-gap-handle';
      gap.title = '拖动可调整分页位置';
      gap.innerHTML = `<span class="gap-grip">页面 ${idx} → ${idx + 1} 分界${
        page.openedByBreak ? '（强制分页：' + page.openedByBreak + '）' : '（自然分页）'
      }</span>`;
      if (prevBlock) {
        gap.addEventListener('click', () => this.cb.onLocate?.(prevBlock.id));
      }
      paper.before(gap);
    });
  }

  applyZoom(geometry) {
    this.stack.style.transform = `scale(${this.zoom})`;
    // scale 不占布局尺寸，手动给容器留出缩放后的高度与宽度
    const totalPapers = this.stack.querySelectorAll('[data-kind="page"]').length;
    const gaps = Math.max(0, totalPapers - 1);
    const scaledH =
      (totalPapers * geometry.pageHeightPx + gaps * 60) * this.zoom + 40;
    const scaledW = geometry.pageWidthPx * this.zoom + 80;
    this.stack.style.minHeight = `${scaledH}px`;
    this.stack.parentElement.style.minWidth = `${scaledW}px`;
  }

  flash(blockId) {
    const el = this.stack.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`);
    if (!el) return false;
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }

  scrollToBlock(blockId) {
    const el = this.stack.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}
