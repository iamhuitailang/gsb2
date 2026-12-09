const ROW_HEIGHT = 39;
const EXPANDED_HEIGHT = 96;
const MAX_ROW_NODES = 120;
const OVERSCAN = 8;

const rowHeight = row => (row.text ? EXPANDED_HEIGHT : ROW_HEIGHT);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function fixture({ config, stage, button, report, metric }) {
  const scroller = document.createElement('div');
  scroller.className = 'scroller';
  scroller.tabIndex = 0;
  scroller.setAttribute('aria-label', config.unit);
  stage.append(scroller);

  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>编号</th><th>记录</th><th>读数</th></tr></thead>';
  const body = table.createTBody();
  const spacer = document.createElement('div');
  spacer.className = 'virtual-spacer';
  body.append(spacer);
  scroller.append(table);

  const original = Array.from({ length: 2400 }, (_, i) => ({
    id: 'R-' + String(i + 1).padStart(4, '0'), name: config.unit + ' ' + (i + 1),
    value: (i * 79 + 3) % 1001, text: '',
  }));
  let rows = original.slice();
  let group = 'A';
  let selection = 'R-0121';

  // offsets[n] is the top of row n; offsets[length] is the total content height.
  let offsets = new Float64Array(rows.length + 1);
  let totalHeight = 0;

  function measure() {
    const needed = rows.length + 1;
    if (offsets.length < needed) offsets = new Float64Array(needed);
    let acc = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = acc;
      acc += rowHeight(rows[i]);
    }
    offsets[rows.length] = acc;
    totalHeight = acc;
  }

  // Largest index whose top is at or above `position`; works for variable row heights.
  function indexAt(position) {
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= position) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  const selectedIndex = () => rows.findIndex(row => row.id === selection);

  // Visual anchor carried across a data mutation: the row at `index` in the new
  // list must keep `offset` pixels below the viewport top.
  let pendingAnchor = null;

  function render() {
    metric('list-render', () => {
      measure();
      spacer.style.height = totalHeight + 'px';
      const maxScroll = Math.max(0, totalHeight - scroller.clientHeight);

      // Apply a carried-over mutation anchor before choosing the window, so the
      // anchor record lands in the viewport and is mounted within the node budget.
      // Full data replacements (e.g. zone switch) whose selection jumped far away
      // are handled here as well; ordinary scroll renders never force a jump back.
      if (pendingAnchor) {
        const target = clamp(offsets[pendingAnchor.index] - pendingAnchor.offset, 0, maxScroll);
        if (Math.abs(target - scroller.scrollTop) > 0.5) scroller.scrollTop = target;
        pendingAnchor = null;
      } else if (scroller.scrollTop > maxScroll) {
        scroller.scrollTop = maxScroll;
      }

      const viewTop = scroller.scrollTop;
      const viewBottom = viewTop + scroller.clientHeight;
      const viewFirst = indexAt(viewTop);
      const viewLast = indexAt(viewBottom);
      let first = clamp(viewFirst - OVERSCAN, 0, rows.length - 1);
      let last = clamp(viewLast + OVERSCAN, 0, rows.length - 1);

      // Mount the selected row even when just outside the window, provided the
      // whole range still fits the node budget.
      const anchorIdx = selectedIndex();
      if (anchorIdx !== -1 && (anchorIdx < first || anchorIdx > last)) {
        const extendedFirst = Math.min(first, anchorIdx);
        const extendedLast = Math.max(last, anchorIdx);
        if (extendedLast - extendedFirst + 1 <= MAX_ROW_NODES) {
          first = extendedFirst;
          last = extendedLast;
        }
      }
      // Hard cap regardless: trim from the side away from the viewport.
      if (last - first + 1 > MAX_ROW_NODES) {
        if (viewFirst - first >= last - viewLast) first = last - MAX_ROW_NODES + 1;
        else last = first + MAX_ROW_NODES - 1;
      }

      const fragment = document.createDocumentFragment();
      for (let i = first; i <= last; i++) {
        const row = rows[i];
        const tr = document.createElement('tr');
        tr.className = 'virtual-row';
        tr.dataset.record = row.id;
        tr.dataset.index = String(i);
        tr.setAttribute('aria-selected', String(row.id === selection));
        tr.style.transform = 'translateY(' + offsets[i] + 'px)';
        tr.style.height = rowHeight(row) + 'px';
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.name + row.text;
        tr.insertCell().textContent = row.value;
        fragment.append(tr);
      }
      spacer.replaceChildren(fragment);
    });
    report(group + '区 · ' + rows.length + ' 条 · ' + selection, { group, selection, total: rows.length });
  }

  let frameQueued = false;
  scroller.addEventListener('scroll', () => {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(() => {
      frameQueued = false;
      render();
    });
  }, { passive: true });

  scroller.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    scroller.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    selection = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    report(group + '区 · ' + selection, { selection });
  });

  function scrollRowIntoView(index) {
    const top = offsets[index];
    const bottom = top + rowHeight(rows[index]);
    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + scroller.clientHeight;
    if (top < viewTop) scroller.scrollTop = top;
    else if (bottom > viewBottom) scroller.scrollTop = bottom - scroller.clientHeight;
  }

  scroller.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = selectedIndex();
    const next = clamp(index + (event.key === 'ArrowUp' ? -1 : 1), 0, rows.length - 1);
    selection = rows[next].id;
    render();
    scrollRowIntoView(next);
  });

  button('locate', '定位到 121', () => {
    const index = rows.findIndex(row => row.id === 'R-0121');
    if (index === -1) return;
    selection = 'R-0121';
    pendingAnchor = { index, offset: 0 };
    render();
  });

  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
    const previousRows = rows;
    const oldIndex = selectedIndex() !== -1 ? selectedIndex() : indexAt(scroller.scrollTop);
    const anchorId = previousRows[oldIndex].id;
    const anchorOffset = offsets[oldIndex] - scroller.scrollTop;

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

    // If the anchor record survives it keeps the selection; otherwise the first
    // still-valid record after its old slot inherits it, falling back to the
    // predecessor when the tail of the list was removed.
    const indexById = new Map(rows.map((row, i) => [row.id, i]));
    if (!indexById.has(selection)) {
      let successor = -1;
      for (let i = oldIndex; i < previousRows.length; i++) {
        const idx = indexById.get(previousRows[i].id);
        if (idx !== undefined) { successor = idx; break; }
      }
      if (successor === -1) {
        for (let i = oldIndex - 1; i >= 0; i--) {
          const idx = indexById.get(previousRows[i].id);
          if (idx !== undefined) { successor = idx; break; }
        }
      }
      selection = successor === -1 ? '' : rows[successor].id;
    }

    const anchorNewIndex = indexById.get(anchorId) ?? -1;
    pendingAnchor = anchorNewIndex === -1
      ? { index: selectedIndex(), offset: anchorOffset }
      : { index: anchorNewIndex, offset: anchorOffset };
    render();
  });

  render();
}
