export function fixture({ config, stage, button, report, metric }) {
  const scroller = document.createElement('div');
  scroller.className = 'scroller';
  scroller.tabIndex = 0;
  scroller.setAttribute('aria-label', config.unit);
  stage.append(scroller);
  const original = Array.from({ length: 2400 }, (_, i) => ({
    id: 'R-' + String(i + 1).padStart(4, '0'), name: config.unit + ' ' + (i + 1),
    value: (i * 79 + 3) % 1001, text: '',
  }));
  let rows = original.slice();
  let group = 'A';
  let selection = 'R-0121';

  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>编号</th><th>记录</th><th>读数</th></tr></thead>';
  const body = table.createTBody();
  const spacerTop = document.createElement('tr');
  const spacerTopCell = spacerTop.insertCell();
  spacerTopCell.colSpan = 3;
  const spacerBottom = document.createElement('tr');
  const spacerBottomCell = spacerBottom.insertCell();
  spacerBottomCell.colSpan = 3;
  // 占位行去掉内边距和边框，行高才与高度模型完全相等
  for (const cell of [spacerTopCell, spacerBottomCell]) {
    cell.style.padding = '0';
    cell.style.border = 'none';
  }
  scroller.append(table);

  // 先实测两种行高，保证高度模型与真实渲染一致（误差可在挂载后再修正）
  const probe = body.insertRow();
  probe.insertCell();
  probe.insertCell();
  probe.insertCell();
  const NORMAL_H = probe.getBoundingClientRect().height;
  probe.style.height = '96px';
  const EXPANDED_H = probe.getBoundingClientRect().height;
  probe.remove();
  const OVERSCAN_PX = 240;
  const MAX_ROW_NODES = 96;

  const heights = new Map();
  let offsets = [];
  let totalHeight = 0;
  let currentRange = { start: -1, end: -1 };
  let pendingScroll = null;
  let scrollQueued = false;
  let anchorInfo = null;
  let correcting = false;

  const estimate = row => heights.get(row.id) ?? (row.text ? EXPANDED_H : NORMAL_H);

  function rebuildOffsets() {
    offsets = new Array(rows.length + 1);
    let top = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = top;
      top += estimate(rows[i]);
    }
    offsets[rows.length] = top;
    totalHeight = top;
  }

  function lowerBound(scrollPos) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] < scrollPos) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }

  function computeRange(scrollTop) {
    const viewHeight = scroller.clientHeight;
    const start = lowerBound(Math.max(0, scrollTop - OVERSCAN_PX));
    let end = start;
    while (end < rows.length && offsets[end] < scrollTop + viewHeight + OVERSCAN_PX) end++;
    end = Math.min(rows.length, end);
    const cap = Math.min(MAX_ROW_NODES, rows.length);
    if (end - start > cap) {
      const extra = end - start - cap;
      const trimHead = Math.min(start, extra >> 1);
      return { start: start - trimHead, end: end - (extra - trimHead) };
    }
    return { start, end };
  }

  function updateSpacers(range) {
    spacerTopCell.style.height = (range.start ? offsets[range.start] : 0) + 'px';
    spacerBottomCell.style.height = (totalHeight - offsets[range.end]) + 'px';
  }

  function applyPendingScroll() {
    if (pendingScroll == null) return;
    const max = Math.max(0, totalHeight - scroller.clientHeight);
    scroller.scrollTop = Math.max(0, Math.min(max, pendingScroll));
    pendingScroll = null;
  }

  function render() {
    metric('list-render', () => {
      if (!offsets.length) rebuildOffsets();
      if (pendingScroll != null) applyPendingScroll();
      const range = computeRange(scroller.scrollTop);
      currentRange = range;
      updateSpacers(range);

      const fragment = document.createDocumentFragment();
      fragment.append(spacerTop);
      for (let i = range.start; i < range.end; i++) {
        const row = rows[i];
        const tr = document.createElement('tr');
        tr.dataset.record = row.id;
        tr.dataset.index = String(i);
        tr.setAttribute('aria-selected', String(row.id === selection));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.name + row.text;
        tr.insertCell().textContent = row.value;
        if (row.text) tr.style.height = '96px';
        fragment.append(tr);
      }
      fragment.append(spacerBottom);
      body.replaceChildren(fragment);

      // 用真实行高修正高度模型，再按锚点修正滚动位置（差异通常为 0px）
      let drifted = false;
      for (const tr of body.rows) {
        const id = tr.dataset.record;
        if (!id) continue;
        const measured = tr.getBoundingClientRect().height;
        if (heights.get(id) !== measured) {
          heights.set(id, measured);
          drifted = true;
        }
      }
      if (drifted || anchorInfo) {
        if (drifted) rebuildOffsets();
        let target;
        if (anchorInfo) {
          const index = rows.findIndex(row => row.id === anchorInfo.id);
          if (index >= 0) target = offsets[index] - anchorInfo.gap;
          anchorInfo = null;
        }
        if (target != null) {
          const max = Math.max(0, totalHeight - scroller.clientHeight);
          scroller.scrollTop = Math.max(0, Math.min(max, target));
        }
        const corrected = computeRange(scroller.scrollTop);
        if (!correcting && (corrected.start !== range.start || corrected.end !== range.end)) {
          correcting = true;
          render();
          correcting = false;
          return;
        }
        currentRange = corrected;
        updateSpacers(corrected);
      }
    });
    report(group + '区 · ' + rows.length + ' 条 · ' + selection, { group, selection, total: rows.length });
  }

  function queueRender() {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      render();
    });
  }

  scroller.addEventListener('scroll', () => {
    if (currentRange.start < 0) return;
    const next = computeRange(scroller.scrollTop);
    if (next.start !== currentRange.start || next.end !== currentRange.end) queueRender();
  });

  scroller.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    scroller.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    selection = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    report(group + '区 · ' + selection, { selection });
  });

  scroller.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = rows.findIndex(row => row.id === selection);
    const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    selection = rows[next].id;
    // 按新列表的数据顺序移动，并保证目标行滚动到视口内（nearest 语义）
    const top = offsets[next], bottom = top + estimate(rows[next]);
    const viewTop = scroller.scrollTop, viewBottom = viewTop + scroller.clientHeight;
    if (top < viewTop) pendingScroll = top;
    else if (bottom > viewBottom) pendingScroll = bottom - scroller.clientHeight;
    render();
    scroller.focus();
  });

  button('locate', '定位到 121', () => {
    selection = 'R-0121';
    const index = rows.findIndex(row => row.id === selection);
    pendingScroll = index >= 0 ? offsets[index] : 0;
    render();
  });

  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
    // 变更前记录锚点：以当前缝位优先，否则取视口内首行，保留其距滚动顶的间距。
    // 同时保留变更前的列表引用：作废可能连缝位和它附近若干行一起删掉，
    // 之后要在旧列表里向上找到第一个仍幸存的行（删除后索引整体平移，不能沿用旧索引）
    let anchorId = selection;
    let anchorIndex = rows.findIndex(row => row.id === anchorId);
    if (anchorIndex < 0) {
      anchorIndex = lowerBound(scroller.scrollTop);
      anchorId = rows[anchorIndex]?.id;
    }
    const prevRows = rows;
    const anchor = anchorId != null
      ? { id: anchorId, index: anchorIndex, gap: offsets[anchorIndex] - scroller.scrollTop }
      : null;

    if (config.mode === 0) {
      const inserts = Array.from({ length: 37 }, (_, i) => ({ id: 'N-' + (i + 1), name: '新到 ' + config.unit, value: 12 + i, text: '' }));
      rows = [...inserts, ...rows];
    } else if (config.mode === 1) {
      rows = rows.map((row, i) => i >= 80 && i < 118 ? { ...row, text: ' · 说明更新，待核对上次测值和现场复测' } : row);
    } else if (config.mode === 2) {
      rows = rows.filter((_, i) => i < 90 || i > 120);
    } else if (config.mode === 3) {
      rows = rows.toSorted((a, b) => b.value - a.value);
    } else {
      group = group === 'A' ? 'B' : 'A';
      rows = group === 'A' ? original.slice() : original.toReversed().map(row => ({ ...row, value: row.value * 2 }));
    }

    heights.clear();
    // 作废等操作可能删掉当前缝位：在变更前的列表里从锚点向上找第一个仍幸存的行，
    // 尽量保住原屏幕区域；上方无一幸存（如从头整段删除）时退到剩余列表首行
    const survivorIds = new Set(rows.map(row => row.id));
    if (!survivorIds.has(selection)) {
      let fallbackId = null;
      if (anchor) {
        for (let i = anchor.index - 1; i >= 0; i--) {
          if (survivorIds.has(prevRows[i].id)) { fallbackId = prevRows[i].id; break; }
        }
      }
      let fallbackIndex = fallbackId != null ? rows.findIndex(row => row.id === fallbackId) : 0;
      if (fallbackIndex < 0) fallbackIndex = 0;
      if (rows[fallbackIndex]) {
        selection = rows[fallbackIndex].id;
        if (anchor) { anchor.id = selection; anchor.index = fallbackIndex; }
      }
    }
    rebuildOffsets();
    anchorInfo = anchor;
    render();
  });

  render();
}
