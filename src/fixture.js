export function fixture({ config, stage, button, report, metric }) {
  const view = document.createElement('div');
  view.className = 'scroller';
  stage.append(view);

  // 读数表与时间线只创建一次，之后按变更增量更新，避免整屏重建闪动。
  const list = document.createElement('table');
  const tableHead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const title of ['通道', '序号', '读数']) {
    const th = document.createElement('th');
    th.textContent = title;
    headRow.append(th);
  }
  tableHead.append(headRow);
  const tableBody = document.createElement('tbody');
  list.append(tableHead, tableBody);
  const timeline = document.createElement('ol');
  view.replaceChildren(list, timeline);

  const TIMELINE_LIMIT = 300;
  let round = 0;
  let key = 'A';
  let controller = null;
  let selected = 7;
  let channelRows = new Map();   // channel -> 当前可见读数包
  let rowElements = new Map();   // channel -> 读数表行节点
  let tombstones = new Set();    // 本轮已撤回的通道，晚到的旧观测一律丢弃，不允许复活
  let recent = [];               // 时间线滑动窗口（纯数据，最多 TIMELINE_LIMIT 条）
  let withdrawnCount = 0;
  let lastPacket = null;

  // 同一网络任务内累计的 DOM 变更，flush 时一次性落地，避免逐包写 DOM 累积成长任务。
  let flushScheduled = false;
  let generation = 0;          // 每开一轮自增，用于让旧轮挂起的 flush 失效
  let flushGeneration = 0;     // 当前挂起 flush 所属的轮次
  const rowUpserts = new Map();  // channel -> packet（新增或更新）
  const rowRemovals = new Set(); // channel
  const timelineAdds = [];       // 新建时间线条目的 packet
  const timelineUpdates = new Map(); // channel -> 最新 packet（同通道读数更新）
  const removedChannels = new Set(); // 本任务撤回的通道，时间线按通道剔除
  let selectionDirty = false;

  view.addEventListener('click', event => {
    const row = event.target.closest('[data-channel]');
    if (!row || !tableBody.contains(row)) return;
    selected = Number(row.dataset.channel);
    applySelection();
  });

  function applySelection() {
    for (const tr of tableBody.rows) {
      tr.classList.toggle('active', Number(tr.dataset.channel) === selected);
    }
  }

  // 选中通道被撤回后，选中项改挂到距离最近的可见通道；没有可见行则取消选中。
  function reconcileSelection() {
    if (selected === null || channelRows.has(selected)) return;
    const channels = [...channelRows.keys()].sort((a, b) => a - b);
    selected = channels.length
      ? channels.reduce((best, ch) =>
          Math.abs(ch - selected) < Math.abs(best - selected) ? ch : best)
      : null;
    selectionDirty = true;
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    flushGeneration = generation;
    queueMicrotask(flush);
  }

  // 撤回是独立修订：先改纯数据状态并登记 DOM 变更，旧值不复活。
  function withdraw(channel) {
    if (tombstones.has(channel)) return;
    tombstones.add(channel);
    withdrawnCount += 1;
    if (channelRows.delete(channel)) {
      rowUpserts.delete(channel);
      rowRemovals.add(channel);
    }
    recent = recent.filter(packet => packet.channel !== channel);
    removedChannels.add(channel);
    reconcileSelection();
  }

  function ingest(packet) {
    if (packet.withdrawn) {
      withdraw(packet.channel);
    } else if (!tombstones.has(packet.channel)) {
      // 重复/乱序补发只更新同通道当前读数；已撤回通道的晚到观测直接丢弃，旧值不复活。
      const previous = channelRows.get(packet.channel);
      channelRows.set(packet.channel, packet);
      rowRemovals.delete(packet.channel);
      rowUpserts.set(packet.channel, packet);
      if (!previous) {
        recent.push(packet);
        timelineAdds.push(packet);
      } else {
        // 同通道读数更新：替换时间线窗口内的条目引用，并登记 DOM 节点更新。
        const index = recent.findIndex(item => item.channel === packet.channel);
        if (index !== -1) recent[index] = packet;
        timelineUpdates.set(packet.channel, packet);
      }
    }
    lastPacket = packet;
    scheduleFlush();
  }

  // 把本任务累计的所有变更一次性同步到 DOM，布局/样式失效只发生一轮。
  function flush() {
    flushScheduled = false;
    // 新轮已开启（resetView 会撤销挂起刷新）时，旧轮的变更一律丢弃，避免污染新视图。
    if (flushGeneration !== generation) return;

    // 数据窗口与 DOM 时间线统一裁到上限，撤回通道已在 ingest 阶段从 recent 剔除。
    if (recent.length > TIMELINE_LIMIT) recent.splice(0, recent.length - TIMELINE_LIMIT);
    const overCount = recent.reduce((total, packet) => total + Number(packet.value >= 180), 0);

    // 时间线：先剔除撤回通道的所有条目，再改写同通道更新项，最后批量追加新通道条目。
    if (removedChannels.size) {
      for (const item of timeline.querySelectorAll('li')) {
        if (removedChannels.has(Number(item.dataset.channel))) item.remove();
      }
      removedChannels.clear();
    }
    for (const [channel, packet] of timelineUpdates) {
      const item = timeline.querySelector('li[data-channel="' + channel + '"]');
      if (item) {
        item.dataset.serial = packet.serial;
        item.textContent = packet.key + '/' + packet.round + ' · ' + packet.serial + ' · ' + packet.value;
      }
    }
    timelineUpdates.clear();
    for (const packet of timelineAdds) {
      const item = document.createElement('li');
      item.dataset.channel = packet.channel;
      item.dataset.serial = packet.serial;
      item.textContent = packet.key + '/' + packet.round + ' · ' + packet.serial + ' · ' + packet.value;
      timeline.append(item);
    }
    timelineAdds.length = 0;
    while (timeline.children.length > TIMELINE_LIMIT) {
      timeline.firstElementChild.remove();
    }

    // 读数表：移除被撤回通道，再统一 upsert（新增按通道有序插入）。
    for (const channel of rowRemovals) {
      rowElements.get(channel)?.remove();
      rowElements.delete(channel);
    }
    rowRemovals.clear();
    for (const [channel, packet] of rowUpserts) {
      const existing = rowElements.get(channel);
      if (existing) {
        existing.cells[1].textContent = packet.serial;
        existing.cells[2].textContent = packet.value;
      } else {
        const tr = document.createElement('tr');
        tr.dataset.channel = channel;
        tr.classList.toggle('active', channel === selected);
        for (const text of [channel, packet.serial, packet.value]) tr.insertCell().textContent = text;
        let anchor = tableBody.firstElementChild;
        while (anchor && Number(anchor.dataset.channel) < channel) anchor = anchor.nextElementSibling;
        tableBody.insertBefore(tr, anchor);
        rowElements.set(channel, tr);
      }
    }
    rowUpserts.clear();
    if (selectionDirty) {
      selectionDirty = false;
      applySelection();
    }
    updateStatus(overCount);
  }

  function updateStatus(overCount, ended = false) {
    const channels = [...channelRows.keys()].sort((a, b) => a - b);
    const accepted = channels.length;
    // 深度范围依当前可见通道；峰值/超限依时间线窗口内的当前可见记录，撤回通道不参与。
    const peak = recent.reduce((max, packet) => Math.max(max, packet.value), 0);
    const range = channels.length ? channels[0] + '–' + channels[channels.length - 1] : '—';
    const headline = ended ? '本轮已结束 · ' : '';
    report(headline + key + '组 · 已见 ' + accepted + ' 点 · 超限 ' + overCount + ' · 深度 ' + range, {
      received: accepted,
      withdrawn: withdrawnCount,
      visible: accepted,
      depthMin: channels.length ? channels[0] : '',
      depthMax: channels.length ? channels[channels.length - 1] : '',
      selected: selected ?? '',
      peak,
      lastRound: lastPacket?.round ?? '',
      lastKey: lastPacket?.key ?? '',
      lastSerial: lastPacket?.serial ?? '',
      ...(ended ? { ended: round } : {}),
    });
  }

  function resetView() {
    // 作废任何旧轮挂起的 flush，防止其在清空后回写。
    generation += 1;
    flushScheduled = false;
    channelRows = new Map();
    rowElements = new Map();
    tombstones = new Set();
    recent = [];
    withdrawnCount = 0;
    lastPacket = null;
    selected = 7;
    rowUpserts.clear();
    rowRemovals.clear();
    timelineAdds.length = 0;
    timelineUpdates.clear();
    removedChannels.clear();
    selectionDirty = false;
    tableBody.replaceChildren();
    timeline.replaceChildren();
  }

  async function open() {
    const token = ++round;
    // 每组同一时刻只维持一条读数连接：开启新轮前中止上一轮。
    controller?.abort();
    const current = new AbortController();
    controller = current;
    resetView();
    try {
      const response = await fetch('/api/feed?key=' + key + '&round=' + token, {
        signal: current.signal,
      });
      const stream = response.body.pipeThrough(new TextDecoderStream());
      let rest = '';
      for await (const part of stream) {
        const lines = (rest + part).split('\n');
        rest = lines.pop();
        // 数据处理在测量内逐包完成；DOM 写入由 flush 收敛到微任务，避免长任务。
        metric('stream-render', () => {
          for (const line of lines) {
            if (!line) continue;
            try {
              ingest(JSON.parse(line));
            } catch {
              // 跳过坏行，保持流不中断。
            }
          }
        });
      }
      if (round === token && controller === current) {
        if (flushScheduled) await new Promise(resolve => queueMicrotask(resolve));
        const overCount = recent.reduce((total, packet) => total + Number(packet.value >= 180), 0);
        updateStatus(overCount, true);
      }
    } catch (error) {
      if (error.name !== 'AbortError' && round === token && controller === current) {
        report('连接中断 · 已见 ' + channelRows.size + ' 点', { received: channelRows.size });
      }
    }
  }

  button('run', '接收一轮', open);
  button('change', '切组并接收', () => {
    key = key === 'A' ? 'B' : 'A';
    open();
  });
  report('等待接收');
}
