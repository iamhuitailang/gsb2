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

  const COLS = '<colgroup><col style="width:22%"><col style="width:56%"><col style="width:22%"></colgroup>';
  const HEAD_HTML = '<thead><tr><th>编号</th><th>记录</th><th>读数</th></tr></thead>';
  const LONG_TEXT = ' · 说明更新，待核对上次测值和现场复测';
  const EXPANDED_INLINE_HEIGHT = '96px';
  const OVERSCAN = 8;
  const MAX_RENDERED = 120;

  // Row geometry is measured from the real styles rather than assumed. The
  // probe uses the same markup and inline heights as paint() and reads pitch as
  // the distance between adjacent row tops, so border collapsing is included.
  let HEADER_HEIGHT = 40;
  let ROW_HEIGHT = 40;
  let EXPANDED_ROW_HEIGHT = 97;

  // Only the rows around the viewport live in the DOM. offsets[i] is the content
  // offset of row i inside the body; re-sorting then only needs a prefix sum
  // instead of rebuilding all 2400 rows.
  let offsets = [0];
  let indexById = new Map();
  let totalHeight = 0;
  let layoutVersion = 0;
  let layoutDirty = true;
  let renderedFirst = -1;
  let renderedLast = -1;
  let renderedVersion = -1;

  const round = value => Math.round(value * 1000) / 1000;
  const nextFrame = typeof requestAnimationFrame === 'function'
    ? callback => requestAnimationFrame(callback)
    : callback => setTimeout(callback, 16);
  const rowHeight = row => row.text ? EXPANDED_ROW_HEIGHT : ROW_HEIGHT;
  const indexOf = id => indexById.get(id) ?? -1;
  const maxScroll = () => Math.max(0, HEADER_HEIGHT + totalHeight - scroller.clientHeight);
  const clampScroll = top => Math.max(0, Math.min(maxScroll(), top));
  const rowSelector = id => '[data-record="' + CSS.escape(id) + '"]';

  function measureMetrics() {
    const width = scroller.clientWidth;
    if (width < 100) return; // hidden or not laid out yet; keep current values
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;top:0;left:0;visibility:hidden;width:' + width + 'px';
    const head = buildTable(HEAD_HTML);
    const body = document.createElement('tbody');
    body.innerHTML = '<tr><td>R-0000</td><td>' + config.unit + ' 1</td><td>0</td></tr>'
      + '<tr><td>R-0001</td><td>' + config.unit + ' 2</td><td>0</td></tr>'
      + '<tr style="height:' + EXPANDED_INLINE_HEIGHT + '"><td>R-0002</td><td>' + config.unit + ' 3' + LONG_TEXT + '</td><td>0</td></tr>'
      + '<tr style="height:' + EXPANDED_INLINE_HEIGHT + '"><td>R-0003</td><td>' + config.unit + ' 4' + LONG_TEXT + '</td><td>0</td></tr>';
    probe.append(head, buildTable('', body));
    scroller.append(probe);
    const probeRows = body.rows;
    const topOf = element => element.getBoundingClientRect().top;
    HEADER_HEIGHT = round(head.getBoundingClientRect().height);
    ROW_HEIGHT = round(topOf(probeRows[1]) - topOf(probeRows[0]));
    EXPANDED_ROW_HEIGHT = round(topOf(probeRows[3]) - topOf(probeRows[2]));
    probe.remove();
  }

  function layout() {
    if (!layoutDirty) return;
    offsets = new Array(rows.length + 1);
    indexById = new Map();
    offsets[0] = 0;
    for (let i = 0; i < rows.length; i += 1) {
      offsets[i + 1] = offsets[i] + rowHeight(rows[i]);
      indexById.set(rows[i].id, i);
    }
    totalHeight = offsets[rows.length];
    layoutDirty = false;
    layoutVersion += 1;
  }

  // First row whose bottom is below `position`.
  function rowAtOrAfter(position) {
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid + 1] <= position) low = mid + 1; else high = mid;
    }
    return low;
  }

  // First row whose top is at or below `position` (exclusive end of a range).
  function rowBelow(position) {
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid] < position) low = mid + 1; else high = mid;
    }
    return low;
  }

  function windowFor(scrollTop) {
    const top = scrollTop - HEADER_HEIGHT;
    const bottom = top + Math.max(scroller.clientHeight, ROW_HEIGHT);
    const start = rowAtOrAfter(top);
    const end = rowBelow(bottom);
    let first = Math.max(0, start - OVERSCAN);
    let last = Math.min(rows.length, end + OVERSCAN);
    if (last - first > MAX_RENDERED) {
      first = Math.max(0, Math.min(first, rows.length - MAX_RENDERED));
      last = Math.min(rows.length, first + MAX_RENDERED);
    }
    return [first, last];
  }

  // Spacers are plain blocks, not table rows, so each table only ever holds
  // record rows — and no more than MAX_RENDERED of them.
  function spacer(height) {
    const element = document.createElement('div');
    element.setAttribute('aria-hidden', 'true');
    element.style.height = Math.max(0, round(height)) + 'px';
    return element;
  }

  function buildTable(html, body) {
    const table = document.createElement('table');
    table.style.tableLayout = 'fixed';
    table.style.width = '100%';
    table.innerHTML = COLS + html;
    if (body) table.append(body);
    return table;
  }

  function paint(targetScrollTop, announce = true) {
    layout();
    const scrollTop = clampScroll(targetScrollTop);
    const [first, last] = windowFor(scrollTop);
    const rendered = rows.slice(first, last);
    renderedFirst = first;
    renderedLast = last;
    renderedVersion = layoutVersion;
    metric('list-render', () => {
      const body = document.createElement('tbody');
      rendered.forEach((row, offset) => {
        const tr = body.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-rowindex', String(first + offset + 2));
        tr.setAttribute('aria-selected', String(row.id === selection));
        if (row.text) tr.style.height = EXPANDED_INLINE_HEIGHT;
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.name + row.text;
        tr.insertCell().textContent = row.value;
      });
      // The header is its own table (so column widths are shared via the same
      // colgroup) and scrolls with the content, exactly like the original list.
      // Leading/trailing spacers reserve the height of rows outside the window,
      // which keeps row i at content offset HEADER_HEIGHT + offsets[i] and the
      // scrollbar spanning the whole list.
      const head = buildTable(HEAD_HTML);
      const bodyTable = buildTable('', body);
      bodyTable.setAttribute('aria-rowcount', String(rows.length + 1));
      scroller.replaceChildren(
        head, spacer(offsets[first]), bodyTable, spacer(totalHeight - offsets[last]),
      );
      scroller.scrollTop = scrollTop;
    });
    if (announce) report(group + '区 · ' + rows.length + ' 条 · ' + selection, { group, selection, total: rows.length });
  }

  // Remember what the reader is looking at so rearranging the list does not
  // move it around the screen. The selected record wins; otherwise the topmost
  // visible record keeps the viewport in place. Positions come from the live
  // DOM so the measurement matches what the reader actually sees.
  function captureAnchor() {
    layout();
    if (!rows.length) return null;
    const box = scroller.getBoundingClientRect();
    let topmost = null;
    let selected = null;
    for (const element of scroller.querySelectorAll('[data-record]')) {
      const rect = element.getBoundingClientRect();
      const top = rect.top - box.top;
      if (top >= scroller.clientHeight) break;
      if (top + rect.height <= 0) continue;
      const id = element.dataset.record;
      if (!topmost) topmost = { id, top, index: indexOf(id) };
      if (id === selection) { selected = { id, top, index: indexOf(id) }; break; }
    }
    const anchor = selected ?? topmost;
    if (anchor) anchor.successor = rows[anchor.index + 1]?.id ?? null;
    return anchor;
  }

  // Put one record back at a given screen offset, then correct the residual
  // drift caused by table rounding or scroll clamping.
  function place(anchorIndex, top) {
    paint(HEADER_HEIGHT + offsets[anchorIndex] - top);
    const row = scroller.querySelector(rowSelector(rows[anchorIndex].id));
    if (!row) return;
    const drift = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - top;
    if (Math.abs(drift) <= 0.5) return;
    const target = clampScroll(scroller.scrollTop + drift);
    if (Math.abs(target - scroller.scrollTop) > 0.5) paint(target, false);
  }

  // Re-anchor after the rows changed so the record being read stays put. If the
  // anchored record itself disappeared (voided/filtered), the record that
  // followed it takes over the same spot.
  function commit(anchor, previous) {
    layout();
    if (!rows.length) { selection = ''; paint(0); return; }

    if (indexOf(selection) < 0) {
      // The selected record was removed: keep reading at the record that
      // followed it, falling back to the one now at its old position.
      if (previous.successor && indexById.has(previous.successor)) selection = previous.successor;
      else selection = rows[Math.max(0, Math.min(previous.index, rows.length - 1))].id;
    }

    if (!anchor) { paint(scroller.scrollTop); return; }
    let index = indexOf(anchor.id);
    if (index < 0) {
      // Anchor removed: whatever followed it (or now occupies its position)
      // continues at the same screen offset.
      const next = anchor.successor && indexById.has(anchor.successor)
        ? anchor.successor : rows[Math.min(anchor.index, rows.length - 1)].id;
      index = indexOf(next);
    }
    place(index, anchor.top);
  }

  let scrollFrame = 0;
  scroller.addEventListener('scroll', () => {
    if (scrollFrame) return;
    scrollFrame = nextFrame(() => {
      scrollFrame = 0;
      layout();
      const [first, last] = windowFor(clampScroll(scroller.scrollTop));
      if (first === renderedFirst && last === renderedLast && layoutVersion === renderedVersion) return;
      paint(scroller.scrollTop, false);
    });
  }, { passive: true });

  scroller.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    scroller.focus({ preventScroll: true });
    scroller.querySelectorAll('[aria-selected="true"]').forEach(element => element.setAttribute('aria-selected', 'false'));
    selection = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    report(group + '区 · ' + rows.length + ' 条 · ' + selection, { group, selection, total: rows.length });
  });

  scroller.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    layout();
    const index = indexOf(selection);
    if (index < 0) return;
    // Move through the current (new) order, not the previously rendered one.
    const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    selection = rows[next].id;
    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + scroller.clientHeight;
    const rowTop = HEADER_HEIGHT + offsets[next];
    const rowBottom = rowTop + rowHeight(rows[next]);
    let target = viewTop;
    if (rowTop < viewTop) target = rowTop;
    else if (rowBottom > viewBottom) target = rowBottom - scroller.clientHeight;
    paint(target);
  });

  button('locate', '定位到 121', () => {
    layout();
    selection = 'R-0121';
    const index = indexOf(selection);
    paint(index < 0 ? scroller.scrollTop : HEADER_HEIGHT + offsets[index]);
    scroller.focus({ preventScroll: true });
  });
  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
    layout();
    const index = indexOf(selection);
    const previous = { id: selection, index, successor: rows[index + 1]?.id ?? null };
    const anchor = captureAnchor();
    if (config.mode === 0) {
      const inserts = Array.from({ length: 37 }, (_, i) => ({ id: 'N-' + (i + 1), name: '新到 ' + config.unit, value: 12 + i, text: '' }));
      rows = [...inserts, ...rows];
    } else if (config.mode === 1) {
      rows = rows.map((row, i) => i >= 80 && i < 118 ? { ...row, text: LONG_TEXT } : row);
    } else if (config.mode === 2) {
      rows = rows.filter((_, i) => i < 90 || i > 120);
    } else if (config.mode === 3) {
      // Descending risk score. Equal scores fall back to the previous position,
      // so every record keeps a stable, repeatable order even when all 2400
      // scores coincide.
      rows = rows
        .map((row, position) => ({ row, position }))
        .sort((a, b) => (b.row.value - a.row.value) || (a.position - b.position))
        .map(entry => entry.row);
    } else {
      group = group === 'A' ? 'B' : 'A';
      rows = group === 'A' ? original.slice() : original.toReversed().map(row => ({ ...row, value: row.value * 2 }));
    }
    layoutDirty = true;
    commit(anchor, previous);
    // Clicking the control moved focus to it; return focus to the list so arrow
    // keys keep navigating the freshly ordered rows.
    scroller.focus({ preventScroll: true });
  });
  paint(0);
  // Measure with real content in place, so the scrollbar width is included and
  // the geometry matches what paint() actually lays out.
  measureMetrics();
  layoutDirty = true;
  paint(0);
  if (typeof ResizeObserver === 'function') {
    // Re-measure if the table width changes enough to alter text wrapping.
    let lastWidth = scroller.clientWidth;
    new ResizeObserver(() => {
      const width = scroller.clientWidth;
      if (width === lastWidth || width < 100) return;
      lastWidth = width;
      measureMetrics();
      layoutDirty = true;
      paint(scroller.scrollTop);
    }).observe(scroller);
  }
}
