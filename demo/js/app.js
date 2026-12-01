/*
 * app.js —— 应用状态与交互
 *
 * 身份模型：选中 / 焦点始终存记录的稳定 id（设备 D-xxxx 或分项 D-xxxx-Cxx），
 * 不存数组下标。筛选、排序、展开折叠后按 id 回找，找不到就按 rank 定位最近邻，
 * 因此不会“串到同一位置上的另一条”。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'device-check-demo-v1';
  const STATUS_ORDER = { fault: 0, warning: 1, pending: 2, normal: 3 };
  const STATUS_LABEL = Object.fromEntries(
    window.DemoData.STATUS_LIST.map((s) => [s.key, s.label])
  );

  const $ = (id) => document.getElementById(id);
  const els = {
    deviceCount: $('deviceCount'), seed: $('seed'), search: $('search'),
    statusFilter: $('statusFilter'), sortBy: $('sortBy'),
    expandAll: $('expandAll'), collapseAll: $('collapseAll'),
    save1: $('save1'), load1: $('load1'), save2: $('save2'), load2: $('load2'),
    slotMeta: $('slotMeta'), replayBtn: $('replayBtn'), logClear: $('logClear'),
    viewport: $('viewport'), layer: $('layer'), stats: $('stats'),
    notice: $('notice'), logBody: $('logBody'),
  };

  const state = {
    deviceCount: 1000,
    seed: 20261202,
    data: null,
    search: '',
    statusFilter: '',
    sortBy: 'id',
    expanded: new Set(),
    selectedKey: null,
    focusKey: null,
  };

  let list = null;
  let runner = null;
  let typeBuffer = '';
  let typeTimer = 0;

  /* ---------------- 存储 ---------------- */

  function loadStorage() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || { slots: {}, meta: {} };
    } catch (_) {
      return { slots: {}, meta: {} };
    }
  }
  function saveStorage(obj) {
    const cur = loadStorage();
    const next = Object.assign(cur, obj);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  }

  /* ---------------- 数据与行集合 ---------------- */

  function regenerate() {
    state.data = window.DemoData.generate(state.deviceCount, state.seed);
  }

  function itemTextHit(it, q) {
    if (!q) return true;
    return it.id.toLowerCase().includes(q) || it.name.toLowerCase().includes(q);
  }

  function buildRows() {
    const q = state.search.trim().toLowerCase();
    const f = state.statusFilter;
    const devices = state.data.devices.slice();

    if (state.sortBy === 'status') {
      devices.sort((a, b) =>
        (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || a.id.localeCompare(b.id));
    } else if (state.sortBy === 'name') {
      devices.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    }

    const rows = [];
    for (const d of devices) {
      const dText = !q
        || d.id.toLowerCase().includes(q)
        || d.name.toLowerCase().includes(q)
        || d.items.some((it) => itemTextHit(it, q));
      const dStatus = !f || d.status === f || d.items.some((it) => it.status === f);
      if (!dText || !dStatus) continue;

      // 搜索时自动展开命中分项；展开集合本身不被改动，清除搜索后恢复原视角
      const expanded = state.expanded.has(d.id) || q !== '';
      rows.push({ kind: 'device', key: d.id, rank: state.data.rankOf.get(d.id), device: d });

      if (expanded) {
        for (const it of d.items) {
          const iText = !q
            || itemTextHit(it, q)
            || d.id.toLowerCase().includes(q)
            || d.name.toLowerCase().includes(q);
          const iStatus = !f || it.status === f;
          if (iText && iStatus) {
            rows.push({ kind: 'item', key: it.id, rank: state.data.rankOf.get(it.id), item: it, device: d });
          }
        }
      }
    }
    return rows;
  }

  /**
   * 重建列表。
   * @param {boolean} keepAnchor true=锚点保持（同一记录尽量不动）；false=滚到顶部
   * @returns {{nearest: string|null, missingFocus: string|null}}
   */
  function rebuild(keepAnchor) {
    const rows = buildRows();
    const anchor = keepAnchor ? list.getAnchor() : null;
    const res = list.setRows(rows, anchor);

    // 焦点行被移走：按 rank 落到最接近的有效行并滚入可见区
    let missingFocus = null;
    if (state.focusKey != null && !list.getRow(state.focusKey)) {
      missingFocus = state.focusKey;
      const rank = state.data.rankOf.get(state.focusKey);
      const nearestKey = rank != null ? list.nearestKeyByRank(rank) : (rows[0] && rows[0].key) || null;
      state.focusKey = nearestKey;
      if (nearestKey) list.scrollToKey(nearestKey, 'nearest');
    }
    list.applyStates();
    updateStats();
    return { nearest: res.nearest, missingFocus };
  }

  /* ---------------- 行渲染 ---------------- */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  function hl(text) {
    const safe = esc(text);
    const q = state.search.trim();
    if (!q) return safe;
    const qe = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return safe.replace(new RegExp('(' + qe + ')', 'gi'), '<mark>$1</mark>');
  }

  function renderRow(row, el) {
    if (row.kind === 'device') {
      const d = row.device;
      const open = state.expanded.has(d.id) || state.search.trim() !== '';
      el.innerHTML =
        '<span class="twisty" data-act="toggle">' + (open ? '▼' : '▶') + '</span>' +
        '<span class="col-id">' + hl(d.id) + '</span>' +
        '<span class="col-name">' + hl(d.name) + '</span>' +
        '<span class="col-status"><span class="badge ' + d.status + '">' + STATUS_LABEL[d.status] + '</span></span>' +
        '<span class="col-rank">全集序号 #' + row.rank + '</span>';
    } else {
      const it = row.item;
      el.innerHTML =
        '<span class="col-id">' + hl(it.id) + '</span>' +
        '<div class="note">' +
          '<textarea rows="1" data-act="note" placeholder="加备注（本行会随之变高）">' + esc(it.note || '') + '</textarea>' +
          '<span class="hint">' + hl(it.name) + ' · 属于 ' + hl(row.device.name) + '</span>' +
        '</div>' +
        '<span class="col-status"><span class="badge ' + it.status + '">' + STATUS_LABEL[it.status] + '</span></span>' +
        '<span class="col-rank">全集序号 #' + row.rank + '</span>';
      const ta = el.querySelector('textarea');
      ta.addEventListener('input', () => {
        it.note = ta.value;
        ta.style.height = 'auto';
        ta.style.height = ta.scrollHeight + 'px'; // 行高变化由 ResizeObserver 捕获并保持锚点
      });
    }
    applyRowState(row, el);
  }

  function applyRowState(row, el) {
    el.classList.toggle('selected', row.key === state.selectedKey);
    el.classList.toggle('focused', row.key === state.focusKey);
  }

  /* ---------------- 选中 / 焦点 / 键盘 ---------------- */

  function selectFocus(key, scrollMode) {
    state.selectedKey = key;
    state.focusKey = key;
    if (scrollMode) list.scrollToKey(key, scrollMode);
    list.applyStates();
    updateStats();
  }

  function moveFocus(delta, pageMode) {
    const rows = list.rows;
    if (rows.length === 0) return;
    const curIdx = state.focusKey != null ? list.keyIndex.get(state.focusKey) : undefined;
    let idx = curIdx == null ? 0 : curIdx + delta;
    if (pageMode) {
      const snap = list.getVisibleSnapshot();
      idx = curIdx == null ? snap.firstIndex : curIdx + delta * Math.max(1, snap.visibleCount - 1);
    }
    idx = Math.max(0, Math.min(rows.length - 1, idx));
    const key = rows[idx].key;
    selectFocus(key, 'nearest');
    // 行可能还没经过 ResizeObserver 实测（缓存里有 96px 的旧行高时尤其明显），
    // 等一帧让 RO 回写真实高度后再校正一次，确保键盘目标真正在可见区；
    // 已在视口内时 nearest 不会产生滚动
    setTimeout(() => {
      if (state.focusKey === key) list.scrollToKey(key, 'nearest');
    }, 60);
  }

  function jumpToEdge(end) {
    const rows = list.rows;
    if (rows.length === 0) return;
    selectFocus(rows[end ? rows.length - 1 : 0].key, 'nearest');
  }

  function typeSearch(ch) {
    typeBuffer += ch.toLowerCase();
    clearTimeout(typeTimer);
    typeTimer = setTimeout(() => { typeBuffer = ''; }, 400);
    const rows = list.rows;
    const start = state.focusKey != null ? (list.keyIndex.get(state.focusKey) ?? -1) + 1 : 0;
    for (let pass = 0; pass < 2; pass++) {
      const from = pass === 0 ? start : 0;
      const to = pass === 0 ? rows.length : start;
      for (let i = from; i < to; i++) {
        const hay = rowSearchText(rows[i]);
        if (hay.includes(typeBuffer)) {
          selectFocus(rows[i].key, 'nearest');
          return;
        }
      }
    }
  }

  function rowSearchText(row) {
    if (row.kind === 'device') {
      return (row.device.id + ' ' + row.device.name).toLowerCase();
    }
    return (row.item.id + ' ' + row.item.name + ' ' + row.device.id + ' ' + row.device.name).toLowerCase();
  }

  function onKeyDown(ev) {
    if (ev.target.closest('input, textarea, select')) return;
    switch (ev.key) {
      case 'ArrowDown': ev.preventDefault(); moveFocus(1, false); break;
      case 'ArrowUp': ev.preventDefault(); moveFocus(-1, false); break;
      case 'PageDown': ev.preventDefault(); moveFocus(1, true); break;
      case 'PageUp': ev.preventDefault(); moveFocus(-1, true); break;
      case 'Home': ev.preventDefault(); jumpToEdge(false); break;
      case 'End': ev.preventDefault(); jumpToEdge(true); break;
      case 'Enter': {
        const row = state.focusKey && list.getRow(state.focusKey);
        if (row && row.kind === 'device') toggleDevice(row.device.id);
        break;
      }
      case 'Escape':
        typeBuffer = '';
        if (state.search) {
          state.search = '';
          els.search.value = '';
          rebuild(true);
        }
        break;
      default:
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          ev.preventDefault();
          typeSearch(ev.key);
        }
    }
  }

  /* ---------------- 展开折叠 ---------------- */

  function toggleDevice(deviceId) {
    if (state.expanded.has(deviceId)) state.expanded.delete(deviceId);
    else state.expanded.add(deviceId);
    rebuild(true);
  }

  function onRowActivate(row, ev) {
    if (ev.target.closest('textarea')) return; // 不打断备注输入
    if (row.kind === 'device' && ev.target.closest('[data-act="toggle"]')) {
      toggleDevice(row.device.id);
      return;
    }
    selectFocus(row.key, 'nearest');
  }

  /* ---------------- 提示条 ---------------- */

  function showNotice(html, type) {
    els.notice.innerHTML =
      '<button class="close" title="关闭">×</button>' + html;
    els.notice.className = 'notice' + (type === 'error' ? ' error' : '');
    els.notice.hidden = false;
    els.notice.querySelector('.close').addEventListener('click', () => {
      els.notice.hidden = true;
    });
  }

  /** 检查一组 id 在当前数据集中是否还存在，不存在则给出“定位最近行”提示 */
  function checkMissingIds(ids, contextLabel) {
    const missing = ids.filter((k) => k != null && !state.data.rankOf.has(k));
    if (missing.length === 0) {
      els.notice.removeAttribute('data-missing');
      return;
    }
    const rank = state.data.rankOf.has(missing[0]) ? null :
      guessRankFromId(missing[0]);
    const rows = list.rows;
    let nearestKey = rows.length ? rows[0].key : null;
    if (rank != null) nearestKey = list.nearestKeyByRank(rank);
    els.notice.dataset.missing = missing.join(',');
    showNotice(
      '<b>' + contextLabel + '</b>：保存的记录 ' +
      missing.slice(0, 3).map(esc).join('、') +
      (missing.length > 3 ? ' 等 ' + missing.length + ' 条' : '') +
      ' 在当前数据集（' + state.deviceCount + ' 台设备 / 种子 ' + state.seed +
      '）中已不存在。' +
      (nearestKey ? '<button data-jump="' + esc(nearestKey) + '">定位到最接近的有效行</button>' : ''),
      'error'
    );
    els.notice.querySelector('[data-jump]')?.addEventListener('click', (e) => {
      selectFocus(e.currentTarget.dataset.jump, 'center');
      els.notice.hidden = true;
    });
    if (state.selectedKey && !state.data.rankOf.has(state.selectedKey)) state.selectedKey = null;
    if (state.focusKey && !state.data.rankOf.has(state.focusKey)) state.focusKey = nearestKey;
  }

  /** id 里带序号，可据此估算它在原全集里的 rank，用于找最近邻 */
  function guessRankFromId(key) {
    const m = /^D-(\d+)(?:-C(\d+))?$/.exec(key);
    if (!m) return 0;
    const deviceIdx = Number(m[1]) - 1;
    // 不知道原设备分项数时，按平均 8 个分项估算，足够用于最近邻定位
    return m[2] ? deviceIdx * 9 + Number(m[2]) : deviceIdx * 9;
  }

  /* ---------------- 两套视角槽位 ---------------- */

  function slotSnapshot() {
    return {
      deviceCount: state.deviceCount,
      seed: state.seed,
      search: state.search,
      statusFilter: state.statusFilter,
      sortBy: state.sortBy,
      expanded: Array.from(state.expanded),
      selectedKey: state.selectedKey,
      focusKey: state.focusKey,
      anchor: list.getAnchor(),
      savedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
  }

  function saveSlot(n) {
    const store = loadStorage();
    store.slots[n] = slotSnapshot();
    // 最近保存/切换的槽位作为刷新后自动恢复的视角
    store.meta = Object.assign(store.meta || {}, { lastSlot: n });
    saveStorage(store);
    renderSlotMeta();
  }

  function loadSlot(n) {
    const store = loadStorage();
    const slot = store.slots[n];
    if (!slot) {
      showNotice('视角 ' + n + ' 还没有保存过。先点“保存视角 ' + n + '”。');
      return;
    }
    state.deviceCount = slot.deviceCount;
    state.seed = slot.seed;
    state.search = slot.search || '';
    state.statusFilter = slot.statusFilter || '';
    state.sortBy = slot.sortBy || 'id';
    state.expanded = new Set(slot.expanded || []);
    state.selectedKey = slot.selectedKey ?? null;
    state.focusKey = slot.focusKey ?? null;
    syncControls();
    regenerate();
    rebuild(false);
    if (slot.anchor) list.restoreAnchor(slot.anchor);
    list.applyStates();
    saveStorage({ meta: Object.assign(loadStorage().meta || {}, { lastSlot: n }) });
    checkMissingIds([slot.selectedKey, slot.focusKey], '视角 ' + n + ' 恢复');
    updateStats();
  }

  function renderSlotMeta() {
    const store = loadStorage();
    const parts = [1, 2].map((n) => {
      const s = store.slots[n];
      return '视角' + n + (s ? '：' + s.savedAt + '（' + s.deviceCount + '台）' : '：未保存');
    });
    els.slotMeta.textContent = parts.join('　');
  }

  function syncControls() {
    els.deviceCount.value = String(state.deviceCount);
    els.seed.value = String(state.seed);
    els.search.value = state.search;
    els.statusFilter.value = state.statusFilter;
    els.sortBy.value = state.sortBy;
  }

  /* ---------------- 统计栏 ---------------- */

  function updateStats() {
    const snap = list ? list.getVisibleSnapshot() : null;
    if (!snap) return;
    const range = snap.firstIndex < 0
      ? '空'
      : (snap.firstIndex + 1) + '–' + (snap.lastIndex + 1);
    els.stats.innerHTML =
      '<span>全集记录 <b>' + state.data.count + '</b></span>' +
      '<span>当前行集合 <b>' + snap.total + '</b></span>' +
      '<span>可见序号 <b>' + range + '</b></span>' +
      '<span>可见行数 <b>' + snap.visibleCount + '</b></span>' +
      '<span>已渲染 DOM 行 <b>' + snap.rendered + '</b></span>' +
      '<span>焦点 <b>' + (state.focusKey || '—') + '</b></span>' +
      '<span>选中 <b>' + (state.selectedKey || '—') + '</b></span>' +
      '<span>scrollTop <b>' + snap.scrollTop + '</b></span>';
  }

  /* ---------------- 重放门面 ---------------- */

  const replayApi = {
    resetForReplay() {
      state.deviceCount = 1000;
      state.seed = 20261202;
      state.search = '';
      state.statusFilter = '';
      state.sortBy = 'id';
      state.expanded = new Set();
      state.selectedKey = null;
      state.focusKey = null;
      syncControls();
      regenerate();
      els.viewport.scrollTop = 0;
      rebuild(false);
    },

    pickReplayTarget() {
      const d = state.data.devices[Math.min(50, state.data.devices.length - 1)];
      const item = d.items.find((it) => it.status !== 'fault') || d.items[0];
      const excludeStatus = window.DemoData.STATUS_LIST
        .map((s) => s.key).find((s) => s !== item.status);
      return {
        deviceId: d.id,
        itemId: item.id,
        itemStatus: item.status,
        excludeStatus,
      };
    },

    expandDevice(deviceId) {
      state.expanded.add(deviceId);
      rebuild(true);
    },

    selectAndFocus(key, mode) {
      selectFocus(key, mode);
    },

    isKeyVisible: (key) => list.isKeyVisible(key),
    rowExists: (key) => !!list.getRow(key),
    anchorInfo: () => {
      const a = list.getAnchor();
      return a ? { key: a.key, offset: Math.round(a.offset) } : { key: null, offset: 0 };
    },

    growRowsAboveBatches(targetKey, height, batchCount) {
      const target = list.getRow(targetKey);
      const before = list.rows.filter((r) => r.rank < target.rank);
      const sampleCount = Math.min(24, before.length);
      const picked = [];
      for (let i = 0; i < sampleCount; i++) {
        const idx = Math.floor((i + 0.5) * before.length / sampleCount);
        picked.push(before[idx].key);
      }
      const batches = [];
      const size = Math.ceil(picked.length / batchCount);
      for (let i = 0; i < batchCount; i++) {
        const changes = {};
        for (const key of picked.slice(i * size, (i + 1) * size)) changes[key] = height;
        batches.push(changes);
      }
      return batches;
    },

    applyHeightChanges: (changes) => list.applyHeightChanges(changes),

    setStatusFilter(s) {
      state.statusFilter = s;
      els.statusFilter.value = s;
      rebuild(true);
    },

    setSortBy(s) {
      state.sortBy = s;
      els.sortBy.value = s;
      rebuild(true);
    },

    scrollKeyIntoView: (key, mode) => list.scrollToKey(key, mode),

    snapshot() {
      const s = list.getVisibleSnapshot();
      return {
        firstVisibleIndex: s.firstIndex,
        firstVisibleKey: s.firstKey,
        focusKey: state.focusKey,
        selectedKey: state.selectedKey,
        renderedCount: s.rendered,
        visibleCount: s.visibleCount,
        totalRows: s.total,
        scrollTop: s.scrollTop,
      };
    },
  };

  /* ---------------- 事件绑定与启动 ---------------- */

  function bindEvents() {
    els.deviceCount.addEventListener('change', () => {
      state.deviceCount = Number(els.deviceCount.value);
      regenerate();
      const r = rebuild(false);
      checkMissingIds([state.selectedKey, state.focusKey], '数据集切换');
      saveStorage({ meta: { deviceCount: state.deviceCount, seed: state.seed } });
      if (r.nearest) updateStats();
    });
    els.seed.addEventListener('change', () => {
      state.seed = Number(els.seed.value);
      regenerate();
      rebuild(false);
      saveStorage({ meta: { deviceCount: state.deviceCount, seed: state.seed } });
    });
    let searchTimer = 0;
    els.search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.search = els.search.value;
        rebuild(true);
      }, 120);
    });
    els.statusFilter.addEventListener('change', () => {
      state.statusFilter = els.statusFilter.value;
      rebuild(true);
    });
    els.sortBy.addEventListener('change', () => {
      state.sortBy = els.sortBy.value;
      rebuild(true);
    });
    els.expandAll.addEventListener('click', () => {
      state.expanded = new Set(state.data.devices.map((d) => d.id));
      rebuild(true);
    });
    els.collapseAll.addEventListener('click', () => {
      state.expanded = new Set();
      rebuild(true);
    });
    els.save1.addEventListener('click', () => saveSlot('1'));
    els.save2.addEventListener('click', () => saveSlot('2'));
    els.load1.addEventListener('click', () => loadSlot('1'));
    els.load2.addEventListener('click', () => loadSlot('2'));
    els.viewport.addEventListener('keydown', onKeyDown);
    els.logClear.addEventListener('click', () => runner.clear());
    els.replayBtn.addEventListener('click', () => runner.run());
  }

  function init() {
    const stored = loadStorage();
    const meta = stored.meta || {};
    if (meta.deviceCount) state.deviceCount = meta.deviceCount;
    if (meta.seed) state.seed = meta.seed;

    regenerate();
    list = new window.VirtualList({
      viewport: els.viewport,
      layer: els.layer,
      renderRow,
      applyState: applyRowState,
      onRowActivate,
      onVisibleChange: updateStats,
    });
    runner = new window.ReplayRunner(replayApi, els.logBody);
    bindEvents();
    syncControls();
    rebuild(false);
    renderSlotMeta();

    // 刷新后自动恢复上次使用的视角；若其中记录已不存在，给出定位提示
    const lastSlot = meta.lastSlot && stored.slots[meta.lastSlot];
    if (lastSlot) loadSlot(meta.lastSlot);

    window.__demo = { state, replay: replayApi, get list() { return list; }, runner };

    if (location.search.includes('selfcheck=1')) {
      setTimeout(() => runner.run(), 200);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
