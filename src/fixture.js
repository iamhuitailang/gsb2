const OVER_LIMIT = 180;
const TIMELINE_LIMIT = 300;

export function fixture({ config, stage, button, report, metric }) {
  const view = document.createElement('div');
  view.className = 'scroller';
  stage.append(view);

  const list = document.createElement('table');
  const header = document.createElement('thead');
  header.innerHTML = '<tr><th>通道</th><th>序号</th><th>读数</th></tr>';
  const tbody = document.createElement('tbody');
  list.append(header, tbody);
  const timeline = document.createElement('ol');
  view.append(list, timeline);

  let round = 0;
  let key = 'A';
  let selected = 7;
  let controller = null;
  let generation = 0;

  // 唯一有效样本：序号 -> 最新观测，重复补发只覆盖、不重复计数
  const samples = new Map();
  // 通道 -> 该通道最新观测 / 表格行
  const channelRows = new Map();
  const rowEls = new Map();
  // 时间线窗口内的 li：序号 -> 元素
  const itemEls = new Map();
  let peak = -Infinity;
  let overCount = 0;
  let metricsDirty = false;

  let pending = [];
  let frameQueued = false;
  const drains = [];
  let lastPacket = null;

  function timelineText(point) {
    return point.key + '/' + point.round + ' · ' + point.serial + ' · ' + point.value;
  }

  function createRow(packet) {
    const tr = document.createElement('tr');
    tr.dataset.channel = String(packet.channel);
    tr.classList.toggle('active', packet.channel === selected);
    for (const text of [packet.channel, packet.serial, packet.value]) {
      tr.insertCell().textContent = text;
    }
    return tr;
  }

  function upsertRow(packet) {
    const existing = rowEls.get(packet.channel);
    if (existing) {
      existing.cells[1].textContent = packet.serial;
      existing.cells[2].textContent = packet.value;
      return;
    }
    const tr = createRow(packet);
    rowEls.set(packet.channel, tr);
    // 按通道号有序插入，最多 36 行，直接找第一个更大的通道
    let reference = null;
    for (const [channel, row] of rowEls) {
      if (channel > packet.channel) { reference = row; break; }
    }
    tbody.insertBefore(tr, reference);
  }

  function removeRow(channel) {
    rowEls.get(channel)?.remove();
    rowEls.delete(channel);
    channelRows.delete(channel);
  }

  function upsertItem(packet) {
    const existing = itemEls.get(packet.serial);
    if (existing) {
      existing.textContent = timelineText(packet);
      return;
    }
    const item = document.createElement('li');
    item.textContent = timelineText(packet);
    timeline.append(item);
    itemEls.set(packet.serial, item);
    if (itemEls.size > TIMELINE_LIMIT) {
      const oldestSerial = itemEls.keys().next().value;
      itemEls.get(oldestSerial).remove();
      itemEls.delete(oldestSerial);
    }
  }

  function removeItem(serial) {
    itemEls.get(serial)?.remove();
    itemEls.delete(serial);
  }

  function recomputeMetrics() {
    peak = -Infinity;
    overCount = 0;
    for (const point of samples.values()) {
      if (point.value > peak) peak = point.value;
      if (point.value >= OVER_LIMIT) overCount += 1;
    }
  }

  function applyPacket(packet) {
    lastPacket = packet;

    if (packet.withdrawn) {
      // 撤回：只有此前收录过的有效样本才需要移除
      if (!samples.has(packet.serial)) return;
      samples.delete(packet.serial);
      removeItem(packet.serial);
      const current = channelRows.get(packet.channel);
      if (current && current.serial === packet.serial) removeRow(packet.channel);
      metricsDirty = true;
      return;
    }

    const isNew = !samples.has(packet.serial);
    samples.set(packet.serial, packet);
    if (isNew) {
      // 接续的新观测计入累计峰值及超限时长，重复读数不重复计入
      if (packet.value > peak) peak = packet.value;
      if (packet.value >= OVER_LIMIT) overCount += 1;
      upsertItem(packet);
    } else {
      const item = itemEls.get(packet.serial);
      if (item) item.textContent = timelineText(packet);
    }
    channelRows.set(packet.channel, packet);
    upsertRow(packet);
  }

  function renderStatus() {
    report(key + '组 · 有效 ' + samples.size + ' 点 · 超限 ' + overCount, {
      received: samples.size,
      lastRound: lastPacket ? lastPacket.round : '',
      lastKey: lastPacket ? lastPacket.key : '',
      lastSerial: lastPacket ? lastPacket.serial : '',
      peak: Number.isFinite(peak) ? peak : '',
      over: overCount,
    });
  }

  function flush(gen) {
    if (gen !== generation) return;
    frameQueued = false;
    const batch = pending;
    pending = [];
    metric('stream-render', () => {
      for (const packet of batch) applyPacket(packet);
      if (metricsDirty) {
        recomputeMetrics();
        metricsDirty = false;
      }
      renderStatus();
    });
    const waiters = drains.splice(0);
    for (const resolve of waiters) resolve();
  }

  function scheduleFrame() {
    if (frameQueued) return;
    frameQueued = true;
    const gen = generation;
    requestAnimationFrame(() => flush(gen));
  }

  function drainFrame() {
    if (!frameQueued) return Promise.resolve();
    return new Promise(resolve => drains.push(resolve));
  }

  function resetView() {
    generation += 1;
    samples.clear();
    channelRows.clear();
    rowEls.clear();
    itemEls.clear();
    tbody.replaceChildren();
    timeline.replaceChildren();
    peak = -Infinity;
    overCount = 0;
    metricsDirty = false;
    pending = [];
    frameQueued = false;
    lastPacket = null;
    for (const resolve of drains.splice(0)) resolve();
  }

  view.addEventListener('click', event => {
    const row = event.target.closest('tr[data-channel]');
    if (!row || !tbody.contains(row)) return;
    const next = Number(row.dataset.channel);
    if (next === selected) return;
    rowEls.get(selected)?.classList.remove('active');
    selected = next;
    row.classList.add('active');
  });

  async function open() {
    // 同一通道只维持一路连接：新轮开始前中止上一路
    controller?.abort();
    const current = new AbortController();
    controller = current;
    const currentRound = ++round;
    const currentKey = key;
    resetView();

    let response;
    try {
      response = await fetch('/api/feed?key=' + encodeURIComponent(currentKey) + '&round=' + currentRound, {
        signal: current.signal,
      });
    } catch (error) {
      if (current.signal.aborted) return;
      report('连接失败');
      return;
    }
    const stream = response.body.pipeThrough(new TextDecoderStream());
    let rest = '';
    try {
      for await (const part of stream) {
        const lines = (rest + part).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          if (line) pending.push(JSON.parse(line));
        }
        scheduleFrame();
      }
      await drainFrame();
    } catch (error) {
      if (current.signal.aborted) return;
      throw error;
    }
    if (current.signal.aborted) return;

    report('本轮已结束 · ' + samples.size + ' 点', {
      ended: currentRound,
      received: samples.size,
      lastKey: currentKey,
      peak: Number.isFinite(peak) ? peak : '',
      over: overCount,
    });
  }

  button('run', '接收一轮', open);
  button('change', '切组并接收', () => {
    key = key === 'A' ? 'B' : 'A';
    open();
  });
  report('等待接收');
}
