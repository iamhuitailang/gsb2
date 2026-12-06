/* 应用层:DOM 渲染与交互、保存编排、场景脚本、localStorage 持久化。 */
(function () {
  'use strict';

  var STORAGE_KEY = 'inspection-demo-v1';
  var LOG_LIMIT = 200;

  var Store = window.Store;
  var MockNetwork = window.MockNetwork;
  var OPTION_LABEL = {};
  window.OPTIONS.forEach(function (o) { OPTION_LABEL[o.value] = o.label; });

  /* ---------------- 持久化状态 ---------------- */
  function defaultState() {
    return { version: 1, currentDeviceId: window.DEVICES[0].id, devices: {}, log: [] };
  }

  function loadState() {
    var s = defaultState();
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.devices) {
          s.devices = parsed.devices;
          s.log = Array.isArray(parsed.log) ? parsed.log : [];
          if (parsed.currentDeviceId) s.currentDeviceId = parsed.currentDeviceId;
        }
      }
    } catch (e) {
      console.warn('读取本地草稿失败,使用空状态', e);
    }
    // inflight 是瞬时态:刷新后旧请求已不存在,统一归零,避免永久「保存中」。
    // lastSentVer 为后加字段,旧存档缺省时补 0。
    Object.keys(s.devices).forEach(function (dId) {
      var dev = s.devices[dId];
      if (dev && dev.items) {
        Object.keys(dev.items).forEach(function (iId) {
          var itemEntry = dev.items[iId];
          itemEntry.inflight = 0;
          if (typeof itemEntry.lastSentVer !== 'number') itemEntry.lastSentVer = 0;
        });
      }
    });
    return s;
  }

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch (e) { console.warn('写入本地草稿失败', e); }
  }

  var state = loadState();
  var network = new MockNetwork({ mode: 'manual', delay: 900 });

  /* ---------------- 小工具 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function hhmmss(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function valueLabel(v) { return v == null ? '—' : OPTION_LABEL[v]; }
  function currentDevice() {
    return window.DEVICES.find(function (d) { return d.id === state.currentDeviceId; }) || window.DEVICES[0];
  }
  function devState(deviceId) {
    if (!state.devices[deviceId]) state.devices[deviceId] = { items: {}, selectedId: null };
    return state.devices[deviceId];
  }
  function it(deviceId, itemId) { return Store.entry(state, deviceId, itemId); }

  function toast(msg) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2200);
  }

  function log(kind, msg) {
    state.log.unshift({ t: hhmmss(new Date()), kind: kind, msg: msg });
    if (state.log.length > LOG_LIMIT) state.log.length = LOG_LIMIT;
    persist();
    renderLog();
  }

  /* 场景断言:不通过也只记录,不打断演示。 */
  function expect(cond, msg) {
    if (cond) log('ok', '断言通过:' + msg);
    else log('err', '断言失败:' + msg);
  }

  /* ================================================================
   * 渲染:示意图
   * ================================================================ */
  function svgAttrs(attrs) {
    return Object.keys(attrs).map(function (k) {
      var v = attrs[k];
      return k + '="' + (v === true ? 'true' : esc(v)) + '"';
    }).join(' ');
  }

  function renderDiagram() {
    var device = currentDevice();
    var devSel = devState(device.id);
    var html = ['<svg viewBox="' + device.viewBox.join(' ') + '" role="img" aria-label="' + esc(device.name) + '示意图">'];
    device.shapes.forEach(function (shape) {
      html.push('<' + shape.tag + ' ' + svgAttrs(shape.attrs) + '>' +
        (shape.text ? esc(shape.text) : '') + '</' + shape.tag + '>');
    });
    device.markers.forEach(function (m) {
      var entry = it(device.id, m.id);
      var status = Store.getStatus(entry);
      var cls = ['marker', status];
      if (devSel.selectedId === m.id) cls.push('selected');
      html.push('<g class="' + cls.join(' ') + '" data-item="' + m.id + '" tabindex="0" role="button" aria-label="编号' + m.id + '">');
      html.push('<circle class="ring" cx="' + m.x + '" cy="' + m.y + '" r="17"></circle>');
      html.push('<text x="' + m.x + '" y="' + m.y + '">' + m.id + '</text>');
      html.push('</g>');
    });
    html.push('</svg>');
    $('#diagram').innerHTML = html.join('');
    $('#diagramTitle').textContent = device.name + ' · 示意图(点击编号定位表单)';

    $all('.marker', $('#diagram')).forEach(function (g) {
      g.addEventListener('click', function () { selectItem(g.getAttribute('data-item'), true); });
      g.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectItem(g.getAttribute('data-item'), true); }
      });
    });
  }

  function refreshMarker(itemId) {
    var device = currentDevice();
    var g = $('.marker[data-item="' + itemId + '"]', $('#diagram'));
    if (!g) return;
    var status = Store.getStatus(it(device.id, itemId));
    // SVG 元素的 className 是只读 SVGAnimatedString,必须走 setAttribute。
    g.setAttribute('class', 'marker ' + status +
      (devState(device.id).selectedId === itemId ? ' selected' : ''));
  }

  /* ================================================================
   * 渲染:表单
   * ================================================================ */
  function statusMessage(entry) {
    var s = Store.getStatus(entry);
    if (s === 'saving') {
      var extra = entry.draftVer > entry.lastSentVer ? ',另有未发送的新版本' : '';
      return '保存中…(进行中请求 ' + entry.inflight + ' 个' + extra + ')';
    }
    if (s === 'error') return entry.lastError || '保存失败';
    if (s === 'dirty') return '待保存(草稿尚未确认)';
    if (s === 'synced') return '已同步';
    return '未填写';
  }

  function renderForm() {
    var device = currentDevice();
    var devSel = devState(device.id);
    var html = device.items.map(function (item) {
      var entry = it(device.id, item.id);
      var status = Store.getStatus(entry);
      var canSave = Store.canSave(state, device.id, item.id);
      var isErr = status === 'error';
      var diff = entry.savedVer > 0 && entry.draftVer > entry.savedVer &&
        (entry.draftValue !== entry.savedValue || entry.draftNote !== entry.savedNote);

      var radios = window.OPTIONS.map(function (o) {
        var checked = entry.draftValue === o.value ? ' checked' : '';
        return '<label><input type="radio" name="opt-' + device.id + '-' + item.id +
          '" value="' + o.value + '"' + checked + '> ' + o.label + '</label>';
      }).join('');

      return '' +
        '<div class="item-row ' + status + (devSel.selectedId === item.id ? ' selected' : '') +
          '" id="row-' + item.id + '" data-item="' + item.id + '">' +
          '<div class="item-head">' +
            '<span class="item-no">' + item.id + '</span>' +
            '<span class="item-name">' + esc(item.name) + '</span>' +
            '<span class="item-status-msg' + (isErr ? ' error' : '') + '">' + esc(statusMessage(entry)) + '</span>' +
          '</div>' +
          '<div class="radio-group">' + radios + '</div>' +
          '<div class="note-row"><span>备注</span>' +
            '<input type="text" class="note-input" placeholder="可填写补充说明" value="' + esc(entry.draftNote) + '"></div>' +
          '<div class="value-pair">' +
            '<span class="val draft' + (diff ? ' diff' : '') + '">草稿:<b>' + esc(valueLabel(entry.draftValue)) +
              '</b> @v' + entry.draftVer + (entry.draftNote ? '「' + esc(entry.draftNote) + '」' : '') + '</span>' +
            '<span class="val saved">已保存:<b>' + esc(valueLabel(entry.savedValue)) + '</b> @v' +
              entry.savedVer + (entry.savedNote ? '「' + esc(entry.savedNote) + '」' : '') + '</span>' +
          '</div>' +
          '<div class="item-actions">' +
            '<button type="button" class="small ' + (isErr ? 'warn' : 'primary') + ' save-btn"' +
              (canSave ? '' : ' disabled') + '>' + (isErr ? '重试此项' : '保存此项') + '</button>' +
          '</div>' +
        '</div>';
    }).join('');
    $('#formList').innerHTML = html;
  }

  /** 原地刷新单行,避免重绘输入框打断输入焦点。 */
  function refreshRow(itemId) {
    var device = currentDevice();
    var row = $('#row-' + itemId, $('#formList'));
    if (!row) return;
    var entry = it(device.id, itemId);
    var status = Store.getStatus(entry);
    var canSave = Store.canSave(state, device.id, itemId);

    row.className = 'item-row ' + status + (devState(device.id).selectedId === itemId ? ' selected' : '');
    var msgEl = $('.item-status-msg', row);
    msgEl.textContent = statusMessage(entry);
    msgEl.className = 'item-status-msg' + (status === 'error' ? ' error' : '');

    $all('input[type="radio"]', row).forEach(function (radio) {
      radio.checked = radio.value === entry.draftValue;
    });
    var noteInput = $('.note-input', row);
    if (document.activeElement !== noteInput) noteInput.value = entry.draftNote;

    var diff = entry.savedVer > 0 && entry.draftVer > entry.savedVer &&
      (entry.draftValue !== entry.savedValue || entry.draftNote !== entry.savedNote);
    var pair = $('.value-pair', row);
    pair.innerHTML =
      '<span class="val draft' + (diff ? ' diff' : '') + '">草稿:<b>' + esc(valueLabel(entry.draftValue)) +
        '</b> @v' + entry.draftVer + (entry.draftNote ? '「' + esc(entry.draftNote) + '」' : '') + '</span>' +
      '<span class="val saved">已保存:<b>' + esc(valueLabel(entry.savedValue)) + '</b> @v' +
        entry.savedVer + (entry.savedNote ? '「' + esc(entry.savedNote) + '」' : '') + '</span>';

    var btn = $('.save-btn', row);
    btn.disabled = !canSave;
    btn.textContent = status === 'error' ? '重试此项' : '保存此项';
    btn.className = 'small save-btn ' + (status === 'error' ? 'warn' : 'primary');
  }

  function refreshItem(itemId) {
    refreshRow(itemId);
    refreshMarker(itemId);
    renderSummary();
    renderSnapshot();
    updateTopButtons();
  }

  function refreshAllItems() {
    currentDevice().items.forEach(function (item) { refreshRow(item.id); refreshMarker(item.id); });
    renderSummary();
    renderSnapshot();
    updateTopButtons();
  }

  /* ================================================================
   * 汇总 / 顶部按钮
   * ================================================================ */
  function renderSummary() {
    var device = currentDevice();
    var groups = Store.lists(state, device.id, device.items.map(function (i) { return i.id; }));
    var chips = [
      ['idle', '未填', groups.idle.length],
      ['dirty', '待保存', groups.dirty.length],
      ['saving', '保存中', groups.inflight.length],
      ['error', '失败待重试', groups.error.length],
      ['synced', '已同步', groups.synced.length]
    ];
    $('#summary').innerHTML = chips.map(function (c) {
      return '<span class="chip ' + c[0] + '"><i class="dot ' + c[0] + '"></i>' + c[1] + ' ' + c[2] + '</span>';
    }).join('');
  }

  function updateTopButtons() {
    var device = currentDevice();
    var ids = device.items.map(function (i) { return i.id; });
    var groups = Store.lists(state, device.id, ids);
    var anyCanSave = ids.some(function (id) { return Store.canSave(state, device.id, id); });
    $('#btnSaveAll').disabled = !anyCanSave;
    var retryBtn = $('#btnRetryFailed');
    if (groups.error.length > 0) {
      retryBtn.classList.remove('hidden');
      retryBtn.textContent = '重发全部失败项(' + groups.error.length + ')';
    } else {
      retryBtn.classList.add('hidden');
    }
  }

  /* ================================================================
   * 选中与双向定位
   * ================================================================ */
  function selectItem(itemId, flash) {
    var device = currentDevice();
    devState(device.id).selectedId = itemId;
    persist();
    $all('.item-row', $('#formList')).forEach(function (row) {
      row.classList.toggle('selected', row.getAttribute('data-item') === itemId);
    });
    $all('.marker', $('#diagram')).forEach(function (g) {
      g.classList.toggle('selected', g.getAttribute('data-item') === itemId);
    });
    var row = $('#row-' + itemId);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (flash) {
        row.classList.remove('flash');
        void row.offsetWidth; // 重置动画
        row.classList.add('flash');
      }
    }
    if (flash) {
      var marker = $('.marker[data-item="' + itemId + '"]', $('#diagram'));
      if (marker) {
        marker.classList.remove('flash');
        void marker.getBoundingClientRect();
        marker.classList.add('flash');
      }
    }
    log('info', '定位到编号 ' + itemId + '(' + deviceName(device) + ' · ' + itemName(device, itemId) + ')');
  }

  function deviceName(device) { return device.name; }
  function itemName(device, itemId) {
    var found = device.items.find(function (i) { return i.id === itemId; });
    return found ? found.name : itemId;
  }

  /* ================================================================
   * 保存编排
   * ================================================================ */
  function saveItems(deviceId, itemIds, source) {
    // 以「是否有未发送版本 / 是否失败待重试」为准,不按单一 UI 状态排除,
    // 这样保存进行中又改出新草稿时,依然能发起第二次(重叠)保存。
    var eligible = itemIds.filter(function (itemId) {
      return Store.canSave(state, deviceId, itemId);
    });
    if (eligible.length === 0) { toast('没有需要保存的项'); return null; }

    var reqItems = eligible.map(function (itemId) {
      var begin = Store.beginSave(state, deviceId, itemId);
      return { itemId: itemId, reqVer: begin.reqVer, payload: begin.payload };
    });
    var rec = network.send({ deviceId: deviceId, items: reqItems });
    var brief = reqItems.map(function (x) {
      return '#' + x.itemId + ' ' + valueLabel(x.payload.value) + '@v' + x.reqVer;
    }).join('、');
    log('info', (source || '保存') + ':请求 R' + rec.id + ' 已发送(' + brief + ')');
    persist();
    eligible.forEach(refreshItem);
    return rec;
  }

  function saveCurrentItem(itemId) {
    saveItems(state.currentDeviceId, [itemId], '单项保存');
  }

  function saveAll() {
    var device = currentDevice();
    var ids = device.items.map(function (i) { return i.id; });
    saveItems(device.id, ids, '保存全部待存项');
  }

  function retryFailed() {
    var device = currentDevice();
    var groups = Store.lists(state, device.id, device.items.map(function (i) { return i.id; }));
    if (groups.error.length === 0) { toast('当前没有失败项'); return; }
    saveItems(device.id, groups.error, '重发失败项');
  }

  /* 网络记录一旦终结,把每项结果交回状态机按版本对账。 */
  network.onChange = function () {
    network.requests.forEach(function (rec) {
      if (rec.status === 'pending' || rec.dispatched) return;
      rec.dispatched = true;
      rec.results.forEach(function (res) {
        var out = Store.resolveSave(state, rec.deviceId, res.itemId, res);
        var where = window.DEVICES.find(function (d) { return d.id === rec.deviceId; }).name;
        if (out.reason === 'saved') {
          log('ok', 'R' + rec.id + ' 返回:#' + res.itemId + ' v' + res.reqVer +
            ' 已落库(' + where + '),草稿与已保存值一致');
        } else if (out.reason === 'stale-success') {
          var entry = it(rec.deviceId, res.itemId);
          log('warn', 'R' + rec.id + ' 返回:#' + res.itemId + ' v' + res.reqVer +
            ' 是过期成功响应,已按版本拦截;草稿保留为「' + valueLabel(entry.draftValue) +
            '」@v' + entry.draftVer + ',未覆盖');
        } else if (out.reason === 'failed') {
          log('err', 'R' + rec.id + ' 返回:#' + res.itemId + ' v' + res.reqVer +
            ' 保存失败,本地草稿保留,可在表单中重试');
        } else {
          log('info', 'R' + rec.id + ' 返回:#' + res.itemId + ' v' + res.reqVer +
            ' 失败,但有更新版本的请求仍在飞行,错误让位');
        }
      });
    });
    persist();
    renderRequests();
    refreshAllItems();
    renderScenarioStepList();
  };

  /* ================================================================
   * 网络请求面板
   * ================================================================ */
  function renderFailChecks() {
    var device = currentDevice();
    $('#failChecks').innerHTML = device.items.map(function (item) {
      var checked = network.isFailing(device.id, item.id) ? ' checked' : '';
      return '<label><input type="checkbox" class="fail-check" value="' + item.id + '"' + checked +
        '> #' + item.id + '</label>';
    }).join('');
  }

  function requestStatusTag(rec) {
    if (rec.status === 'pending') return '<span class="status-tag pending">挂起中</span>';
    if (rec.status === 'ok') return '<span class="status-tag ok">全部成功</span>';
    if (rec.status === 'partial') {
      var okCount = rec.results.filter(function (r) { return r.ok; }).length;
      return '<span class="status-tag failed">部分失败(' + okCount + '/' + rec.results.length + ' 成功)</span>';
    }
    return '<span class="status-tag failed">全部失败</span>';
  }

  function renderRequests() {
    var badge = $('#reqBadge');
    var pending = network.pendingCount();
    badge.textContent = String(pending);
    badge.classList.toggle('hidden', pending === 0);

    $('#reqTbody').innerHTML = network.requests.map(function (rec) {
      var dName = window.DEVICES.find(function (d) { return d.id === rec.deviceId; }).name;
      var itemsHtml = '<span class="req-items">' + rec.items.map(function (x) {
        var failed = rec.results && rec.results.some(function (r) { return r.itemId === x.itemId && !r.ok; });
        return '<span class="req-item" style="' + (failed ? 'color:#dc2626;font-weight:600' : '') +
          '">#' + x.itemId + ' = <b>' + esc(valueLabel(x.payload.value)) + '</b>@v' + x.reqVer + '</span>';
      }).join('') + '</span>';
      var action = rec.status === 'pending'
        ? '<button type="button" class="small primary release-btn" data-rec="' + rec.id + '">放行</button>'
        : '<span style="color:#7b8794">已完成</span>';
      return '<tr><td>R' + rec.id + '</td><td>' + hhmmss(rec.sentAt) + '</td><td>' + esc(dName) +
        '</td><td class="wrap">' + itemsHtml + '</td><td>' + requestStatusTag(rec) + '</td><td>' + action + '</td></tr>';
    }).join('');
  }

  /* ================================================================
   * 状态快照
   * ================================================================ */
  function renderSnapshot() {
    var device = currentDevice();
    $('#snapTbody').innerHTML = device.items.map(function (item) {
      var e = it(device.id, item.id);
      var status = Store.getStatus(e);
      var tagClass = status === 'synced' ? 'ok' : (status === 'error' ? 'failed' : (status === 'saving' ? 'pending' : ''));
      var tagText = { idle: '未填', dirty: '待保存', saving: '保存中', error: '失败', synced: '已同步' }[status];
      return '<tr class="' + (e.lastError ? 'has-error' : '') + '">' +
        '<td>#' + item.id + '</td><td class="wrap">' + esc(item.name) + '</td>' +
        '<td class="dirty-cell">' + esc(valueLabel(e.draftValue)) + ' @v' + e.draftVer +
          (e.draftNote ? '「' + esc(e.draftNote) + '」' : '') + '</td>' +
        '<td class="saved-cell">' + esc(valueLabel(e.savedValue)) + ' @v' + e.savedVer +
          (e.savedNote ? '「' + esc(e.savedNote) + '」' : '') + '</td>' +
        '<td>' + e.inflight + '</td>' +
        '<td class="err-cell wrap">' + esc(e.lastError || '—') + '</td>' +
        '<td><span class="status-tag ' + tagClass + '">' + tagText + '</span></td></tr>';
    }).join('');
  }

  /* ================================================================
   * 日志
   * ================================================================ */
  function renderLog() {
    $('#logList').innerHTML = state.log.map(function (entry) {
      return '<li><span class="t">' + entry.t + '</span><span class="k ' + entry.kind + '">' +
        ({ info: '信息', ok: '通过', warn: '拦截', err: '失败' }[entry.kind] || entry.kind) +
        '</span><span class="m">' + esc(entry.msg) + '</span></li>';
    }).join('');
  }

  /* ================================================================
   * 设备切换 / 重置
   * ================================================================ */
  function activateTab(name) {
    var known = ['scenario', 'network', 'snapshot', 'log'];
    if (known.indexOf(name) < 0) name = 'scenario';
    $all('.tab').forEach(function (x) {
      x.classList.toggle('active', x.getAttribute('data-tab') === name);
    });
    $all('.tab-pane').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + name);
    });
  }

  function renderDeviceTabs() {
    $('#deviceTabs').innerHTML = window.DEVICES.map(function (d) {
      return '<button type="button" class="' + (d.id === state.currentDeviceId ? 'active' : '') +
        '" data-device="' + d.id + '" role="tab">' + esc(d.name) + '</button>';
    }).join('');
  }

  function switchDevice(deviceId, restoreSelection) {
    if (deviceId === state.currentDeviceId) return;
    state.currentDeviceId = deviceId;
    persist();
    renderDeviceTabs();
    renderDiagram();
    renderForm();
    renderFailChecks();
    renderSummary();
    renderSnapshot();
    updateTopButtons();
    log('info', '切换到设备样例:' + currentDevice().name);
    if (restoreSelection !== false && devState(deviceId).selectedId) {
      // 恢复该样例上次打开的编号,图与表单同时定位。
      setTimeout(function () { selectItem(devState(deviceId).selectedId, true); }, 60);
    }
  }

  function resetCurrentDevice() {
    var device = currentDevice();
    Store.resetDevice(state, device.id);
    devState(device.id).selectedId = null;
    network.clearFailures();
    network.clearRecords();
    renderFailChecks();
    renderRequests();
    renderDiagram();
    renderForm();
    renderSummary();
    renderSnapshot();
    updateTopButtons();
    persist();
    log('warn', '已重置样例「' + device.name + '」的全部草稿与已保存值');
  }

  /* ================================================================
   * 演示场景
   * ================================================================ */
  function pendingReqFor(deviceId, itemId, pick) {
    var matches = network.requests.filter(function (rec) {
      return rec.status === 'pending' && rec.deviceId === deviceId &&
        rec.items.some(function (x) { return x.itemId === itemId; });
    });
    if (matches.length === 0) return null;
    return pick === 'newest' ? matches[0] : matches[matches.length - 1];
  }

  function setAnswer(deviceId, itemId, value, note) {
    var patch = note === undefined ? { value: value } : { value: value, note: note };
    Store.setDraft(state, deviceId, itemId, patch);
    persist();
    if (deviceId === state.currentDeviceId) refreshItem(itemId);
    log('info', '修改 #' + itemId + ' 草稿为「' + valueLabel(value) + '」@v' + it(deviceId, itemId).draftVer);
  }

  var SCENARIOS = [
    {
      id: 'race',
      title: '场景 1 · 连续修改两次,旧保存结果晚返回',
      desc: '手动挂起网络:同一检查项保存两次后,先放行旧请求,验证旧结果不会覆盖新草稿。',
      deviceId: 'assembly',
      buildSteps: function () {
        var dId = 'assembly';
        return [
          { label: '重置装配工位 A,网络切到手动模式并清空失败注入', run: function () {
            state.currentDeviceId = dId;
            renderDeviceTabs();
            Store.resetDevice(state, dId);
            devState(dId).selectedId = null;
            network.mode = 'manual';
            $('#mockMode').value = 'manual';
            network.clearFailures();
            network.clearRecords();
            renderFailChecks();
            renderRequests();
            renderDiagram(); renderForm(); renderSummary(); renderSnapshot(); updateTopButtons();
            log('info', '场景 1 就绪:手动网络,所有请求将挂起等待放行');
          } },
          { label: '把 #2「气源压力表读数」改为「合格」(草稿升到 v1)', run: function () {
            setAnswer(dId, '2', 'ok');
            selectItem('2', true);
            expect(it(dId, '2').draftVer === 1 && it(dId, '2').savedVer === 0, '#2 草稿 v1、已保存 v0');
          } },
          { label: '保存 #2 → 请求 R1 挂起,携带 v1', run: function () {
            var rec = saveItems(dId, ['2'], '场景 1 · 第一次保存');
            expect(rec && rec.status === 'pending', 'R1 已挂起');
            expect(it(dId, '2').inflight === 1, '#2 有 1 个进行中请求');
          } },
          { label: '返回期间再把 #2 改为「不合格」(草稿升到 v2),再次保存 → R2 挂起', run: function () {
            setAnswer(dId, '2', 'ng');
            var rec = saveItems(dId, ['2'], '场景 1 · 第二次保存');
            expect(rec && rec.status === 'pending', 'R2 已挂起');
            expect(it(dId, '2').inflight === 2, '#2 有 2 个重叠请求');
            expect(it(dId, '2').draftValue === 'ng', '草稿仍是最新输入「不合格」');
          } },
          { label: '先放行旧请求 R1(v1):应被版本对账拦截,草稿保持「不合格」,已保存值仍为空', run: function () {
            var old = pendingReqFor(dId, '2', 'oldest');
            expect(!!old, '找到挂起的旧请求 R1');
            network.release(old.id);
            var e = it(dId, '2');
            expect(e.draftValue === 'ng' && e.draftVer === 2, '草稿未被旧响应覆盖,仍为「不合格」@v2');
            expect(e.savedVer === 0 && e.savedValue === null, '已保存值仍为空');
            expect(e.inflight === 1, '还剩 R2 一个进行中请求');
            toast('旧响应已被拦截,请看「操作日志」与「状态快照」');
          } },
          { label: '再放行新请求 R2(v2):正常落库,草稿与已保存值一致,状态变「已同步」', run: function () {
            var latest = pendingReqFor(dId, '2', 'newest');
            expect(!!latest, '找到挂起的新请求 R2');
            network.release(latest.id);
            var e = it(dId, '2');
            expect(e.savedVer === 2 && e.savedValue === 'ng', '已保存值=草稿=「不合格」@v2');
            expect(Store.getStatus(e) === 'synced', '#2 状态为已同步');
            selectItem('2', true);
            toast('场景 1 完成:乱序响应没有盖掉用户的新输入');
          } }
        ];
      }
    },
    {
      id: 'partial',
      title: '场景 2 · 批量保存部分失败,保留草稿并逐条重试',
      desc: '对 #2/#5/#8 注入失败,批量保存后观察成功/待重试分组,再逐条与批量重发。',
      deviceId: 'inspection',
      buildSteps: function () {
        var dId = 'inspection';
        var values = ['ok', 'ng', 'pending', 'ok', 'ng', 'pending', 'ok', 'ng'];
        return [
          { label: '重置检测工位 B,网络手动模式,清空记录', run: function () {
            state.currentDeviceId = dId;
            renderDeviceTabs();
            Store.resetDevice(state, dId);
            devState(dId).selectedId = null;
            network.mode = 'manual';
            $('#mockMode').value = 'manual';
            network.clearFailures();
            network.clearRecords();
            renderRequests();
            renderDiagram(); renderForm(); renderSummary(); renderSnapshot(); updateTopButtons();
            log('info', '场景 2 就绪');
          } },
          { label: '对 #2、#5、#8 打开失败注入,并填完全部 8 项', run: function () {
            ['2', '5', '8'].forEach(function (id) { network.setFailing(dId, id, true); });
            renderFailChecks();
            values.forEach(function (v, idx) {
              Store.setDraft(state, dId, String(idx + 1), { value: v });
            });
            persist();
            refreshAllItems();
            var groups = Store.lists(state, dId, ['1','2','3','4','5','6','7','8']);
            expect(groups.dirty.length === 8, '8 项全部为待保存草稿');
            log('info', '失败注入已开启:#2、#5、#8 的请求将返回失败');
          } },
          { label: '保存全部待存项 → 一条批量请求挂起(8 项)', run: function () {
            var rec = saveItems(dId, ['1','2','3','4','5','6','7','8'], '场景 2 · 批量保存');
            expect(rec && rec.items.length === 8, '批量请求包含 8 项');
            expect(rec.status === 'pending', '批量请求挂起中');
          } },
          { label: '放行批量请求:5 项已保存,#2/#5/#8 失败且本地草稿保留,可在快照中核对', run: function () {
            var rec = network.requests.find(function (r) { return r.status === 'pending' && r.deviceId === dId; });
            expect(!!rec, '找到挂起的批量请求');
            network.release(rec.id);
            var groups = Store.lists(state, dId, ['1','2','3','4','5','6','7','8']);
            expect(groups.synced.length === 5, '5 项已同步');
            expect(groups.error.length === 3, '3 项失败待重试');
            ['2', '5', '8'].forEach(function (id) {
              var e = it(dId, id);
              expect(e.draftVer === 1 && e.savedVer === 0 && e.draftValue != null,
                '#' + id + ' 草稿保留(' + valueLabel(e.draftValue) + '),未被失败清掉');
            });
            selectItem('2', true);
            toast('部分失败:失败项的答案仍在本地,请看表单与状态快照');
          } },
          { label: '清除失败注入,单独重发 #2 并放行 → #2 转已同步,失败清单剩 #5/#8', run: function () {
            network.setFailing(dId, '2', false);
            renderFailChecks();
            var rec = saveItems(dId, ['2'], '场景 2 · 逐条重试 #2');
            expect(!!rec, '#2 重试请求已发送');
            network.release(rec.id);
            var groups = Store.lists(state, dId, ['1','2','3','4','5','6','7','8']);
            expect(Store.getStatus(it(dId, '2')) === 'synced', '#2 重试成功并已同步');
            expect(groups.error.length === 2 && groups.error.join(',') === '5,8', '剩余失败项为 #5、#8');
            selectItem('2', true);
          } },
          { label: '一键重发剩余失败项 #5/#8 并放行 → 全部 8 项已同步', run: function () {
            ['5', '8'].forEach(function (id) { network.setFailing(dId, id, false); });
            renderFailChecks();
            var before = Store.lists(state, dId, ['1','2','3','4','5','6','7','8']);
            var rec = saveItems(dId, before.error, '场景 2 · 重发剩余失败项');
            expect(rec && rec.items.length === 2, '重试请求包含 #5、#8');
            network.release(rec.id);
            var groups = Store.lists(state, dId, ['1','2','3','4','5','6','7','8']);
            expect(groups.synced.length === 8, '8 项全部已同步');
            expect(groups.error.length === 0 && groups.dirty.length === 0, '没有失败或待保存项');
            toast('场景 2 完成:每次重试后的画面、草稿与已保存值可在快照表复核');
          } }
        ];
      }
    }
  ];

  var activeScenarioId = null;
  var stepIndex = 0;

  function activeScenario() {
    return SCENARIOS.find(function (s) { return s.id === activeScenarioId; }) || null;
  }

  function renderScenarioCards() {
    $('#scenarioList').innerHTML = SCENARIOS.map(function (s) {
      return '<div class="scenario-card' + (s.id === activeScenarioId ? ' active' : '') +
        '" data-scenario="' + s.id + '">' +
        '<h3>' + esc(s.title) + '</h3><p>' + esc(s.desc) + '</p>' +
        '<button type="button" class="small primary" data-scenario-btn="' + s.id + '">' +
        (s.id === activeScenarioId ? '重新开始本场景' : '载入场景') + '</button></div>';
    }).join('');
  }

  function renderScenarioStepList() {
    var s = activeScenario();
    if (!s) { $('#stepList').innerHTML = '<li class="tip">尚未载入场景</li>'; $('#scenarioProgress').textContent = ''; return; }
    var steps = s._steps;
    $('#stepList').innerHTML = steps.map(function (step, i) {
      var cls = i < stepIndex ? 'done' : (i === stepIndex ? 'current' : '');
      return '<li class="' + cls + '">' + esc(step.label) + '</li>';
    }).join('');
    $('#scenarioProgress').textContent = stepIndex >= steps.length
      ? '已完成全部 ' + steps.length + ' 步,可「重新开始本场景」或自行操作'
      : '第 ' + (stepIndex + 1) + ' / ' + steps.length + ' 步';
    $('#btnScenarioNext').disabled = stepIndex >= steps.length;
  }

  function startScenario(id) {
    var s = SCENARIOS.find(function (x) { return x.id === id; });
    if (!s) return;
    activeScenarioId = id;
    stepIndex = 0;
    s._steps = s.buildSteps();
    s._steps[0].run();
    stepIndex = 1;
    renderScenarioCards();
    renderScenarioStepList();
    log('info', '载入「' + s.title + '」,已自动完成第 1 步(环境准备)');
  }

  function nextScenarioStep() {
    var s = activeScenario();
    if (!s || stepIndex >= s._steps.length) return;
    var step = s._steps[stepIndex];
    try {
      step.run();
      log('info', '场景步骤:' + step.label);
    } catch (e) {
      log('err', '场景步骤执行出错:' + e.message);
    }
    stepIndex += 1;
    renderScenarioStepList();
  }

  /* ================================================================
   * 事件绑定
   * ================================================================ */
  function bindEvents() {
    $('#deviceTabs').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-device]');
      if (btn) switchDevice(btn.getAttribute('data-device'));
    });

    $('#formList').addEventListener('change', function (e) {
      var row = e.target.closest('.item-row');
      if (!row) return;
      var itemId = row.getAttribute('data-item');
      if (e.target.matches('input[type="radio"]')) {
        Store.setDraft(state, state.currentDeviceId, itemId, { value: e.target.value });
        persist();
        log('info', '修改 #' + itemId + ' 草稿为「' + valueLabel(e.target.value) + '」@v' +
          it(state.currentDeviceId, itemId).draftVer);
        refreshItem(itemId);
      }
    });

    $('#formList').addEventListener('input', function (e) {
      var row = e.target.closest('.item-row');
      if (!row || !e.target.classList.contains('note-input')) return;
      var itemId = row.getAttribute('data-item');
      Store.setDraft(state, state.currentDeviceId, itemId, { note: e.target.value });
      persist();
      // 只刷新不涉及输入框的部分:版本号角标、汇总、快照。
      refreshItem(itemId);
    });

    $('#formList').addEventListener('click', function (e) {
      var btn = e.target.closest('.save-btn');
      if (!btn || btn.disabled) return;
      saveCurrentItem(btn.closest('.item-row').getAttribute('data-item'));
    });

    $('#btnSaveAll').addEventListener('click', saveAll);
    $('#btnRetryFailed').addEventListener('click', retryFailed);
    $('#btnResetDevice').addEventListener('click', resetCurrentDevice);
    $('#btnClearAll').addEventListener('click', function () {
      if (!window.confirm('确定清空所有设备样例的草稿、已保存值与日志吗?')) return;
      localStorage.removeItem(STORAGE_KEY);
      state = defaultState();
      network.clearFailures();
      network.clearRecords();
      activeScenarioId = null;
      stepIndex = 0;
      renderDeviceTabs();
      renderDiagram(); renderForm(); renderFailChecks(); renderSummary();
      renderSnapshot(); renderRequests(); renderLog(); renderScenarioCards(); renderScenarioStepList();
      updateTopButtons();
      log('warn', '已清空全部本地数据');
    });

    // 底部 tab 切换(支持 #scenario / #network / #snapshot / #log 深链)
    $('.tabs').addEventListener('click', function (e) {
      var tab = e.target.closest('.tab');
      if (!tab) return;
      activateTab(tab.getAttribute('data-tab'));
      if (history.replaceState) history.replaceState(null, '', '#' + tab.getAttribute('data-tab'));
    });

    // mock 控制
    $('#mockMode').addEventListener('change', function (e) {
      network.mode = e.target.value;
      log('info', '网络模式切换为:' + (e.target.value === 'manual' ? '手动挂起' : '自动返回'));
    });
    $('#mockDelay').addEventListener('input', function (e) {
      network.delay = Number(e.target.value);
      $('#delayLabel').textContent = e.target.value + 'ms';
    });
    $('#failChecks').addEventListener('change', function (e) {
      if (!e.target.classList.contains('fail-check')) return;
      var itemId = e.target.value;
      network.setFailing(state.currentDeviceId, itemId, e.target.checked);
      log(e.target.checked ? 'warn' : 'info',
        '#' + itemId + ' 失败注入已' + (e.target.checked ? '开启' : '关闭'));
    });
    $('#btnReleaseAll').addEventListener('click', function () {
      var n = network.pendingCount();
      network.releaseAll();
      if (n) log('info', '手动放行全部 ' + n + ' 个挂起请求');
    });
    $('#btnClearReqs').addEventListener('click', function () {
      network.clearRecords();
      renderRequests();
    });
    $('#reqTbody').addEventListener('click', function (e) {
      var btn = e.target.closest('.release-btn');
      if (!btn) return;
      var recId = Number(btn.getAttribute('data-rec'));
      log('info', '手动放行请求 R' + recId);
      network.release(recId);
    });

    // 场景
    $('#scenarioList').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-scenario-btn]');
      if (btn) startScenario(btn.getAttribute('data-scenario-btn'));
    });
    $('#btnScenarioNext').addEventListener('click', nextScenarioStep);
    $('#btnScenarioReset').addEventListener('click', function () {
      if (activeScenarioId) startScenario(activeScenarioId);
      else toast('请先载入一个场景');
    });
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener('DOMContentLoaded', function () {
    if (!window.DEVICES.some(function (d) { return d.id === state.currentDeviceId; })) {
      state.currentDeviceId = window.DEVICES[0].id;
    }
    bindEvents();
    renderDeviceTabs();
    renderDiagram();
    renderForm();
    renderFailChecks();
    renderSummary();
    renderSnapshot();
    renderRequests();
    renderLog();
    renderScenarioCards();
    renderScenarioStepList();
    updateTopButtons();
    activateTab((location.hash || '').replace('#', ''));
    $('#mockDelay').value = network.delay;
    $('#delayLabel').textContent = network.delay + 'ms';
    if (devState(state.currentDeviceId).selectedId) {
      setTimeout(function () { selectItem(devState(state.currentDeviceId).selectedId, true); }, 80);
    }
    log('info', '演示已加载,当前样例:' + currentDevice().name +
      '(草稿与进度保存在浏览器 localStorage)');

    // 仅供 tests/browser 自动化驱动的调试钩子,业务代码不依赖它。
    window.__demo = {
      state: state,
      network: network,
      store: Store,
      saveItems: saveItems,
      setAnswer: function (itemId, value, note) { setAnswer(state.currentDeviceId, itemId, value, note); },
      activateTab: activateTab
    };

    // 自动化截图用:?autodrive=net 时制造重叠请求与失败注入的演示态。
    if (location.search.indexOf('autodrive=net') >= 0) {
      network.mode = 'manual';
      $('#mockMode').value = 'manual';
      network.setFailing(state.currentDeviceId, '3', true);
      renderFailChecks();
      // 第一批:#4/#5 挂起
      saveItems(state.currentDeviceId, ['4', '5'], '截图种子 · 批量请求');
      // #2 在飞行期间又改出新版本(v3),发起重叠的第二次保存
      setAnswer(state.currentDeviceId, '2', 'ng', '指针抖动,复检两次');
      saveItems(state.currentDeviceId, ['2'], '截图种子 · 重叠单项请求');
    }
  });
})();
