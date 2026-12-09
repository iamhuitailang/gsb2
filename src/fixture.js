export function fixture({ config, stage, button, report, metric }) {
  const view = document.createElement('div');
  view.className = 'scroller';
  stage.append(view);

  const CHANNELS = 36;
  const TIMELINE_LIMIT = 300;

  let round = 0;
  let key = 'A';
  let selected = 7;
  let connection = null;
  let running = null;

  // 每一轮回放的状态,切组或重开时整体重置
  let table;
  let timeline;
  let packets;        // 序号 -> 数据点(按序号去重,每个序号只保留一条)
  let channelRows;    // 通道 -> 最新数据点
  let rowCells;       // 通道 -> 表格行单元格
  let timelineItems;  // 序号 -> 时间线节点(用于撤回和淘汰)
  let timelineOrder;  // 时间线窗口内的序号,按到达顺序
  let contiguous;     // 已从 1 连续收到的最大序号,断点续传的起点
  let received;       // 去重后的变化次数
  let dirtyChannels;  // 待刷新的表格行
  let pendingSerials; // 待追加的时间线序号
  let lastPacket;
  let renderQueued = false;

  function resetRound() {
    packets = new Map();
    channelRows = new Map();
    rowCells = new Map();
    timelineItems = new Map();
    timelineOrder = [];
    contiguous = 0;
    received = 0;
    dirtyChannels = new Set();
    pendingSerials = [];
    lastPacket = null;
    table = document.createElement('table');
    table.innerHTML = '<tr><th>通道</th><th>序号</th><th>读数</th></tr>';
    timeline = document.createElement('ol');
    view.replaceChildren(table, timeline);
  }

  view.addEventListener('click', event => {
    const row = event.target.closest('[data-channel]');
    if (!row) return;
    selected = Number(row.dataset.channel);
    for (const entry of rowCells.values()) {
      const active = Number(entry.row.dataset.channel) === selected;
      entry.row.classList.toggle('active', active);
      entry.row.setAttribute('aria-selected', String(active));
    }
  });

  function ensureRow(channel) {
    let entry = rowCells.get(channel);
    if (entry) return entry;
    let index = table.rows.length;
    for (let i = 1; i < table.rows.length; i++) {
      if (Number(table.rows[i].dataset.channel) > channel) { index = i; break; }
    }
    const row = table.insertRow(index);
    row.dataset.channel = channel;
    const active = channel === selected;
    row.classList.toggle('active', active);
    row.setAttribute('aria-selected', String(active));
    const cells = [row.insertCell(), row.insertCell(), row.insertCell()];
    cells[0].textContent = channel;
    entry = { row, serial: cells[1], value: cells[2] };
    rowCells.set(channel, entry);
    return entry;
  }

  function ingest(packet) {
    if (packet.withdrawn) {
      if (!packets.delete(packet.serial)) return;
      received--;
      channelRows.delete(packet.channel);
      dirtyChannels.add(packet.channel);
      const item = timelineItems.get(packet.serial);
      if (item) {
        timelineItems.delete(packet.serial);
        item.remove();
        const at = timelineOrder.indexOf(packet.serial);
        if (at !== -1) timelineOrder.splice(at, 1);
      }
      return;
    }
    if (packets.has(packet.serial)) return; // 重复序号只算一次
    packets.set(packet.serial, packet);
    received++;
    while (packets.has(contiguous + 1)) contiguous++;
    channelRows.set(packet.channel, packet);
    dirtyChannels.add(packet.channel);
    pendingSerials.push(packet.serial);
    lastPacket = packet;
  }

  function render() {
    renderQueued = false;
    if (!dirtyChannels.size && !pendingSerials.length) return;
    metric('stream-render', () => {
      for (const channel of dirtyChannels) {
        const packet = channelRows.get(channel);
        if (!packet) {
          const entry = rowCells.get(channel);
          if (entry) { entry.row.remove(); rowCells.delete(channel); }
          continue;
        }
        const entry = ensureRow(channel);
        entry.serial.textContent = packet.serial;
        entry.value.textContent = packet.value;
      }
      dirtyChannels.clear();
      for (const serial of pendingSerials) {
        const packet = packets.get(serial);
        if (!packet) continue;
        const item = document.createElement('li');
        item.dataset.serial = serial;
        item.textContent = packet.key + '/' + packet.round + ' · ' + packet.serial + ' · ' + packet.value;
        timelineItems.set(serial, item);
        timelineOrder.push(serial);
        timeline.append(item);
      }
      pendingSerials = [];
      while (timelineOrder.length > TIMELINE_LIMIT) {
        const serial = timelineOrder.shift();
        timelineItems.delete(serial);
        timeline.firstElementChild.remove();
      }
      let total = 0;
      let over = 0;
      let peak = 0;
      for (const serial of timelineOrder) {
        const value = packets.get(serial).value;
        total += value;
        if (value >= 180) over++;
        if (value > peak) peak = value;
      }
      if (lastPacket) {
        report(key + '组 · 已见 ' + received + ' 点 · 超限 ' + over, {
          received, lastRound: lastPacket.round, lastKey: lastPacket.key,
          lastSerial: lastPacket.serial, peak,
        });
      }
    });
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(render);
  }

  async function open() {
    const currentRound = ++round;
    const currentKey = key;
    // 同一时刻只保留一条进行中的连接:先取消上一轮,并等它彻底收尾
    if (connection) connection.abort();
    const previous = running;
    if (previous) await previous.catch(() => {});
    if (currentRound !== round) return; // 等待期间又开了新一轮
    const controller = new AbortController();
    connection = controller;
    resetRound();
    const done = (async () => {
      try {
        for (;;) {
          const before = received;
          const response = await fetch(
            '/api/feed?key=' + currentKey + '&round=' + currentRound + '&after=' + contiguous,
            { signal: controller.signal },
          );
          const stream = response.body.pipeThrough(new TextDecoderStream());
          let rest = '';
          for await (const part of stream) {
            if (currentRound !== round) return;
            const lines = (rest + part).split('\n');
            rest = lines.pop();
            for (const line of lines) if (line) ingest(JSON.parse(line));
            scheduleRender();
          }
          if (currentRound !== round) return;
          // 断点续传:从已连续收到的序号之后补齐,没有新数据说明已经收全
          if (received === before) break;
        }
      } catch (error) {
        if (error && error.name === 'AbortError') return;
        throw error;
      } finally {
        if (connection === controller) connection = null;
      }
      render();
      report('本轮已结束 · ' + received + ' 点', { ended: currentRound, received });
    })();
    running = done;
    await done;
    if (running === done) running = null;
  }

  button('run', '接收一轮', open);
  button('change', '切组并接收', () => {
    key = key === 'A' ? 'B' : 'A';
    open();
  });
  resetRound();
  report('等待接收');
}
