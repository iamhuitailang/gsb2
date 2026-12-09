export function fixture({ config, stage, button, report, metric }) {
  const ROW_HEIGHT = 39;
  const WIDE_HEIGHT = 96;
  const OVERSCAN_ROWS = 24;
  const heightOf = row => (row.text ? WIDE_HEIGHT : ROW_HEIGHT);

  const scroller = document.createElement('div');
  scroller.className = 'scroller';
  scroller.tabIndex = 0;
  scroller.setAttribute('aria-label', config.unit);
  stage.append(scroller);

  // 经典两层虚拟列表：sizer 显式撑到全量数据总高（顶部留出表头高度），
  // 数据行相对 sizer 绝对定位；表头是滚动容器内的 sticky 元素，常驻视口顶部
  const HEADER_HEIGHT = 39;
  const header = document.createElement('div');
  header.className = 'vhead';
  header.innerHTML = '<span>编号</span><span>记录</span><span>读数</span>';
  const sizer = document.createElement('div');
  sizer.className = 'sizer';
  scroller.append(header, sizer);

  const original = Array.from({ length: 2400 }, (_, i) => ({
    id: 'R-' + String(i + 1).padStart(4, '0'), name: config.unit + ' ' + (i + 1),
    value: (i * 79 + 3) % 1001, text: '',
  }));
  let rows = original.slice();
  let group = 'A';
  let selection = 'R-0121';

  let offsets = [];
  let indexById = new Map();
  let totalHeight = 0;
  const rendered = new Map();

  function rebuildIndex() {
    offsets = new Array(rows.length);
    indexById = new Map();
    let y = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = y;
      indexById.set(rows[i].id, i);
      y += heightOf(rows[i]);
    }
    totalHeight = y;
    // sizer 从表头下方开始，高度即全量数据高度
    sizer.style.height = totalHeight + 'px';
  }

  // 二分：返回底边落在 y 之后的第一行（即包含 y 的那一行）
  function rowAt(y) {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] <= y) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, Math.min(rows.length - 1, lo - 1));
  }

  function createRow(row) {
    const tr = document.createElement('div');
    tr.className = 'vrow';
    tr.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
    updateRow(tr, row);
    return tr;
  }

  function updateRow(tr, row) {
    if (tr.dataset.record !== row.id) tr.dataset.record = row.id;
    const selected = String(row.id === selection);
    if (tr.getAttribute('aria-selected') !== selected) tr.setAttribute('aria-selected', selected);
    const cells = tr.children;
    if (cells[0].textContent !== row.id) cells[0].textContent = row.id;
    const name = row.name + row.text;
    if (cells[1].textContent !== name) cells[1].textContent = name;
    const value = String(row.value);
    if (cells[2].textContent !== value) cells[2].textContent = value;
    const height = row.text ? WIDE_HEIGHT + 'px' : '';
    if (tr.style.height !== height) tr.style.height = height;
  }

  function reportState() {
    report(group + '区 · ' + rows.length + ' 条 · ' + selection, {
      group, selection, total: rows.length,
    });
  }

  // 行在滚动空间（相对 scroller 内容原点）的位置 = HEADER_HEIGHT + 数据偏移；
  // 表头常驻顶部占 HEADER_HEIGHT。窗口计算用内容 y = scrollTop - HEADER_HEIGHT
  const toContentY = scrollY => scrollY - HEADER_HEIGHT;
  const toScrollY = contentY => contentY + HEADER_HEIGHT;

  // desiredScroll 给定时先按新数据撑好 sizer 再写入 scrollTop，
  // 避免旧 scrollHeight 把补记需要的下移量 clamp 掉
  function render(desiredScroll) {
    metric('list-render', () => {
      const viewH = scroller.clientHeight || 410;
      if (desiredScroll !== undefined) {
        const maxScroll = Math.max(0, totalHeight + HEADER_HEIGHT - viewH);
        desiredScroll = Math.max(0, Math.min(desiredScroll, maxScroll));
      }
      const scrollTop = desiredScroll !== undefined ? desiredScroll : scroller.scrollTop;
      const contentTop = Math.max(0, toContentY(scrollTop));
      const contentBottom = contentTop + viewH;

      const first = rowAt(contentTop);
      const last = rowAt(contentBottom);
      const start = Math.max(0, first - OVERSCAN_ROWS);
      const end = Math.min(rows.length, last + 1 + OVERSCAN_ROWS);

      const wanted = new Set();
      for (let i = start; i < end; i++) wanted.add(rows[i].id);
      for (const [id, tr] of Array.from(rendered)) {
        if (!wanted.has(id)) {
          tr.remove();
          rendered.delete(id);
        }
      }
      for (let i = start; i < end; i++) {
        const row = rows[i];
        let tr = rendered.get(row.id);
        if (!tr) {
          tr = createRow(row);
          rendered.set(row.id, tr);
          sizer.append(tr);
        } else {
          updateRow(tr, row);
        }
        // sizer 从表头下方开始，行直接使用其在全量数据中的绝对偏移
        const transform = `translateY(${offsets[i]}px)`;
        if (tr.style.transform !== transform) tr.style.transform = transform;
      }

      if (desiredScroll !== undefined && scroller.scrollTop !== desiredScroll) {
        scroller.scrollTop = desiredScroll;
      }
    });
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
    sizer.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    selection = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    report(group + '区 · ' + selection, { selection });
  });

  scroller.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = indexById.get(selection) ?? 0;
    const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    selection = rows[next].id;
    const rowTop = offsets[next];
    const rowBottom = rowTop + heightOf(rows[next]);
    const contentTop = toContentY(scroller.scrollTop);
    const viewH = scroller.clientHeight || 410;
    let targetContent = contentTop;
    if (rowTop < contentTop) targetContent = rowTop;
    else if (rowBottom > contentTop + viewH) targetContent = rowBottom - viewH;
    render(toScrollY(targetContent));
    reportState();
  });

  button('locate', '定位到 121', () => {
    // 目标行被作废时保持当前选中，避免定位到不存在的记录
    if (indexById.has('R-0121')) selection = 'R-0121';
    render(toScrollY(offsets[indexById.get(selection)] ?? 0));
    reportState();
  });

  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
    // 锚点：包含当前内容滚动位置的行。记录它在滚动空间的位置（表头+数据偏移），
    // 数据变更后让该行的滚动空间位置不变，屏幕位置即保持不动。
    // 表头高度内 contentY 为负，不能截断，否则锚点会误判成第一行导致补记后跳屏
    const contentTop = toContentY(scroller.scrollTop);
    const anchorIndex = rows.length ? rowAt(contentTop) : -1;
    const anchorId = anchorIndex >= 0 ? rows[anchorIndex].id : null;
    const anchorRowScrollPos = anchorIndex >= 0 ? HEADER_HEIGHT + offsets[anchorIndex] : 0;
    const oldSelectionIndex = indexById.get(selection);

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

    rebuildIndex();

    // 锚点行新的滚动空间位置 - 它原先相对视口顶部的视觉距离（保持不变）
    let targetScroll;
    const newAnchorIndex = anchorId !== null ? indexById.get(anchorId) : undefined;
    if (newAnchorIndex !== undefined) {
      const newRowScrollPos = HEADER_HEIGHT + offsets[newAnchorIndex];
      const visualRel = anchorRowScrollPos - scroller.scrollTop;
      targetScroll = newRowScrollPos - visualRel;
    } else {
      const fallback = Math.min(anchorIndex, rows.length - 1);
      targetScroll = fallback >= 0 ? HEADER_HEIGHT + offsets[fallback] : 0;
    }

    // 选中行被作废时，收敛到最近的存活行，保证 aria-selected 始终有效
    if (!indexById.has(selection) && rows.length) {
      const fallbackIndex = Math.min(oldSelectionIndex ?? 0, rows.length - 1);
      selection = rows[fallbackIndex].id;
    }

    render(targetScroll);
    reportState();
  });

  rebuildIndex();
  render(0);
  reportState();
}
