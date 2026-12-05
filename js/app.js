/*
 * 小剧场词板 —— 页面接线层（无框架、无构建）
 * 依赖：js/data.js（THEATER_SCRIPTS）、js/engine.js（TheaterEngine）、js/demo.js（TheaterDemo）
 */
(function () {
  'use strict';

  /* ---------------- 小工具 ---------------- */

  const $ = (id) => document.getElementById(id);

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  const ROLE_PALETTE = ['#f5c66b', '#8fb8e8', '#ef7d8d', '#8fd6a4', '#c9a6f5', '#7fd4d0'];
  function roleColor(script, roleId) {
    const roles = script ? script.lines.filter((l, i, arr) => arr.findIndex((x) => x.role === l.role) === i) : [];
    const idx = roles.findIndex((r) => r.role === roleId);
    return ROLE_PALETTE[(idx < 0 ? 0 : idx) % ROLE_PALETTE.length];
  }

  function lineOrdinal(script, lineId) {
    const i = script.lines.findIndex((l) => l.id === lineId);
    return i >= 0 ? i + 1 : null;
  }

  /* ---------------- 偏好持久化 ---------------- */

  const PREF_KEY = 'theater-cue-board-v1';
  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; }
    catch (e) { return {}; }
  }
  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        dwellMs: engine.dwellMs,
        fontPx: fontPx,
        space: spaceValue,
        policy: engine.backgroundPolicy
      }));
    } catch (e) { /* 隐私模式等场景下静默 */ }
  }

  /* ---------------- 引擎与时钟 ---------------- */

  const prefs = loadPrefs();
  const clock = new TheaterEngine.SwitchableClock();
  const engine = new TheaterEngine.PrompterEngine({
    scripts: window.THEATER_SCRIPTS,
    clock,
    dwellMs: prefs.dwellMs || 3000,
    backgroundPolicy: prefs.policy || 'pause'
  });

  let fontPx = prefs.fontPx || 24;
  let spaceValue = prefs.space || 1.7;

  /* ---------------- DOM 引用 ---------------- */

  const tabsEl = $('scriptTabs');
  const roleChipsEl = $('roleChips');
  const listEl = $('scriptList');
  const stageScroll = $('stageScroll');
  const boardEl = $('board');
  const jumpSelect = $('jumpSelect');
  const logBody = $('logBody');
  const logWrap = document.querySelector('.log-table-wrap');
  const demoHud = $('demoHud');
  const scenarioListEl = $('scenarioList');

  const lineEls = new Map(); // key -> <li>

  /* ---------------- 逐步记录器 ---------------- */

  const log = {
    seq: 0,
    add(kind, payload) {
      const empty = logBody.querySelector('.log-empty');
      if (empty) empty.remove();
      this.seq += 1;
      const tr = document.createElement('tr');
      tr.className = 'kind-' + kind;
      tr.innerHTML = payload;
      logBody.appendChild(tr);
      while (logBody.children.length > 140) logBody.removeChild(logBody.firstElementChild);
      logWrap.scrollTop = logWrap.scrollHeight;
      return tr;
    },
    note(title, detail, st) {
      const at = clock.now();
      const beatCell = clock.mode === 'beat'
        ? `<td class="col-beat">第${Math.round(at / 1000)}拍</td>`
        : `<td class="col-beat">${(at / 1000).toFixed(1)}s</td>`;
      // 批注行也附上该时刻的当前句与下次触发快照，保证「每一步」信息完整
      const curCell = st ? currentCell({ status: st }) : '<td class="col-cur">—</td>';
      const nxtCell = st ? nextCell({ type: 'note', status: st }) : '<td class="col-next">—</td>';
      this.add('note',
        `<td class="col-seq">${this.seq + 1}</td>${beatCell}` +
        `<td class="col-event">${escapeHtml(title)}${detail ? `<br><small style="color:var(--text-faint)">${escapeHtml(detail)}</small>` : ''}</td>` +
        curCell + nxtCell);
    },
    clear() {
      this.seq = 0;
      logBody.innerHTML = '<tr class="log-empty"><td colspan="5">记录已清空。</td></tr>';
    },
    handle(e) {
      const row = eventRow(e);
      if (row) this.add(row.kind, row.html);
    }
  };

  function currentCell(st) {
    if (!st.current) return '<td class="col-cur">—</td>';
    const color = roleColor(engine.script, st.current.role);
    return `<td class="col-cur">
      <span class="cur-role" style="--role-color:${color}">${escapeHtml(st.current.roleName)}</span>
      <span class="cur-text">${escapeHtml(truncate(st.current.text, 16))}</span>
    </td>`;
  }

  function nextCell(e) {
    const st = e.status;
    if (e.type === 'end') {
      return '<td class="col-next"><span class="log-next-end">已到结尾</span></td>';
    }
    if (st.playing && st.nextTrigger != null) {
      const beat = st.clockMode === 'beat' ? `第${Math.round(st.nextTrigger / 1000)}拍 · ` : '';
      return `<td class="col-next"><span class="log-next-playing">${beat}t=${(st.nextTrigger / 1000).toFixed(0)}s</span></td>`;
    }
    if (!st.playing) {
      const rem = st.remaining == null ? st.dwellMs : st.remaining;
      const preview = st.resumePreview != null ? st.resumePreview : st.now + rem;
      const tail = st.clockMode === 'beat'
        ? `恢复→第${Math.round(preview / 1000)}拍`
        : `恢复后 ${(rem / 1000).toFixed(1)}s`;
      return `<td class="col-next"><span class="log-next-paused">暂停剩 ${(rem / 1000).toFixed(1)}s<br>${tail}</span></td>`;
    }
    return '<td class="col-next">—</td>';
  }

  function beatCell(at) {
    return clock.mode === 'beat'
      ? `<td class="col-beat">第${Math.round(at / 1000)}拍</td>`
      : `<td class="col-beat">${(at / 1000).toFixed(1)}s</td>`;
  }

  function eventRow(e) {
    const st = e.status;
    const seq = log.seq + 1;
    const seqTd = `<td class="col-seq">${seq}</td>`;
    const bc = beatCell(e.at);
    let kind = 'event';
    let title = '';
    let detail = '';

    switch (e.type) {
      case 'advance': {
        kind = 'advance';
        title = `自动推进：第 ${e.fromQueueIndex + 1} → 第 ${e.toQueueIndex + 1} 句`;
        if (e.skippedOver && e.skippedOver.length) {
          const labels = e.skippedOver.map((id) => `第${lineOrdinal(engine.script, id)}句`).join('、');
          detail = `按顺序越过跳过区间（${labels}），原剧本顺序不变`;
        }
        break;
      }
      case 'skip-resolve': {
        kind = 'skip-resolve';
        title = `当前高亮在待跳过范围内 → 顺序找到第 ${e.toQueueIndex + 1} 句`;
        const labels = (e.skippedRange || []).map((id) => `第${lineOrdinal(engine.script, id)}句`).join('、');
        detail = `跳过范围：${labels}`;
        break;
      }
      case 'manual': {
        kind = 'manual';
        const label = (TheaterEngine.SOURCE_LABELS[e.source] || '手动接管');
        title = `${label}：当前定位到第 ${st.queueIndex + 1} 句`;
        if (e.source === 'filter') {
          detail = '角色过滤后当前句不在队列中，落到过滤队列首句';
        } else {
          detail = '下一次自动移动从实际当前位置重新起算停留时间';
        }
        break;
      }
      case 'pause': {
        kind = 'pause';
        const reasonMap = {
          'user': '手动暂停',
          'demo-script': '演示脚本暂停',
          'background-hidden': '切后台 · 按暂停策略暂停'
        };
        title = `${reasonMap[e.reason] || '暂停'}：停在第 ${st.queueIndex + 1} 句`;
        if (e.remaining != null) detail = `当前句剩余停留 ${(e.remaining / 1000).toFixed(1)}s（恢复时沿用）`;
        break;
      }
      case 'play': {
        kind = 'play';
        const reasonMap = {
          'user': '手动恢复',
          'demo-resume': '演示恢复',
          'background-return': '回前台 · 按暂停策略自动恢复'
        };
        title = `${reasonMap[e.reason] || '恢复播放'}：第 ${st.queueIndex + 1} 句`;
        break;
      }
      case 'skip-change': {
        kind = 'skip-change';
        if (e.action === 'add-range') {
          const a = lineOrdinal(engine.script, e.startLineId);
          const b = lineOrdinal(engine.script, e.endLineId);
          title = `标记临时跳过区间：第 ${a}–${b} 句（共 ${e.lineIds.length} 句）`;
          detail = '仅加跳过标记，台词与原顺序保留；播放到区间会按顺序越过';
        } else if (e.action === 'add') {
          title = `标记临时跳过：第 ${lineOrdinal(engine.script, e.lineIds[0])} 句`;
        } else if (e.action === 'remove') {
          title = `取消跳过标记：第 ${lineOrdinal(engine.script, e.lineIds[0])} 句`;
        } else if (e.action === 'clear') {
          title = e.keys && e.keys.length ? `清空 ${e.keys.length} 个跳过标记（开始新一轮排练）` : '清空跳过标记';
        }
        break;
      }
      case 'filter': {
        kind = 'filter';
        title = `角色过滤：${st.roleFilter === 'all' ? '全部角色' : escapeHtml(st.current ? st.current.roleName : st.roleFilter)}`;
        detail = `播放队列 ${st.queueLength} 句`;
        break;
      }
      case 'script': {
        kind = 'script';
        title = `切换剧本：${st.scriptTitle}`;
        break;
      }
      case 'visibility': {
        kind = 'visibility';
        title = e.hidden ? '页面进入后台' : '页面回到前台';
        detail = `后台策略：${e.policy === 'pause' ? '后台暂停 / 回前台恢复' : '后台连续计时'}` +
          (e.autoResume ? '（已自动恢复）' : '');
        break;
      }
      default:
        return null; // dwell-change / policy-change 等不进记录
    }

    const eventCell = `<td class="col-event">${title}${detail ? `<br><small style="color:var(--text-faint)">${detail}</small>` : ''}</td>`;
    return { kind, html: `${seqTd}${bc}${eventCell}${currentCell(st)}${nextCell(e)}` };
  }

  /* ---------------- 视图同步（结构性重建） ---------------- */

  function syncTabs() {
    tabsEl.innerHTML = '';
    engine.scripts.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'script-tab' + (i === engine.scriptIndex ? ' active' : '');
      b.dataset.index = String(i);
      b.textContent = s.title;
      b.setAttribute('aria-pressed', i === engine.scriptIndex ? 'true' : 'false');
      tabsEl.appendChild(b);
    });
  }

  function syncRoleChips() {
    roleChipsEl.innerHTML = '';
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'chip' + (engine.roleFilter === 'all' ? ' active' : '');
    all.dataset.role = 'all';
    all.innerHTML = '<span class="dot" style="--chip-color:var(--text-faint)"></span>全部角色';
    roleChipsEl.appendChild(all);

    engine.rolesOf().forEach((r) => {
      const color = roleColor(engine.script, r.id);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (engine.roleFilter === r.id ? ' active' : '');
      b.dataset.role = r.id;
      b.style.setProperty('--chip-color', color);
      b.innerHTML = `<span class="dot" style="--chip-color:${color}"></span>${escapeHtml(r.name)}`;
      roleChipsEl.appendChild(b);
    });
  }

  function renderScriptList() {
    const q = engine.visibleLines();
    listEl.innerHTML = '';
    lineEls.clear();
    const frag = document.createDocumentFragment();

    q.forEach((line, i) => {
      const key = engine.keyOf(line);
      const color = roleColor(engine.script, line.role);
      const li = document.createElement('li');
      li.className = 'cue-line';
      li.dataset.key = key;
      li.style.setProperty('--role-color', color);
      li.innerHTML =
        `<span class="cue-index" aria-hidden="true">${i + 1}</span>` +
        `<span class="cue-role"><span class="role-dot"></span>${escapeHtml(line.name)}</span>` +
        `<span class="cue-text">${escapeHtml(line.text)}</span>` +
        `<button class="cue-skip-btn" type="button" data-skip="${escapeHtml(key)}" aria-pressed="false">跳过</button>`;
      frag.appendChild(li);
      lineEls.set(key, li);
    });
    listEl.appendChild(frag);
    $('hudScriptTitle').textContent = engine.script.title;
    $('hudScriptSub').textContent = engine.script.subtitle || `共 ${engine.script.lines.length} 句`;
  }

  function renderJumpOptions() {
    const q = engine.visibleLines();
    jumpSelect.innerHTML = q.map((line, i) => {
      const key = engine.keyOf(line);
      return `<option value="${escapeHtml(key)}">第 ${i + 1} 句 · ${escapeHtml(line.name)}：${escapeHtml(truncate(line.text, 22))}</option>`;
    }).join('');
    const cur = engine.currentKey;
    if (cur && q.some((l) => engine.keyOf(l) === cur)) jumpSelect.value = cur;
  }

  function syncScriptView() {
    syncTabs();
    syncRoleChips();
    renderScriptList();
    renderJumpOptions();
  }

  function syncFilterView() {
    syncRoleChips();
    renderScriptList();
    renderJumpOptions();
  }

  /* ---------------- 滚动锚定（缩放 /  resize / 推进） ---------------- */

  let anchorRaf = 0;
  function reanchor(smooth) {
    cancelAnimationFrame(anchorRaf);
    anchorRaf = requestAnimationFrame(function () {
      const el = lineEls.get(engine.currentKey);
      if (!el) return;
      const viewRect = stageScroll.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const delta = elRect.top - viewRect.top;
      const target = stageScroll.scrollTop + delta - (stageScroll.clientHeight - el.offsetHeight) / 2;
      stageScroll.scrollTo({ top: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' });
    });
  }

  /* ---------------- 每帧状态渲染（不重建 DOM） ---------------- */

  const btnPlay = $('btnPlay');
  const stateBadge = $('hudStateBadge');
  const roleBadge = $('hudRoleBadge');
  const progressBar = $('progressBar');
  const progressText = $('progressText');
  const countdownText = $('countdownText');
  const skipInfo = $('skipInfo');
  const boardEnd = $('boardEnd');

  function render() {
    const st = engine.status();

    btnPlay.textContent = st.playing ? '⏸ 暂停' : (st.finished ? '↻ 重播' : '▶ 播放');
    btnPlay.classList.toggle('is-playing', st.playing);

    stateBadge.classList.remove('is-playing', 'is-paused', 'is-ended', 'is-bgpause');
    if (st.backgroundPaused) {
      stateBadge.textContent = '后台暂停中';
      stateBadge.classList.add('is-bgpause');
    } else if (st.playing) {
      stateBadge.textContent = '自动播放中';
      stateBadge.classList.add('is-playing');
    } else if (st.finished) {
      stateBadge.textContent = '已到结尾';
      stateBadge.classList.add('is-ended');
    } else {
      stateBadge.textContent = '已暂停';
      stateBadge.classList.add('is-paused');
    }
    boardEnd.hidden = !st.finished;

    if (st.roleFilter === 'all') {
      roleBadge.textContent = '全部角色';
      roleBadge.style.removeProperty('--role-color');
    } else {
      const role = engine.rolesOf().find((r) => r.id === st.roleFilter);
      roleBadge.textContent = '角色：' + (role ? role.name : st.roleFilter);
      roleBadge.style.setProperty('--role-color', roleColor(engine.script, st.roleFilter));
    }

    const pct = st.queueLength ? Math.min(100, ((st.queueIndex + 1) / st.queueLength) * 100) : 0;
    progressBar.style.width = pct + '%';
    progressText.textContent = `第 ${Math.max(0, st.queueIndex + 1)} / ${st.queueLength} 句` +
      (st.roleFilter !== 'all' && st.originalIndex >= 0 ? `（原剧本第 ${st.originalIndex + 1} 句）` : '');

    if (st.playing && st.countdownMs != null) {
      countdownText.textContent = `下次自动移动 ${(st.countdownMs / 1000).toFixed(1)}s`;
      countdownText.classList.remove('is-paused');
    } else if (st.finished) {
      countdownText.textContent = '本轮已结束，按播放可从头重播';
      countdownText.classList.add('is-paused');
    } else {
      const rem = st.remaining == null ? st.dwellMs : st.remaining;
      countdownText.textContent = `暂停中 · 恢复后 ${(rem / 1000).toFixed(1)}s 自动移动`;
      countdownText.classList.add('is-paused');
    }

    // 行高亮 / 跳过样式 / 按钮文案
    lineEls.forEach((el, key) => {
      const isCur = key === st.current.key;
      const skipped = engine.skip.has(key);
      el.classList.toggle('is-current', isCur);
      el.classList.toggle('is-skipped', skipped);
      const btn = el.querySelector('.cue-skip-btn');
      if (btn) {
        btn.textContent = skipped ? '✓ 已跳过' : '跳过';
        btn.setAttribute('aria-pressed', skipped ? 'true' : 'false');
      }
    });

    // 跳转下拉（用户正打开时不抢值）
    if (document.activeElement !== jumpSelect && st.current && jumpSelect.value !== st.current.key) {
      jumpSelect.value = st.current.key;
    }

    renderSkipInfo(st);
    renderDemoHud(st);
  }

  function renderSkipInfo(st) {
    const ids = st.skippedInScript || [];
    if (!ids.length) {
      const total = engine.skip.size;
      skipInfo.textContent = total ? `当前剧本无跳过；其他剧本保留了 ${total} 个跳过标记。` : '尚未标记跳过句子。点击行内「跳过」或使用区间标记。';
      return;
    }
    const ordinals = ids.map((id) => lineOrdinal(engine.script, id)).filter((n) => n != null).sort((a, b) => a - b);
    skipInfo.innerHTML = `本剧本已临时跳过 <b style="color:var(--skip)">${ids.length}</b> 句：第 ${ordinals.join('、')} 句。` +
      `<br>自动播放会按原顺序越过它们；剧本行与顺序保持不变。`;
  }

  /* ---------------- 演示台 ---------------- */

  const demoUI = {
    setFontSize(px, opts) { applyFontSize(px, opts); },
    setSpacing(v) { applySpacing(v); },
    relayout() { reanchor(false); },
    simulateVisibility(hidden) { engine.handleVisibility(hidden, 'demo-sim'); }
  };

  const demo = new TheaterDemo.BeatDemoController({
    engine,
    clock,
    ui: demoUI,
    note: (title, detail) => log.note(title, detail, engine.status()),
    onUpdate: updateScenarioUI
  });

  function buildScenarioList() {
    scenarioListEl.innerHTML = TheaterDemo.SCENARIO.map((s) =>
      `<li class="scenario-step" data-key="${escapeHtml(s.key)}">
        <span class="beat-tag">${s.beat}拍</span>
        <span class="step-title">${escapeHtml(s.title)}</span>
        <span class="step-state">待执行</span>
      </li>`).join('');
  }

  function updateScenarioUI() {
    const beat = demo.beat;
    scenarioListEl.querySelectorAll('.scenario-step').forEach((li) => {
      const key = li.dataset.key;
      const step = TheaterDemo.SCENARIO.find((s) => s.key === key);
      const done = demo.isFired(key);
      li.classList.toggle('is-done', done);
      // 第一个尚未执行的步骤作为「进行中」提示
      const firstPending = TheaterDemo.SCENARIO.find((s) => !demo.isFired(s.key));
      li.classList.toggle('is-active', !done && firstPending === step && beat >= 0);
      li.querySelector('.step-state').textContent = done ? '✓ 已演示' : (firstPending === step && beat >= 0 ? '● 下一步' : '待执行');
    });
    $('btnDemoPause').textContent = demo.beat < 0
      ? '暂停节拍'
      : (demo.autoRunning ? '暂停节拍' : '继续节拍');
  }

  function renderDemoHud(st) {
    if (demo.beat < 0) {
      demoHud.textContent = '节拍未开始 · 点击「开始演示」按固定节拍走一遍：暂停回退 → 跳过区间 → 缩放 → 后台恢复';
      return;
    }
    const cur = st.current
      ? `第 ${st.queueIndex + 1} 句 · ${st.current.roleName}：${truncate(st.current.text, 18)}`
      : '—';
    let next;
    if (st.playing && st.nextTrigger != null) {
      next = `下次触发 第${Math.round(st.nextTrigger / 1000)}拍（${(st.countdownMs / 1000).toFixed(1)}s 后）`;
    } else if (st.finished) {
      next = '已到结尾';
    } else {
      next = `暂停中 · 恢复后预计 第${Math.round(st.resumePreview / 1000)}拍触发`;
    }
    demoHud.innerHTML =
      `节拍 <b style="color:var(--gold)">${demo.beat}</b> / ${TheaterDemo.LAST_BEAT} · 虚拟 t=${demo.beat}s　` +
      `<span style="color:var(--text)">当前：${escapeHtml(cur)}</span><br>` +
      `<span style="color:var(--gold)">${escapeHtml(next)}</span>`;
  }

  /* ---------------- 字号 / 间距 ---------------- */

  const dwellRange = $('dwellRange');
  const fontRange = $('fontRange');
  const spaceRange = $('spaceRange');
  const bgPolicySelect = $('bgPolicy');

  function applyFontSize(px, opts) {
    fontPx = Math.max(18, Math.min(44, Math.round(px)));
    fontRange.value = String(fontPx);
    $('fontVal').textContent = fontPx + 'px';
    boardEl.style.setProperty('--cue-size', fontPx + 'px');
    if (!opts || !opts.silent) savePrefs();
    reanchor(false);
  }

  function applySpacing(v, opts) {
    spaceValue = Math.max(1.3, Math.min(2.4, Number(v)));
    spaceRange.value = String(spaceValue);
    $('spaceVal').textContent = spaceValue.toFixed(1);
    boardEl.style.setProperty('--cue-leading', String(spaceValue));
    boardEl.style.setProperty('--cue-gap', (spaceValue * 0.68).toFixed(2) + 'em');
    if (!opts || !opts.silent) savePrefs();
    reanchor(false);
  }

  dwellRange.value = String((engine.dwellMs / 1000).toFixed(1));
  $('dwellVal').textContent = (engine.dwellMs / 1000).toFixed(1) + 's';
  fontRange.value = String(fontPx);
  $('fontVal').textContent = fontPx + 'px';
  spaceRange.value = String(spaceValue);
  $('spaceVal').textContent = spaceValue.toFixed(1);
  bgPolicySelect.value = engine.backgroundPolicy;
  boardEl.style.setProperty('--cue-size', fontPx + 'px');
  boardEl.style.setProperty('--cue-leading', String(spaceValue));
  boardEl.style.setProperty('--cue-gap', (spaceValue * 0.68).toFixed(2) + 'em');

  dwellRange.addEventListener('input', () => {
    const v = parseFloat(dwellRange.value);
    $('dwellVal').textContent = v.toFixed(1) + 's';
    engine.setDwell(v * 1000);
    savePrefs();
  });
  fontRange.addEventListener('input', () => applyFontSize(parseInt(fontRange.value, 10)));
  spaceRange.addEventListener('input', () => applySpacing(parseFloat(spaceRange.value)));
  bgPolicySelect.addEventListener('change', () => {
    engine.setBackgroundPolicy(bgPolicySelect.value);
    savePrefs();
    toast('后台策略已切换：' + (bgPolicySelect.value === 'pause' ? '切后台自动暂停，回前台恢复' : '后台保持连续计时'));
  });

  /* ---------------- 播放控制事件 ---------------- */

  $('btnPlay').addEventListener('click', () => engine.toggle());
  $('btnPrev').addEventListener('click', () => engine.prev('prev'));
  $('btnNext').addEventListener('click', () => engine.next('next'));
  jumpSelect.addEventListener('change', () => engine.goToKey(jumpSelect.value, 'jump'));

  // 剧本标签切换（事件委托）
  tabsEl.addEventListener('click', (e) => {
    const tab = e.target.closest('.script-tab');
    if (tab) engine.setScript(parseInt(tab.dataset.index, 10));
  });

  // 角色过滤
  roleChipsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) engine.setRoleFilter(chip.dataset.role);
  });

  // 词板内点击：行内跳过按钮 / 句子跳转 / 区间点选
  let rangeMode = false;
  let rangeAnchor = null;
  const rangeHint = $('rangeHint');
  const btnRangeMode = $('btnRangeMode');

  function setRangeMode(on) {
    rangeMode = on;
    rangeAnchor = null;
    rangeHint.hidden = !on;
    btnRangeMode.classList.toggle('active-toggle', on);
    listEl.querySelectorAll('.range-anchor').forEach((el) => el.classList.remove('range-anchor'));
    if (on) toast('区间标记模式：依次点击区间的第一句和最后一句');
  }

  listEl.addEventListener('click', (e) => {
    const skipBtn = e.target.closest('[data-skip]');
    if (skipBtn) {
      e.stopPropagation();
      const r = engine.toggleSkip(skipBtn.dataset.skip);
      if (r) toast(r.added ? '已标记该句为临时跳过' : '已取消该句跳过标记');
      return;
    }
    const lineEl = e.target.closest('.cue-line');
    if (!lineEl) return;
    const key = lineEl.dataset.key;

    if (rangeMode) {
      if (!rangeAnchor) {
        rangeAnchor = key;
        lineEl.classList.add('range-anchor');
        toast('已选区间起点，再点击区间最后一句');
        return;
      }
      if (key === rangeAnchor) { setRangeMode(false); return; }
      const res = engine.markRange(rangeAnchor, key);
      if (res) {
        toast(`已标记跳过区间：第 ${lineOrdinal(engine.script, res.start.id)}–${lineOrdinal(engine.script, res.end.id)} 句`);
      }
      setRangeMode(false);
      return;
    }
    engine.goToKey(key, 'click');
  });

  $('btnSkipCurrent').addEventListener('click', () => {
    if (!engine.currentKey) return;
    const r = engine.toggleSkip(engine.currentKey);
    if (r) toast(r.added ? '当前句已标记跳过（播放时会顺序找下一句）' : '已取消当前句跳过');
  });
  btnRangeMode.addEventListener('click', () => setRangeMode(!rangeMode));
  $('btnRangeCancel').addEventListener('click', () => setRangeMode(false));
  $('btnClearSkip').addEventListener('click', () => {
    const removed = engine.clearSkips('all');
    setRangeMode(false);
    toast(removed.length ? `已清空 ${removed.length} 个跳过标记，开始新一轮排练` : '当前没有跳过标记');
  });

  // 后台 / 窗口模拟
  $('btnSimHide').addEventListener('click', () => engine.handleVisibility(true, 'sim-button'));
  $('btnSimShow').addEventListener('click', () => engine.handleVisibility(false, 'sim-button'));
  $('btnSimResize').addEventListener('click', () => {
    boardEl.classList.toggle('stage-narrow');
    requestAnimationFrame(() => reanchor(false));
    toast(boardEl.classList.contains('stage-narrow') ? '已模拟窗口变窄：当前句保持居中、进度不变' : '已恢复窗口宽度');
  });

  // 真实页面可见性
  document.addEventListener('visibilitychange', () => {
    engine.handleVisibility(document.hidden, 'visibilitychange');
  });

  // 窗口尺寸变化（ResizeObserver 处理容器尺寸，resize 兜底）
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => reanchor(false));
  });
  if (typeof ResizeObserver !== 'undefined') {
    let lastW = 0, lastH = 0;
    const ro = new ResizeObserver(() => {
      const w = stageScroll.clientWidth, h = stageScroll.clientHeight;
      if (w !== lastW || h !== lastH) {
        lastW = w; lastH = h;
        reanchor(false);
      }
    });
    ro.observe(stageScroll);
  }

  // 键盘快捷键（输入控件内不拦截；焦点在按钮上时交给原生点击）
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    if (e.code === 'Space') {
      if (tag === 'BUTTON') return;
      e.preventDefault();
      engine.toggle();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      engine.prev('prev');
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      engine.next('next');
    }
  });

  /* ---------------- 自定义文本 ---------------- */

  const customModal = $('customModal');
  const customText = $('customText');
  $('btnCustom').addEventListener('click', () => { customModal.hidden = false; customText.focus(); });
  $('customCancel').addEventListener('click', () => { customModal.hidden = true; });
  customModal.addEventListener('click', (e) => { if (e.target === customModal) customModal.hidden = true; });

  function parseCustomScript(text) {
    const rawLines = text.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    const roleMap = new Map();
    const lines = rawLines.map((raw, i) => {
      let name = '旁白';
      let content = raw;
      const m = raw.match(/^([^：:]{1,10})[：:]\s*(.+)$/);
      if (m) { name = m[1].trim(); content = m[2].trim(); }
      if (!roleMap.has(name)) roleMap.set(name, 'r' + (roleMap.size + 1));
      return { id: 'c' + (i + 1), role: roleMap.get(name), name, text: content };
    });
    return {
      id: 'custom-' + Date.now(),
      title: '《自定义短文本》',
      subtitle: `粘贴文本 · ${lines.length} 句`,
      lines
    };
  }

  $('customLoad').addEventListener('click', () => {
    const script = parseCustomScript(customText.value);
    if (!script.lines.length) { toast('请先粘贴至少一行台词'); return; }
    engine.addScript(script);
    customModal.hidden = true;
    customText.value = '';
    toast(`已载入自定义剧本：${script.lines.length} 句，可按角色过滤`);
  });

  /* ---------------- 演示按钮 ---------------- */

  $('btnDemoStart').addEventListener('click', () => {
    log.clear();
    buildScenarioList();
    demo.startAuto();
    updateScenarioUI();
  });
  $('btnDemoStep').addEventListener('click', () => {
    if (demo.beat < 0) log.clear();
    demo.stepOnce();
    updateScenarioUI();
  });
  $('btnDemoPause').addEventListener('click', () => {
    if (demo.autoRunning) {
      demo.pauseAuto();
    } else if (demo.beat >= 0 && !demo.finished) {
      demo.resumeAuto();
    } else {
      log.clear();
      demo.startAuto();
    }
    updateScenarioUI();
  });
  $('btnDemoReset').addEventListener('click', () => {
    demo.pauseAuto();
    log.clear();
    demo.reset();
    updateScenarioUI();
    toast('演示已重置到第 0 拍，点击「开始演示」播放');
  });
  $('btnLogClear').addEventListener('click', () => log.clear());

  /* ---------------- 引擎事件 → 记录 / 视图 / 滚动 ---------------- */

  const POSITION_EVENTS = new Set(['advance', 'skip-resolve', 'manual', 'script']);

  engine.on(function (e) {
    if (e.type === 'script') syncScriptView();
    else if (e.type === 'filter' || (e.type === 'manual' && e.source === 'filter')) syncFilterView();

    log.handle(e);
    render();

    if (POSITION_EVENTS.has(e.type)) {
      const instant = e.type === 'script' || e.source === 'filter';
      reanchor(!instant);
    }
    if (e.type === 'end') toast('已到剧本结尾，按播放可从头重播');
  });

  /* ---------------- 启动 ---------------- */

  syncScriptView();
  buildScenarioList();
  updateScenarioUI();
  render();
  requestAnimationFrame(() => reanchor(false));

  // 100ms 心跳：驱动真实时钟下的到点推进，并刷新倒计时 / 高亮
  setInterval(function () {
    engine.tick();
    render();
  }, 100);
})();
