/* app.js — 面板 UI、回放引擎、清单编辑器、历史持久化 */
(function () {
  'use strict';

  const STORAGE_KEY = 'boot-drill-panel-v1';
  const SPEEDS = [
    { ms: 1000, label: '1.0×' },
    { ms: 1800, label: '0.6×' },
    { ms: 3000, label: '0.3×' },
  ];
  const KIND_TAG = {
    init: '开始',
    step: '执行',
    manual: '手动',
    mismatch: '拦截',
    fix: '修正',
    jump: '跳转',
    reset: '重置',
    complete: '完成',
  };

  /* ---------------- 持久化与全局状态 ---------------- */

  function seed() {
    const proc = Core.initialProcedure();
    const demo = Core.buildFanExample(proc);
    return {
      procs: [proc],
      drills: [demo],
      latestProcId: proc.id,
      activeDrillId: demo.id,
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s.procs || !s.drills) return null;
      return s;
    } catch (e) {
      return null;
    }
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      /* 隐私模式等场景下降级为内存态 */
    }
  }

  let state = load() || seed();
  if (!state.activeDrillId || !state.drills.some((d) => d.id === state.activeDrillId)) {
    state.activeDrillId = state.drills[0] ? state.drills[0].id : null;
  }
  persist(); // 首次加载的内置数据同样落盘，刷新/重开后立即可用

  const ui = {
    view: 'console',
    mode: 'live', // live | playback
    playPos: 0,
    playing: false,
    livePlaying: false,
    speed: 1800,
    stepFilter: 'all',
    timer: null,
    draft: null, // 编辑器草稿
    draftIsNew: false,
  };

  const app = document.getElementById('app');
  const modalRoot = document.getElementById('modal-root');

  function getActive() {
    return state.drills.find((d) => d.id === state.activeDrillId) || null;
  }
  function latestProcOf(id) {
    return state.procs.filter((p) => p.id === id).sort((a, b) => b.version - a.version)[0];
  }
  function activeFrame() {
    const d = getActive();
    if (!d) return null;
    return ui.mode === 'playback' ? d.timeline[ui.playPos] : d.timeline[d.timeline.length - 1];
  }
  function activePanel() {
    const f = activeFrame();
    return f ? Core.clone(f.panel) : {};
  }
  function activeStepIndex() {
    const f = activeFrame();
    return f ? f.stepIndex : 0;
  }

  /* ---------------- 小工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }
  function stopTimers() {
    if (ui.timer) {
      clearInterval(ui.timer);
      ui.timer = null;
    }
    ui.playing = false;
    ui.livePlaying = false;
  }

  /* ---------------- 渲染入口 ---------------- */

  function render() {
    modalRoot.innerHTML = '';
    document.querySelectorAll('.tab').forEach((t) =>
      t.classList.toggle('active', t.dataset.view === ui.view));
    if (ui.view === 'console') app.innerHTML = renderConsole();
    else if (ui.view === 'editor') app.innerHTML = renderEditor();
    else app.innerHTML = renderHistory();
  }

  /* ================= 控制台 ================= */

  function renderConsole() {
    const drill = getActive();
    if (!drill) {
      return `
        <div class="empty">暂无演练。${state.procs.length
          ? '<button class="btn primary" data-act="new-drill-inline">新建一次演练</button>'
          : '请先在「步骤清单编辑」中创建流程。'}</div>`;
    }
    const frame = activeFrame();
    const panel = activePanel();
    const idx = activeStepIndex();
    const proc = drill.proc;
    const isLive = ui.mode === 'live';
    const blocked = isLive && frame.kind === 'mismatch';
    const devs = isLive && !blocked ? Core.deviation(proc, idx, panel) : [];

    return `
      ${renderDrillBar(drill)}
      ${renderTransport(drill)}
      ${blocked ? renderMismatchBanner(frame) : ''}
      ${!blocked && isLive && devs.length ? renderDeviationBanner(devs) : ''}
      ${!isLive && frame.stop ? renderPlaybackStopBanner(frame) : ''}
      <div class="grid grid-3-2">
        <div class="card">
          <h2>步骤清单（${esc(proc.name)} · <span class="tag-ver">v${proc.version} 快照</span>）</h2>
          ${renderStepFilter()}
          <div class="step-list">${renderSteps(drill, idx, panel, blocked, isLive)}</div>
        </div>
        <div>
          ${renderSwitchPanel(drill, panel, idx, isLive, blocked, devs)}
          <div class="card" style="margin-top:18px">
            <h2>事件时间线（${drill.timeline.length} 帧）</h2>
            <div class="log">${renderLog(drill)}</div>
          </div>
        </div>
      </div>`;
  }

  function renderDrillBar(drill) {
    const procOpts = [...new Set(state.procs.map((p) => p.id))]
      .map((id) => latestProcOf(id))
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}（最新 v${p.version}）</option>`)
      .join('');
    const badge = renderStatusBadge(drill);
    return `
      <div class="card" style="margin-bottom:16px">
        <div class="section-head">
          <div>
            <div style="font-size:16px;font-weight:700">${esc(drill.name)} ${badge}</div>
            <div class="kv" style="margin-top:6px">
              <span>流程：<b>${esc(drill.proc.name)}</b></span>
              <span class="tag-ver">版本 v${drill.proc.version}（演练创建时快照，不受后续改版影响）</span>
              <span>创建：<b>${fmtTime(drill.createdAt)}</b></span>
            </div>
          </div>
          <div class="btn-row">
            <button class="btn sm" data-act="replay">↺ 回放本次演练</button>
            ${ui.mode === 'playback' ? '<button class="btn sm primary" data-act="back-live">回到实时位置</button>' : ''}
          </div>
        </div>
        <div class="btn-row">
          <select id="new-drill-proc">${procOpts}</select>
          <input type="text" id="new-drill-name" placeholder="新演练名称（可选）" style="min-width:220px" />
          <button class="btn primary sm" data-act="new-drill">按最新版本新建演练</button>
          <button class="btn sm" data-act="load-fan-demo">载入固定示例（风扇未打开）</button>
        </div>
      </div>`;
  }

  function renderStatusBadge(drill) {
    if (ui.mode === 'playback') {
      return ui.playing
        ? '<span class="badge playing"><span class="dot"></span>回放中</span>'
        : '<span class="badge paused"><span class="dot"></span>回放暂停</span>';
    }
    if (drill.status === 'completed')
      return '<span class="badge done"><span class="dot"></span>演练完成</span>';
    const last = drill.timeline[drill.timeline.length - 1];
    if (last.kind === 'mismatch')
      return '<span class="badge stop"><span class="dot"></span>条件不符 · 已停止</span>';
    if (ui.livePlaying)
      return '<span class="badge playing"><span class="dot"></span>自动执行中</span>';
    return '<span class="badge live"><span class="dot"></span>实时演练</span>';
  }

  function renderTransport(drill) {
    const isLive = ui.mode === 'live';
    const completed = drill.status === 'completed';
    const speedOpts = SPEEDS.map(
      (s) => `<option value="${s.ms}" ${s.ms === ui.speed ? 'selected' : ''}>${s.label}</option>`).join('');

    if (isLive) {
      return `
        <div class="transport">
          <button class="btn primary" data-act="step" ${completed ? 'disabled' : ''}>▶ 单步执行</button>
          <button class="btn" data-act="toggle-live-play" ${completed ? 'disabled' : ''}>
            ${ui.livePlaying ? '⏸ 暂停' : '⏵ 继续（自动执行）'}</button>
          <button class="btn" data-act="reset">⟲ 重置</button>
          <span class="muted">提示：单步/自动执行遇到条件不符会自动停在该步骤；也可直接拨动面板上的开关制造差异。</span>
        </div>`;
    }

    const max = drill.timeline.length - 1;
    return `
      <div class="transport">
        <button class="btn" data-act="play-restart">⟲ 回到开头</button>
        <button class="btn primary" data-act="toggle-play">
          ${ui.playing ? '⏸ 暂停' : '⏵ 播放'}</button>
        <button class="btn" data-act="next-frame" ${ui.playPos >= max ? 'disabled' : ''}>单帧步进</button>
        <div class="scrubber">
          <span class="muted">帧</span>
          <input type="range" min="0" max="${max}" value="${ui.playPos}" data-act="scrub" />
          <span class="muted">${ui.playPos} / ${max}</span>
        </div>
        <select class="speed-pick" data-act="speed">${speedOpts}</select>
        <button class="btn" data-act="back-live">回到实时</button>
      </div>`;
  }

  function renderMismatchBanner(frame) {
    const items = frame.diffs
      .map(
        (d) => `<li>「${esc(d.label)}」当前 <span class="act">${Core.stateText(d.actual)}</span>，
          本步要求 <span class="exp">${Core.stateText(d.expected)}</span></li>`)
      .join('');
    return `
      <div class="diff-banner">
        <h3>⛔ 回放已停在正确位置：第 ${frame.stepIndex + 1} 步条件不满足</h3>
        <ul class="diff-list">${items}</ul>
        <div class="btn-row">
          <button class="btn primary sm" data-act="fix">一键调整回预期状态</button>
          <button class="btn sm" data-act="preview">从当前状态试跑预览</button>
        </div>
      </div>`;
  }

  function renderDeviationBanner(devs) {
    const items = devs
      .map((d) => `<li>「${esc(d.label)}」当前 <span class="act">${Core.stateText(d.actual)}</span>，
        标准状态应为 <span class="exp">${Core.stateText(d.expected)}</span></li>`)
      .join('');
    return `
      <div class="warn-banner">
        <b>⚠ 面板被手动改动，与当前位置的标准状态存在差异：</b>
        <ul class="diff-list" style="margin:6px 0 8px">${items}</ul>
        <div class="btn-row">
          <button class="btn sm primary" data-act="restore-standard">恢复标准状态</button>
          <button class="btn sm" data-act="preview">从当前状态试跑预览</button>
        </div>
      </div>`;
  }

  function renderPlaybackStopBanner(frame) {
    const items = frame.diffs
      .map((d) => `<li>「${esc(d.label)}」实际 ${Core.stateText(d.actual)}，要求 ${Core.stateText(d.expected)}</li>`)
      .join('');
    return `
      <div class="diff-banner">
        <h3>⏸ 回放停在第 ${frame.stepIndex + 1} 步（历史中该步被拦截）</h3>
        <ul class="diff-list">${items}</ul>
        <div class="btn-row">
          <button class="btn primary sm" data-act="toggle-play">继续播放，查看后续如何修正</button>
        </div>
      </div>`;
  }

  function renderStepFilter() {
    const opts = [
      ['all', '全部'],
      ['done', '仅已执行'],
      ['todo', '仅未执行'],
    ];
    return `<div class="step-filter">${opts
      .map(
        ([k, l]) =>
          `<button class="chip ${ui.stepFilter === k ? 'active' : ''}" data-act="filter" data-filter="${k}">${l}</button>`)
      .join('')}</div>`;
  }

  function renderSteps(drill, idx, panel, blocked, isLive) {
    const proc = drill.proc;
    return proc.steps
      .map((step, i) => {
        const done = i < idx;
        const current = i === idx;
        const isBlocked = current && blocked;
        if (ui.stepFilter === 'done' && !done) return '';
        if (ui.stepFilter === 'todo' && done) return '';

        const reqText = step.requires
          .map((r) => `${esc(Core.labelOf(proc, r.switch))}=${r.value ? 'ON' : 'OFF'}`)
          .join('，');
        let statusHtml;
        if (done) statusHtml = '<span class="step-status ok">✓ 已执行</span>';
        else if (isBlocked) statusHtml = '<span class="step-status block">⛔ 条件不符，已停止</span>';
        else if (current) statusHtml = '<span class="step-status current">▶ 下一步</span>';
        else statusHtml = '<span class="step-status wait">待执行</span>';

        const dim = ui.stepFilter === 'all' && !done && !current ? 'dim' : '';
        const jumpBtn =
          isLive && drill.status !== 'completed'
            ? `<button class="btn sm" data-act="jump" data-idx="${i}" title="恢复到该步骤之前的唯一标准面板状态">跳到此处</button>`
            : '';

        return `
        <div class="step-row ${done ? 'done' : ''} ${current ? 'current' : ''} ${isBlocked ? 'blocked' : ''} ${dim}">
          <div class="step-num">${i + 1}</div>
          <div>
            <div class="step-name">${esc(step.name)}</div>
            <div class="step-meta">
              动作：${esc(Core.labelOf(proc, step.action.switch))} → ${step.action.value ? 'ON' : 'OFF'}
              ${step.requires.length ? `｜依赖：${reqText}` : ''}
              ${step.expected ? `｜预期结果：${esc(step.expected)}` : ''}
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
            ${statusHtml}${jumpBtn}
          </div>
        </div>`;
      })
      .join('');
  }

  function renderSwitchPanel(drill, panel, idx, isLive, blocked, devs) {
    const proc = drill.proc;
    const readonly = !isLive || drill.status === 'completed';
    const devIds = new Set(devs.map((d) => d.switch));
    const cells = proc.switches
      .map((sw) => {
        const v = !!panel[sw.id];
        return `
        <div class="switch-cell ${devIds.has(sw.id) ? 'deviated' : ''}">
          <div class="name">${esc(sw.label)}</div>
          <button class="lever ${v ? 'on' : ''}" data-act="toggle-switch" data-sw="${esc(sw.id)}"
            ${readonly ? 'disabled' : ''} title="${readonly ? '回放/完成状态下面板只读' : '点击拨动开关'}"
            aria-label="${esc(sw.label)} ${v ? '合' : '断'}"></button>
          <div class="state"><b class="${v ? 'on' : 'off'}">${Core.stateText(v)}</b></div>
        </div>`;
      })
      .join('');
    return `
      <div class="card">
        <h2>模拟开关面板 · 第 ${idx} / ${proc.steps.length} 步位置</h2>
        <div class="switches">${cells}</div>
        ${readonly
          ? `<div class="panel-readonly-note">🔒 ${
              !isLive ? '回放模式下面板只读，可拖动进度条或「回到实时」后操作' : '演练已完成，如需重新操作请重置或新建演练'
            }</div>`
          : '<div class="panel-readonly-note">🖐 可随时手动拨动开关；与下一步要求不符时会指出差异并拦截执行</div>'}
      </div>`;
  }

  function renderLog(drill) {
    const curSeq = activeFrame().seq;
    return drill.timeline
      .map((f) => {
        const cls = f.seq === curSeq ? 'current' : f.seq < curSeq ? 'past' : '';
        return `
        <div class="log-line k-${f.kind} ${cls}">
          <span class="t">${esc(f.t)}</span>
          <span class="kind-tag">${KIND_TAG[f.kind] || f.kind}</span>
          ${esc(f.message)}
        </div>`;
      })
      .join('');
  }

  /* ================= 回放 / 自动执行引擎 ================= */

  function startPlayback() {
    stopTimers();
    ui.playing = true;
    ui.timer = setInterval(() => {
      const drill = getActive();
      if (!drill) return stopTimers();
      if (ui.playPos >= drill.timeline.length - 1) {
        stopTimers();
        render();
        return;
      }
      ui.playPos++;
      // 停在带 stop 标记的帧（条件不符的正确位置）
      if (drill.timeline[ui.playPos].stop) stopTimers();
      render();
    }, ui.speed);
  }

  function startLiveAuto() {
    stopTimers();
    ui.livePlaying = true;
    ui.timer = setInterval(() => {
      const drill = getActive();
      if (!drill || drill.status === 'completed') {
        stopTimers();
        render();
        return;
      }
      const f = Core.stepOnce(drill);
      persist();
      if (!f || f.stop || drill.status === 'completed') stopTimers();
      render();
    }, ui.speed);
  }

  /* ================= 试跑预览模态框 ================= */

  function openPreview() {
    const drill = getActive();
    const idx = Core.currentStepIndex(drill);
    const panel = Core.currentPanel(drill);
    const rows = Core.simulate(drill.proc, idx, panel);
    const body = rows
      .map((r) => {
        const cls = r.ok === true ? 'ok' : r.ok === false ? 'fail' : 'skip';
        const result =
          r.ok === true
            ? '<span class="sim-result ok">可执行 ✓</span>'
            : r.ok === false
            ? `<span class="sim-result fail">停止 ⛔：${r.diffs
                .map((d) => `${esc(d.label)} 应为${d.expected ? 'ON' : 'OFF'}`)
                .join('；')}</span>`
            : '<span class="sim-result skip">未到达（前面已停止）</span>';
        return `
        <div class="sim-row ${cls}">
          <b>${r.index + 1}</b>
          <span>${esc(r.name)}</span>
          ${result}
        </div>`;
      })
      .join('');
    modalRoot.innerHTML = `
      <div class="modal-mask" data-act="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <h3>试跑预览（只读，不会改变当前面板）</h3>
          <p class="muted" style="margin-top:0">从第 ${idx + 1} 步、按当前面板状态模拟剩余步骤：</p>
          ${body}
          <div class="foot">
            ${rows[0] && rows[0].ok === false ? '<button class="btn primary" data-act="fix">先修正到预期状态</button>' : ''}
            <button class="btn" data-act="close-modal">关闭</button>
          </div>
        </div>
      </div>`;
  }

  /* ================= 历史记录 ================= */

  function renderHistory() {
    if (!state.drills.length) return '<div class="empty">暂无历史演练</div>';
    const items = [...state.drills]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((d) => {
        const stopCount = d.timeline.filter((f) => f.stop).length;
        return `
        <div class="history-item">
          <div class="meta">
            <b>${esc(d.name)}</b>
            <div>
              <span class="tag-ver">${esc(d.proc.name)} v${d.proc.version}</span>
              ${d.status === 'completed'
                ? '<span class="badge done" style="margin-left:8px"><span class="dot"></span>已完成</span>'
                : '<span class="badge live" style="margin-left:8px"><span class="dot"></span>进行中</span>'}
            </div>
            <div style="margin-top:4px">
              创建 ${fmtTime(d.createdAt)} ｜ ${d.timeline.length} 个记录帧
              ｜ 拦截停止 ${stopCount} 次
            </div>
          </div>
          <div class="btn-row">
            <button class="btn sm primary" data-act="open-replay" data-id="${d.id}">↺ 重看回放</button>
            ${d.status !== 'completed'
              ? `<button class="btn sm" data-act="open-live" data-id="${d.id}">实时继续</button>`
              : ''}
            <button class="btn sm danger" data-act="delete-drill" data-id="${d.id}">删除</button>
          </div>
        </div>`;
      })
      .join('');
    return `
      <div class="card">
        <div class="section-head">
          <h2 style="margin:0">演练历史（每份演练永久保留创建时的清单版本，可分别重看）</h2>
          <div class="btn-row">
            <button class="btn sm" data-act="load-fan-demo">重新生成固定示例</button>
            <button class="btn sm danger" data-act="clear-drills">清空全部历史</button>
          </div>
        </div>
        ${items}
      </div>`;
  }

  /* ================= 步骤清单编辑器 ================= */

  function renderEditor() {
    if (!ui.draft) {
      const groups = [...new Set(state.procs.map((p) => p.id))]
        .map((id) => {
          const versions = state.procs.filter((p) => p.id === id).sort((a, b) => b.version - a.version);
          const rows = versions
            .map(
              (p) => `
            <div class="history-item">
              <div class="meta">
                <b>${esc(p.name)} <span class="tag-ver">v${p.version}</span></b>
                <div>${p.switches.length} 个开关 ｜ ${p.steps.length} 个步骤 ｜ 保存于 ${fmtTime(p.createdAt)}</div>
              </div>
              <div class="btn-row">
                <button class="btn sm primary" data-act="edit-proc" data-id="${esc(p.id)}" data-ver="${p.version}">基于此版本编辑</button>
              </div>
            </div>`)
            .join('');
          return `<div style="margin-bottom:18px">${rows}</div>`;
        })
        .join('');
      return `
        <div class="card">
          <div class="section-head">
            <h2 style="margin:0">步骤清单版本（旧版本不可变，保存即生成新版本）</h2>
            <button class="btn primary sm" data-act="new-proc">＋ 新建空白流程</button>
          </div>
          ${groups}
        </div>`;
    }

    const d = ui.draft;
    const swOptions = d.switches.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}（${esc(s.id)}）</option>`).join('');
    const switchRows = d.switches
      .map(
        (s, i) => `
      <div class="edit-row">
        <input type="text" data-edit="sw-id" data-i="${i}" value="${esc(s.id)}" ${ui.draftIsNew ? '' : 'disabled'} />
        <input type="text" data-edit="sw-label" data-i="${i}" value="${esc(s.label)}" />
        <label class="field" style="flex-direction:row;align-items:center;gap:6px">
          <input type="checkbox" data-edit="sw-init" data-i="${i}" ${s.initial ? 'checked' : ''} /> 初始合上
        </label>
        <button class="btn sm danger" data-act="del-sw" data-i="${i}">删除</button>
      </div>`)
      .join('');

    const stepRows = d.steps
      .map((st, i) => {
        const reqLines = st.requires
          .map(
            (r, j) => `
          <div class="req-line">
            <select data-edit="req-sw" data-i="${i}" data-j="${j}">
              ${d.switches.map((s) => `<option value="${esc(s.id)}" ${s.id === r.switch ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
            </select>
            <select data-edit="req-val" data-i="${i}" data-j="${j}">
              <option value="1" ${r.value ? 'selected' : ''}>ON</option>
              <option value="0" ${!r.value ? 'selected' : ''}>OFF</option>
            </select>
            <button class="btn sm danger" data-act="del-req" data-i="${i}" data-j="${j}">×</button>
          </div>`)
          .join('');
        return `
        <div class="edit-row step">
          <b>${i + 1}</b>
          <input type="text" data-edit="step-name" data-i="${i}" value="${esc(st.name)}" placeholder="步骤名称" />
          <div class="req-line">
            <select data-edit="act-sw" data-i="${i}">
              ${d.switches.map((s) => `<option value="${esc(s.id)}" ${s.id === st.action.switch ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
            </select>
            <select data-edit="act-val" data-i="${i}">
              <option value="1" ${st.action.value ? 'selected' : ''}>合上 ON</option>
              <option value="0" ${!st.action.value ? 'selected' : ''}>断开 OFF</option>
            </select>
          </div>
          <div class="reqs">
            ${reqLines}
            <button class="btn sm" data-act="add-req" data-i="${i}">＋ 依赖条件</button>
          </div>
          <textarea data-edit="step-expected" data-i="${i}" placeholder="执行后预期结果">${esc(st.expected)}</textarea>
          <button class="btn sm danger" data-act="del-step" data-i="${i}">删除</button>
        </div>`;
      })
      .join('');

    return `
      <div class="card">
        <div class="section-head">
          <h2 style="margin:0">${ui.draftIsNew ? '新建流程' : `编辑草稿（基于 v${d.version}，保存后生成新版本，不影响旧版本与已有演练）`}</h2>
          <div class="btn-row">
            <button class="btn" data-act="cancel-edit">放弃草稿</button>
            <button class="btn primary" data-act="save-version">保存为新版本</button>
          </div>
        </div>
        <div class="grid grid-2" style="margin-bottom:14px">
          <label class="field">流程名称
            <input type="text" data-edit="proc-name" value="${esc(d.name)}" />
          </label>
          <label class="field">流程 ID（保存后不可改）
            <input type="text" data-edit="proc-id" value="${esc(d.id)}" ${ui.draftIsNew ? '' : 'disabled'} />
          </label>
        </div>

        <div class="editor-block">
          <div class="section-head"><h3 style="margin:0">开关定义</h3>
            <button class="btn sm" data-act="add-sw">＋ 新增开关</button></div>
          ${switchRows || '<p class="muted">暂无开关</p>'}
        </div>

        <div class="editor-block">
          <div class="section-head"><h3 style="margin:0">步骤（含动作、相互依赖与预期结果）</h3>
            <button class="btn sm" data-act="add-step">＋ 新增步骤</button></div>
          ${stepRows || '<p class="muted">暂无步骤</p>'}
        </div>

        <p class="muted">说明：保存不会修改任何正在进行或已完成的演练——每份演练保留创建时的整份清单快照；新版本只影响之后新建的演练，两份历史可分别重看。</p>
      </div>`;
  }

  /* ================= 事件委托 ================= */

  app.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const drill = getActive();

    switch (act) {
      case 'toggle-switch': {
        if (ui.mode !== 'live' || drill.status === 'completed') return;
        stopTimers();
        Core.toggle(drill, btn.dataset.sw);
        persist();
        render();
        break;
      }
      case 'step': {
        stopTimers();
        const f = Core.stepOnce(drill);
        persist();
        if (f && f.stop) toast('条件不符，已停在该步骤');
        render();
        break;
      }
      case 'toggle-live-play':
        if (ui.livePlaying) {
          stopTimers();
          render();
        } else {
          startLiveAuto();
          render();
        }
        break;
      case 'reset':
        stopTimers();
        Core.resetDrill(drill);
        persist();
        render();
        break;
      case 'jump':
        stopTimers();
        Core.jumpTo(drill, Number(btn.dataset.idx));
        persist();
        render();
        break;
      case 'fix':
        Core.fixToExpected(drill);
        persist();
        modalRoot.innerHTML = '';
        toast('已调整回预期状态，可继续执行');
        render();
        break;
      case 'restore-standard':
        Core.jumpTo(drill, Core.currentStepIndex(drill));
        persist();
        render();
        break;
      case 'preview':
        openPreview();
        break;
      case 'close-modal':
        modalRoot.innerHTML = '';
        break;
      case 'replay':
        stopTimers();
        ui.mode = 'playback';
        ui.playPos = 0;
        render();
        break;
      case 'back-live':
        stopTimers();
        ui.mode = 'live';
        render();
        break;
      case 'toggle-play':
        if (ui.playing) {
          stopTimers();
          render();
        } else {
          if (ui.playPos >= drill.timeline.length - 1) ui.playPos = 0;
          startPlayback();
          render();
        }
        break;
      case 'play-restart':
        stopTimers();
        ui.playPos = 0;
        render();
        break;
      case 'next-frame':
        stopTimers();
        if (ui.playPos < drill.timeline.length - 1) ui.playPos++;
        render();
        break;
      case 'filter':
        ui.stepFilter = btn.dataset.filter;
        render();
        break;
      case 'new-drill':
      case 'new-drill-inline': {
        const sel = document.getElementById('new-drill-proc');
        const procId = sel ? sel.value : state.latestProcId;
        const nameInput = document.getElementById('new-drill-name');
        const proc = latestProcOf(procId);
        const nd = Core.newDrill(proc, nameInput && nameInput.value.trim());
        state.drills.push(nd);
        state.activeDrillId = nd.id;
        stopTimers();
        Object.assign(ui, { mode: 'live', playPos: 0 });
        persist();
        render();
        toast(`已按「${proc.name} v${proc.version}」新建演练`);
        break;
      }
      case 'load-fan-demo': {
        const nd = Core.buildFanExample(latestProcOf(state.latestProcId));
        state.drills.push(nd);
        state.activeDrillId = nd.id;
        stopTimers();
        Object.assign(ui, { mode: 'live', playPos: 0, view: 'console' });
        persist();
        render();
        toast('固定示例已载入：风扇未打开，第 7 步将被拦截');
        break;
      }
      case 'open-replay': {
        state.activeDrillId = btn.dataset.id;
        stopTimers();
        Object.assign(ui, { mode: 'playback', playPos: 0, view: 'console' });
        render();
        break;
      }
      case 'open-live': {
        state.activeDrillId = btn.dataset.id;
        stopTimers();
        Object.assign(ui, { mode: 'live', view: 'console' });
        render();
        break;
      }
      case 'delete-drill': {
        if (!confirm('确定删除这份演练历史？')) break;
        state.drills = state.drills.filter((x) => x.id !== btn.dataset.id);
        if (state.activeDrillId === btn.dataset.id) {
          state.activeDrillId = state.drills[0] ? state.drills[0].id : null;
        }
        persist();
        render();
        break;
      }
      case 'clear-drills': {
        if (!confirm('清空全部演练历史？步骤清单版本会保留。')) break;
        state.drills = [];
        state.activeDrillId = null;
        persist();
        render();
        break;
      }
      /* ---- 编辑器 ---- */
      case 'new-proc':
        ui.draft = {
          id: 'proc-' + Date.now().toString(36),
          name: '新开机流程',
          switches: [],
          steps: [],
        };
        ui.draftIsNew = true;
        render();
        break;
      case 'edit-proc': {
        const p = state.procs.find((x) => x.id === btn.dataset.id && x.version === Number(btn.dataset.ver));
        ui.draft = Core.draftFrom(p);
        ui.draftIsNew = false;
        render();
        break;
      }
      case 'cancel-edit':
        ui.draft = null;
        render();
        break;
      case 'save-version': {
        const draft = ui.draft;
        if (!draft.switches.length) return toast('请至少定义一个开关');
        if (!draft.steps.length) return toast('请至少添加一个步骤');
        const bad = draft.steps.find((s) => !draft.switches.some((w) => w.id === s.action.switch));
        if (bad) return toast(`步骤「${bad.name}」的动作开关不存在`);
        const saved = Core.saveVersion(state.procs, draft);
        state.latestProcId = saved.id;
        ui.draft = null;
        persist();
        render();
        toast(`已保存为 v${saved.version}，旧版本与已有演练不受影响`);
        break;
      }
      case 'add-sw': {
        const n = ui.draft.switches.length + 1;
        ui.draft.switches.push({ id: 'sw' + n, label: '开关 ' + n, initial: false });
        render();
        break;
      }
      case 'del-sw': {
        const i = Number(btn.dataset.i);
        const id = ui.draft.switches[i].id;
        ui.draft.switches.splice(i, 1);
        ui.draft.steps.forEach((s) => {
          if (s.action.switch === id) s.action.switch = ui.draft.switches[0] ? ui.draft.switches[0].id : '';
          s.requires = s.requires.filter((r) => r.switch !== id);
        });
        render();
        break;
      }
      case 'add-step': {
        if (!ui.draft.switches.length) return toast('请先定义开关');
        const first = ui.draft.switches[0];
        ui.draft.steps.push({
          name: '新步骤 ' + (ui.draft.steps.length + 1),
          action: { switch: first.id, value: true },
          requires: [],
          expected: '',
        });
        render();
        break;
      }
      case 'del-step':
        ui.draft.steps.splice(Number(btn.dataset.i), 1);
        render();
        break;
      case 'add-req': {
        const i = Number(btn.dataset.i);
        const used = new Set(ui.draft.steps[i].requires.map((r) => r.switch));
        const candidate = ui.draft.switches.find((s) => !used.has(s.id));
        if (!candidate) return toast('可选开关都已加入依赖');
        ui.draft.steps[i].requires.push({ switch: candidate.id, value: true });
        render();
        break;
      }
      case 'del-req': {
        const i = Number(btn.dataset.i);
        ui.draft.steps[i].requires.splice(Number(btn.dataset.j), 1);
        render();
        break;
      }
      default:
        break;
    }
  });

  /* 编辑器表单变更（change 时写回草稿，避免输入中重渲染丢焦点） */
  app.addEventListener('change', (e) => {
    const el = e.target;
    const key = el.dataset.edit;
    if (!key || !ui.draft) return;
    const i = Number(el.dataset.i);
    const d = ui.draft;
    switch (key) {
      case 'proc-name': d.name = el.value; break;
      case 'proc-id': d.id = el.value.trim(); break;
      case 'sw-id': d.switches[i].id = el.value.trim(); break;
      case 'sw-label': d.switches[i].label = el.value; break;
      case 'sw-init': d.switches[i].initial = el.checked; break;
      case 'step-name': d.steps[i].name = el.value; break;
      case 'step-expected': d.steps[i].expected = el.value; break;
      case 'act-sw': d.steps[i].action.switch = el.value; break;
      case 'act-val': d.steps[i].action.value = el.value === '1'; break;
      case 'req-sw': d.steps[i].requires[Number(el.dataset.j)].switch = el.value; break;
      case 'req-val': d.steps[i].requires[Number(el.dataset.j)].value = el.value === '1'; break;
      default: break;
    }
  });

  /* 顶部 Tab、下拉控件与快捷键 */
  document.getElementById('tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (!t) return;
    stopTimers();
    ui.view = t.dataset.view;
    if (ui.view !== 'editor') ui.draft = null;
    render();
  });

  app.addEventListener('change', (e) => {
    if (e.target.dataset.act === 'scrub') {
      stopTimers();
      ui.playPos = Number(e.target.value);
      render();
    } else if (e.target.dataset.act === 'speed') {
      ui.speed = Number(e.target.value);
      if (ui.playing) startPlayback();
      else if (ui.livePlaying) startLiveAuto();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.target.matches('input, textarea, select, button')) return;
    e.preventDefault();
    const drill = getActive();
    if (!drill) return;
    if (ui.view !== 'console') return;
    if (ui.mode === 'playback') {
      if (ui.playing) stopTimers();
      else {
        if (ui.playPos >= drill.timeline.length - 1) ui.playPos = 0;
        startPlayback();
      }
      render();
    } else if (drill.status !== 'completed') {
      if (ui.livePlaying) stopTimers();
      else startLiveAuto();
      render();
    }
  });

  render();
})();
