export function fixture({ config, stage, button, report, metric }) {
  const view = document.createElement('div');
  view.className = 'scroller';
  stage.append(view);

  // One RoundState per round; only the newest round may mutate the view.
  // Superseded rounds are snapshotted into archives for later lookup.
  function createRound(id, key) {
    return {
      id,
      key,
      records: new Map(),       // serial -> packet, the unique-serial record table
      rowByChannel: new Map(),  // channel -> table row element
      serialByChannel: new Map(), // channel -> serial currently shown in the row
      itemBySerial: new Map(),  // serial -> timeline element
      order: [],                // serials kept in true sampling order
      received: 0,              // unique records (duplicates never counted twice)
      peak: -Infinity,
      peakSerial: null,
      lastSerial: null,
      lastValue: null,
      over: 0,
      ended: false,
    };
  }

  const list = document.createElement('table');
  list.innerHTML = '<tr><th>通道</th><th>序号</th><th>读数</th></tr>';
  const timeline = document.createElement('ol');
  view.replaceChildren(list, timeline);

  let groupKey = 'A';
  let roundNo = 0;
  let active = null;
  let controller = null;
  const archives = new Map(); // round id -> archived summary
  let selected = 7;

  view.addEventListener('click', event => {
    const row = event.target.closest('[data-channel]');
    if (!row) return;
    selected = Number(row.dataset.channel);
    // Rows are reused across packets, so move the highlight immediately rather
    // than waiting for the next channel update to re-render it.
    const previous = list.querySelector('tr.active');
    if (previous) previous.classList.remove('active');
    row.classList.add('active');
  });

  function binaryInsertIndex(serial) {
    const order = active.order;
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[mid] < serial) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function renderRow(packet) {
    let tr = active.rowByChannel.get(packet.channel);
    if (packet.withdrawn) {
      if (tr) {
        tr.remove();
        active.rowByChannel.delete(packet.channel);
        active.serialByChannel.delete(packet.channel);
      }
      return;
    }
    if (!tr) {
      tr = document.createElement('tr');
      tr.dataset.channel = String(packet.channel);
      tr.insertCell();
      tr.insertCell();
      tr.insertCell();
      active.rowByChannel.set(packet.channel, tr);
      // Mounted rows stay ordered by channel; binary-search the insertion point
      // (index 0 is the header row). At most 36 channels, so this stays cheap.
      const mounted = list.rows;
      let lo = 1;
      let hi = mounted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (Number(mounted[mid].dataset.channel) < packet.channel) lo = mid + 1;
        else hi = mid;
      }
      const anchor = lo === mounted.length ? null : mounted[lo];
      list.insertBefore(tr, anchor);
    }
    active.serialByChannel.set(packet.channel, packet.serial);
    tr.cells[0].textContent = packet.channel;
    tr.cells[1].textContent = packet.serial;
    tr.cells[2].textContent = packet.value;
    tr.classList.toggle('active', packet.channel === selected);
  }

  function renderTimelineItem(packet) {
    const serial = packet.serial;
    let item = active.itemBySerial.get(serial);
    if (!item) {
      item = document.createElement('li');
      item.dataset.serial = String(serial);
      active.itemBySerial.set(serial, item);
      // Mount in sampling order. The window only holds the newest 300 serials,
      // so find the first mounted item whose serial is larger.
      let anchor = null;
      for (const child of timeline.children) {
        if (Number(child.dataset.serial) > serial) { anchor = child; break; }
      }
      timeline.insertBefore(item, anchor);
      // The visible log mirrors the old 300-point cap, in sampling order.
      while (timeline.children.length > 300) {
        const oldest = timeline.firstElementChild;
        active.itemBySerial.delete(Number(oldest.dataset.serial));
        oldest.remove();
      }
    }
    item.textContent = packet.key + '/' + packet.round + ' · ' + serial + ' · ' + packet.value;
  }

  // Ingest one already-authenticated packet. Returns true when it changed state.
  function ingest(packet) {
    const serial = packet.serial;
    if (active.records.has(serial)) return false; // retransmit / duplicate: keep first record
    active.records.set(serial, packet);
    active.received += 1;

    if (!packet.withdrawn) {
      if (packet.value > active.peak) {
        active.peak = packet.value;
        active.peakSerial = serial;
      }
      if (packet.value >= 180) active.over += 1;
      if (active.lastSerial === null || serial > active.lastSerial) {
        active.lastSerial = serial;
        active.lastValue = packet.value;
      }
    }

    const index = binaryInsertIndex(serial);
    active.order.splice(index, 0, serial);

    // Channel table reflects the highest-serial (true latest) sample per channel.
    const shownSerial = active.serialByChannel.get(packet.channel);
    if (packet.withdrawn || shownSerial === undefined || serial > shownSerial) renderRow(packet);
    renderTimelineItem(packet);
    return true;
  }

  function archiveData() {
    return archives.size ? JSON.stringify([...archives.entries()].map(([round, summary]) => ({ round, ...summary }))) : '';
  }

  function renderStatus(extra = {}) {
    const peak = active.peak === -Infinity ? null : active.peak;
    const data = {
      received: active.received,
      over: active.over,
      lastRound: active.id,
      lastKey: active.key,
      lastSerial: active.lastSerial ?? '',
      finalValue: active.lastValue ?? '',
      peakSerial: active.peakSerial ?? '',
      peak,
      ...extra,
    };
    if (archives.size) {
      data.archived = [...archives.keys()].join(',');
      data.archive = archiveData();
    }
    const text = active.key + '组 · 第' + active.id + '轮 · 已见 ' + active.received + ' 点 · 超限 ' + active.over;
    report(text, data);
  }

  function archiveRound(state) {
    if (!state) return;
    // Every superseded round is kept for look-back; `ended` tells whether it
    // finished naturally or was interrupted while still streaming.
    archives.set(state.id, {
      key: state.key,
      received: state.received,
      lastSerial: state.lastSerial,
      finalValue: state.lastValue,
      peak: state.peak === -Infinity ? null : state.peak,
      peakSerial: state.peakSerial,
      ended: state.ended,
    });
  }

  async function open() {
    // A new round supersedes whatever is still recording: abort the old
    // connection first so it can no longer push events, then snapshot it.
    if (controller) {
      archiveRound(active);
      controller.abort();
      controller = null;
    }
    roundNo += 1;
    const state = createRound(roundNo, groupKey);
    active = state;
    const currentController = new AbortController();
    controller = currentController;
    list.replaceChildren(list.firstElementChild);
    timeline.replaceChildren();
    renderStatus();

    let response;
    try {
      response = await fetch('/api/feed?key=' + state.key + '&round=' + state.id, {
        signal: currentController.signal,
      });
    } catch (error) {
      if (currentController.signal.aborted) return; // superseded while connecting
      renderStatus({ error: String(error) });
      return;
    }
    if (currentController !== controller) return;   // a newer round took over

    const stream = response.body.pipeThrough(new TextDecoderStream());
    let rest = '';
    try {
      for await (const part of stream) {
        const lines = (rest + part).split('\n');
        rest = lines.pop();
        metric('stream-render', () => {
          for (const line of lines) {
            if (!line) continue;
            const packet = JSON.parse(line);
            // Defence in depth: even a late event on a lingering stream is
            // rejected unless it belongs to the single active round.
            if (currentController !== controller || packet.round !== state.id || packet.key !== state.key) continue;
            ingest(packet);
          }
        });
        if (currentController !== controller) return;
        renderStatus();
      }
    } catch (error) {
      if (currentController.signal.aborted || currentController !== controller) return;
      renderStatus({ error: String(error) });
      return;
    }
    if (currentController !== controller) return;

    state.ended = true;
    report(state.key + '组 · 本轮已结束 · ' + state.received + ' 点', {
      ended: state.id,
      received: state.received,
      over: state.over,
      lastRound: state.id,
      lastKey: state.key,
      lastSerial: state.lastSerial ?? '',
      finalValue: state.lastValue ?? '',
      peak: state.peak === -Infinity ? null : state.peak,
      peakSerial: state.peakSerial ?? '',
      ...(archives.size ? { archived: [...archives.keys()].join(','), archive: archiveData() } : {}),
    });
  }

  button('run', '接收一轮', open);
  button('change', '切组并接收', () => {
    groupKey = groupKey === 'A' ? 'B' : 'A';
    open();
  });
  report('等待接收');
}
