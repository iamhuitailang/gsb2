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

  function render() {
    const scrollTop = scroller.scrollTop;
    metric('list-render', () => {
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>编号</th><th>记录</th><th>读数</th></tr></thead>';
      const body = table.createTBody();
      for (const row of rows) {
        const tr = body.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-selected', String(row.id === selection));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = row.name + row.text;
        tr.insertCell().textContent = row.value;
        if (row.text) tr.style.height = '96px';
      }
      scroller.replaceChildren(table);
      scroller.scrollTop = scrollTop;
    });
    report(group + '区 · ' + rows.length + ' 条 · ' + selection, { group, selection, total: rows.length });
  }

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
    selection = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)))].id;
    render();
    scroller.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  });

  button('locate', '定位到 121', () => {
    selection = 'R-0121';
    render();
    scroller.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'start' });
  });
  const labels = ['接收补记', '接收说明', '同步作废', '按风险更新', '切换区'];
  button('change', labels[config.mode], () => {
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
    render();
  });
  render();
}
