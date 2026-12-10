export function fixture({ config, stage, button, report, metric }) {
  const scroller = document.createElement('div');
  scroller.className = 'scroller';
  scroller.tabIndex = 0;
  scroller.setAttribute('aria-label', config.unit);
  stage.append(scroller);

  const ROW_H = 39; // 普通行高，与样式表 tr{height:39px} 一致
  const TALL_H = 96; // 带说明的行高
  const MAX_NODES = 100; // 行节点上限（要求 120 以内，含表头）
  const OVERSCAN = 480; // 视口上下多渲染的像素，保证滚动顺滑

  const original = Array.from({ length: 2400 }, (_, i) => ({
    id: 'R-' + String(i + 1).padStart(4, '0'), name: config.unit + ' ' + (i + 1),
    value: (i * 79 + 3) % 1001, text: '',
  }));

  // 每个区独立维护自己的列表、选中项和滚动位置。
  // 两区编号允许相同，状态一律按区存取，绝不用编号跨区对应。
  const zones = {
    A: { rows: original.slice(), selection: 'R-0121', scrollTop: 0 },
    B: null, // 首次切到 B 区时才构建
  };
  let group = 'A';
  let zone = zones.A;

  // 行高前缀和：普通行 39px、说明行 96px，用于按像素定位行号
  let offsets = [];
  let total = 0;
  function measure() {
    const rows = zone.rows;
    offsets = new Array(rows.length + 1);
    let acc = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = acc;
      acc += rows[i].text ? TALL_H : ROW_H;
    }
    offsets[rows.length] = acc;
    total = acc;
  }

  // 二分：偏移量 y 落在哪一行（最后一个 offsets[i] <= y 的 i）
  function indexAt(y) {
    let lo = 0, hi = zone.rows.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  const sizer = document.createElement('div');
  sizer.style.position = 'relative';
  sizer.style.width = '100%';
  scroller.append(sizer);

  // 虚拟列表：只渲染视口附近的行，整体高度由 sizer 撑开
  function render() {
    metric('list-render', () => {
      const viewH = scroller.clientHeight;
      const top = Math.max(0, scroller.scrollTop - OVERSCAN);
      const bottom = scroller.scrollTop + viewH + OVERSCAN;
      const start = indexAt(top);
      let end = Math.min(zone.rows.length, indexAt(bottom) + 1);
      if (end - start > MAX_NODES) end = start + MAX_NODES;
      sizer.style.height = total + 'px';
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>编号</th><th>记录</th><th>读数</th></tr></thead>';
      table.style.position = 'absolute';
      table.style.left = '0';
      table.style.top = offsets[start] + 'px';
      const body = table.createTBody();
      for (let i = start; i < end; i++) {
        const row = zone.rows[i];
        const tr = body.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-selected', String(row.id === zone.selection));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.name + row.text;
        tr.insertCell().textContent = row.value;
        if (row.text) tr.style.height = TALL_H + 'px';
      }
      sizer.replaceChildren(table);
    });
    report(group + '区 · ' + zone.rows.length + ' 条 · ' + zone.selection,
      { group, selection: zone.selection, total: zone.rows.length });
  }

  // 滚动时按帧重渲染，每次任务只挂约几十行
  let ticking = false;
  scroller.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; render(); });
  });

  scroller.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    sizer.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    zone.selection = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    report(group + '区 · ' + zone.selection, { selection: zone.selection });
  });

  // 键盘顺序以当前区的列表为准
  scroller.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const rows = zone.rows;
    const index = rows.findIndex(row => row.id === zone.selection);
    const next = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    zone.selection = rows[next].id;
    const viewH = scroller.clientHeight;
    if (offsets[next] < scroller.scrollTop) scroller.scrollTop = offsets[next];
    else if (offsets[next + 1] > scroller.scrollTop + viewH) scroller.scrollTop = offsets[next + 1] - viewH;
    render();
  });

  button('locate', '定位到 121', () => {
    zone.selection = 'R-0121';
    const index = zone.rows.findIndex(row => row.id === zone.selection);
    if (index >= 0) scroller.scrollTop = offsets[index];
    render();
  });

  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
    if (config.mode === 0) {
      const inserts = Array.from({ length: 37 }, (_, i) => ({ id: 'N-' + (i + 1), name: '新到 ' + config.unit, value: 12 + i, text: '' }));
      zone.rows = [...inserts, ...zone.rows];
    } else if (config.mode === 1) {
      zone.rows = zone.rows.map((row, i) => i >= 80 && i < 118 ? { ...row, text: ' · 说明更新，待核对上次测值和现场复测' } : row);
    } else if (config.mode === 2) {
      zone.rows = zone.rows.filter((_, i) => i < 90 || i > 120);
    } else if (config.mode === 3) {
      zone.rows = zone.rows.toSorted((a, b) => b.value - a.value);
    } else {
      // 切换区：先记住本区位置，再恢复目标区自己的断面
      zone.scrollTop = scroller.scrollTop;
      group = group === 'A' ? 'B' : 'A';
      if (!zones.B) {
        zones.B = {
          rows: original.toReversed().map(row => ({ ...row, value: row.value * 2 })),
          selection: 'R-0121', scrollTop: 0,
        };
      }
      zone = zones[group];
      measure();
      sizer.style.height = total + 'px'; // 先撑开高度，恢复位置才不被钳制
      scroller.scrollTop = zone.scrollTop;
      render();
      return;
    }
    measure();
    render();
  });

  measure();
  render();
}
