export function fixture({ config, stage, button, report, metric }) {
  const view = document.createElement('div');
  view.className = 'scroller';
  stage.append(view);
  let round = 0;
  let key = 'A';
  let seen = [];
  const channelRows = new Map();
  let selected = 7;

  view.addEventListener('click', event => {
    const row = event.target.closest('[data-channel]');
    if (row) selected = Number(row.dataset.channel);
  });
  function redraw(packet) {
    if (packet.withdrawn) channelRows.delete(packet.channel);
    else channelRows.set(packet.channel, packet);
    seen.push(packet);
    const rows = [...channelRows.values()].sort((a, b) => a.channel - b.channel);
    const recent = seen.slice(-300);
    const counts = recent.reduce((totals, point) => {
      totals.total += point.value;
      totals.over += Number(point.value >= 180);
      return totals;
    }, { total: 0, over: 0 });
    const list = document.createElement('table');
    list.innerHTML = '<tr><th>通道</th><th>序号</th><th>读数</th></tr>';
    for (const row of rows) {
      const tr = list.insertRow();
      tr.dataset.channel = row.channel;
      tr.classList.toggle('active', row.channel === selected);
      for (const text of [row.channel, row.serial, row.value]) tr.insertCell().textContent = text;
    }
    const timeline = document.createElement('ol');
    for (const point of recent) {
      const item = document.createElement('li');
      item.textContent = point.key + '/' + point.round + ' · ' + point.serial + ' · ' + point.value;
      timeline.append(item);
    }
    view.replaceChildren(list, timeline);
    report(key + '组 · 已见 ' + seen.length + ' 点 · 超限 ' + counts.over, {
      received: seen.length, lastRound: packet.round, lastKey: packet.key, lastSerial: packet.serial, peak: Math.max(...recent.map(point => point.value)),
    });
  }
  async function open() {
    const currentRound = ++round;
    const currentKey = key;
    const response = await fetch('/api/feed?key=' + currentKey + '&round=' + currentRound);
    const stream = response.body.pipeThrough(new TextDecoderStream());
    let rest = '';
    for await (const part of stream) {
      const lines = (rest + part).split('\n');
      rest = lines.pop();
      metric('stream-render', () => {
        for (const line of lines) if (line) redraw(JSON.parse(line));
      });
    }
    report('本轮已结束 · ' + seen.length + ' 点', { ended: currentRound, received: seen.length });
  }
  button('run', '接收一轮', open);
  button('change', '切组并接收', () => {
    key = key === 'A' ? 'B' : 'A';
    seen = [];
    channelRows.clear();
    open();
  });
  report('等待接收');
}
