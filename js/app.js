/* 演示键盘的界面层：渲染、录制、回放（逻辑全部委托给 KbEngine） */
(function () {
  const { Engine } = window.KbEngine;
  const { TABLES } = window.KbTables;

  const engine = new Engine(TABLES, { mode: 'manual', tableId: 'jia' });
  window.__kbEngine = engine; // 调试/测试出口
  let replaySpeed = 300;

  // ---- 录制状态 ----
  let recording = false;
  let recordedEvents = [];   // 最近一次录到的事件
  let replaying = false;
  let replayTimer = null;

  // ---- 内置样例（同时也是可回放的事件序列） ----
  const PRESETS = {
    sample5: [
      { type: 'setMode', to: 'auto' },
      { type: 'press', digit: '1' },
      { type: 'press', digit: '2' },
      { type: 'pick', index: 1 },      // 12 选咚
      { type: 'backspace' },           // 撤回咚，恢复 12 与候选 1
      { type: 'backspace' },           // 退到 1
      { type: 'press', digit: '3' }    // 13 接不上：东落字，3 留新段
    ],
    switchCancel: [
      { type: 'setMode', to: 'auto' },
      { type: 'press', digit: '1' },
      { type: 'press', digit: '2' },   // 甲表 12 暂存
      { type: 'switchTable', to: 'yi' },
      { type: 'press', digit: '4' },   // 124 接不上 -> 冬落字，4 留乙表段
      { type: 'cancel' },              // 取消乙表暂存
      { type: 'press', digit: '2' },   // 乙表 2=冬
      { type: 'backspace' }
    ]
  };

  const $ = id => document.getElementById(id);
  const els = {
    modeSeg: $('modeSeg'), tableSeg: $('tableSeg'), speedSeg: $('speedSeg'),
    committed: $('committedOutput'), stagedTableHint: $('stagedTableHint'),
    stagedKeys: $('stagedKeys'), candidates: $('candidates'),
    continuations: $('continuations'),
    btnConfirm: $('btnConfirm'), btnBackspace: $('btnBackspace'),
    btnCancel: $('btnCancel'), btnReset: $('btnReset'),
    btnRecord: $('btnRecord'), btnStop: $('btnStop'), btnReplay: $('btnReplay'),
    btnStopReplay: $('btnStopReplay'),
    recordStatus: $('recordStatus'), eventList: $('eventList'),
    replayResult: $('replayResult'), log: $('log'), btnClearLog: $('btnClearLog')
  };

  const EVENT_TEXT = {
    press: ev => `按 ${ev.digit}`,
    pick: ev => `选候选 ${ev.index + 1}`,
    confirm: () => '确认',
    backspace: () => '退格',
    cancel: () => '取消暂存',
    switchTable: ev => `换表 → ${tableName(ev.to)}`,
    setMode: ev => `规则 → ${ev.to === 'auto' ? '接不上才确认' : '人工确认'}`,
    reset: () => '全部清空'
  };

  function tableName(id) {
    const t = TABLES.find(x => x.id === id);
    return t ? t.name : id;
  }

  function eventText(ev) {
    return (EVENT_TEXT[ev.type] || (() => ev.type))(ev);
  }

  function log(msg, cls = '') {
    const li = document.createElement('li');
    const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    li.innerHTML = `<span class="t">${t}</span><span class="${cls}"></span>`;
    li.lastChild.textContent = msg;
    els.log.appendChild(li);
    els.log.scrollTop = els.log.scrollHeight;
    while (els.log.children.length > 80) els.log.removeChild(els.log.firstChild);
  }

  // ---- 所有输入的统一入口：先做引擎动作，录制状态下记账，再重绘 ----
  function dispatch(ev, opts = {}) {
    if (replaying && !opts.fromReplay) return;
    const result = engine.applyEvent(ev);
    if (recording && !opts.fromReplay) recordedEvents.push(ev);
    afterDispatch(ev, result);
    render();
    return result;
  }

  function afterDispatch(ev, result) {
    switch (ev.type) {
      case 'press':
        if (result && result.autoCommitted) {
          const tok = engine.committed[engine.committed.length - 1];
          log(`键 ${ev.digit} 接不上：前一段 [${tok.code}] 先确认「${tok.char}」，${ev.digit} 留给新段`, 'msg-auto');
        } else if (result && result.dead) {
          log(`键 ${ev.digit} 接不上，暂存为死码（人工模式不自动落字）`, 'msg-danger');
        } else {
          log(`按下 ${ev.digit}`);
        }
        break;
      case 'pick':
        log(`候选确认「${result.token.char}」（${result.token.tableName} ${result.token.code} 的第 ${ev.index + 1} 个候选）`, 'msg-good');
        break;
      case 'confirm':
        if (result) log(`人工确认「${result.token.char}」`, 'msg-good');
        else log('当前暂存不成码，无法确认', 'msg-danger');
        break;
      case 'backspace':
        if (!result) log('没有可退的内容', 'msg-danger');
        else if (result.withdrew) log(`撤回「${result.withdrew.char || result.withdrew.code}」，恢复按键 ${result.withdrew.code} 与候选 ${(result.withdrew.candidateIndex ?? 0) + 1}`);
        else if (result.removedKey) log('退一个键');
        else log('暂存段已退空');
        break;
      case 'cancel':
        log(result.cleared ? `取消暂存，清掉 ${result.cleared} 个键` : '暂存为空，取消无效果');
        break;
      case 'switchTable':
        log(result && result.deferred
          ? `切换码表：${tableName(result.from)} → ${tableName(result.to)}（暂存段未结算，换表已挂起；已确认文字不重翻）`
          : `切换码表：${tableName(result.from)} → ${tableName(result.to)}（已确认文字不重翻，未确认段仍按原码表）`);
        break;
      case 'setMode':
        log(`确认规则切换为：${ev.to === 'auto' ? '接不上才确认' : '人工确认'}`);
        break;
      case 'reset':
        log('全部清空');
        break;
    }
  }

  // ================= 渲染 =================
  function render() {
    renderSegControls();
    renderCommitted();
    renderStaged();
    renderButtons();
    renderRecordPanel();
  }

  function renderSegControls() {
    els.modeSeg.querySelectorAll('button').forEach(b =>
      b.classList.toggle('active', b.dataset.mode === engine.mode));
    els.tableSeg.querySelectorAll('button').forEach(b =>
      b.classList.toggle('active', b.dataset.table === engine.activeTableId));
    els.speedSeg.querySelectorAll('button').forEach(b =>
      b.classList.toggle('active', Number(b.dataset.speed) === replaySpeed));
  }

  function renderCommitted() {
    els.committed.innerHTML = '';
    if (!engine.committed.length) {
      els.committed.innerHTML = '<span class="empty">（尚无确认字符）</span>';
      return;
    }
    engine.committed.forEach(tok => {
      const div = document.createElement('div');
      div.className = 'token ' + tok.kind;
      const how = tok.how === 'auto'
        ? '<span class="how-auto">自动</span> · '
        : tok.how === 'pick' ? '候选 · ' : '';
      div.innerHTML =
        `<span class="ch"></span>` +
        `<span class="meta">${how}${tok.tableName} <b></b> · 候选${(tok.candidateIndex ?? 0) + 1}</span>`;
      div.querySelector('.ch').textContent = tok.kind === 'char' ? tok.char : `原码 ${tok.code}`;
      div.querySelector('.meta b').textContent = tok.code;
      els.committed.appendChild(div);
    });
  }

  function renderStaged() {
    const view = engine.getView();
    els.stagedKeys.innerHTML = '';
    els.candidates.innerHTML = '';
    els.continuations.innerHTML = '';

    if (!engine.staged) {
      els.stagedKeys.innerHTML = '<span class="empty">（空）</span>';
      els.stagedTableHint.textContent = '';
      els.candidates.innerHTML = '<span class="empty">—</span>';
      els.continuations.innerHTML = '<span class="empty">—</span>';
      return;
    }

    const { trie } = engine.tries[engine.staged.tableId];
    let hint = `本段绑定 <span class="table-badge">${view.tableName}</span>`;
    if (engine.pendingTableId) {
      const t = TABLES.find(x => x.id === engine.pendingTableId);
      hint += `，换表到 <span class="table-badge">${t.name}</span> 已挂起，本段结算后生效`;
    } else if (view.tableId !== engine.activeTableId) {
      hint += '（当前活动码表已换成 ' + engine.activeTable.name + '，本段仍按原码表解释）';
    }
    els.stagedTableHint.innerHTML = hint;

    // 逐键渲染，接不上的后缀键标红
    let prefix = '';
    for (const d of view.code) {
      prefix += d;
      const span = document.createElement('span');
      span.className = 'staged-key' + (trie[prefix] ? '' : ' dead');
      span.textContent = d;
      els.stagedKeys.appendChild(span);
    }

    if (view.candidates.length) {
      view.candidates.forEach((ch, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'candidate-btn' + (view.selected === i ? ' selected' : '');
        btn.innerHTML = `<span class="idx">${i + 1}</span>`;
        btn.append(ch);
        btn.title = `点击直接确认「${ch}」`;
        btn.addEventListener('click', () => {
          dispatch({ type: 'pick', index: i });
        });
        els.candidates.appendChild(btn);
      });
    } else {
      els.candidates.innerHTML = '<span class="no-option">当前码在该码表中没有对应字（可继续接键或退格）</span>';
    }

    if (view.continuations.length) {
      view.continuations.forEach(d => {
        const span = document.createElement('span');
        span.className = 'continuation';
        span.textContent = d;
        span.title = `再接 ${d} 仍是合法前缀`;
        els.continuations.appendChild(span);
      });
    } else {
      els.continuations.innerHTML = '<span class="no-option">已经没有可接的键</span>';
    }
  }

  function renderButtons() {
    const view = engine.getView();
    els.btnConfirm.disabled = replaying || !engine.staged || !view.exact;
    els.btnBackspace.disabled = replaying || (!engine.staged && !engine.committed.length);
    els.btnCancel.disabled = replaying || !engine.staged;
    els.btnReset.disabled = replaying;
    document.querySelectorAll('.key').forEach(k => { k.disabled = replaying; });
    els.modeSeg.querySelectorAll('button').forEach(b => { b.disabled = replaying; });
    els.tableSeg.querySelectorAll('button').forEach(b => { b.disabled = replaying; });
  }

  function renderRecordPanel() {
    els.btnRecord.disabled = recording || replaying;
    els.btnStop.disabled = !recording || replaying;
    els.btnReplay.disabled = recording || replaying || !recordedEvents.length;
    els.btnStopReplay.disabled = !replaying;
    els.btnRecord.classList.toggle('recording', recording);
    els.btnRecord.textContent = recording ? '● 录制中…' : '● 开始录制';
    els.recordStatus.textContent = replaying
      ? `回放中（${replayIndex + 1}/${lastReplayEvents.length}）`
      : recording
        ? `录制中，已记录 ${recordedEvents.length} 个动作`
        : recordedEvents.length ? `已录制 ${recordedEvents.length} 个动作，可回放` : '未录制';
    els.recordStatus.classList.toggle('live', recording || replaying);

    const events = recording ? recordedEvents : (replaying ? lastReplayEvents : recordedEvents);
    els.eventList.innerHTML = '';
    events.forEach((ev, i) => {
      const li = document.createElement('li');
      if (replaying && i === replayIndex) li.className = 'applied';
      li.textContent = `${i + 1}. ${eventText(ev)}`;
      els.eventList.appendChild(li);
    });
  }

  // ---- 物理按键反馈 ----
  function flashKey(digit) {
    if (digit == null) return;
    const btn = document.querySelector(`.key[data-digit="${digit}"]`);
    if (!btn) return;
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 140);
  }

  // ================= 录制 / 回放 =================
  let lastReplayEvents = [];
  let replayIndex = -1;

  function startRecording() {
    if (recording || replaying) return;
    engine.reset();
    recordedEvents = [];
    // 录制开始时的规则与码表也是回放的一部分，先记成两条初始事件
    recordedEvents.push({ type: 'setMode', to: engine.mode });
    if (engine.activeTableId !== engine.tables[0].id) {
      recordedEvents.push({ type: 'switchTable', to: engine.activeTableId });
    }
    recording = true;
    els.replayResult.innerHTML = '';
    log('开始录制（输入区已清空，规则与码表切换也会被录下）');
    render();
  }

  function stopRecording() {
    if (!recording) return;
    recording = false;
    log(`录制停止，共 ${recordedEvents.length} 个动作`);
    render();
  }

  function replay(events) {
    if (recording || replaying) return;
    recordedEvents = events.slice();
    lastReplayEvents = events.slice();

    // 期望快照：同样的事件在一台干净引擎上跑一遍（回放核对的基准）
    const shadow = new Engine(TABLES, { mode: 'manual', tableId: 'jia' });
    for (const ev of events) shadow.applyEvent(ev);
    const expectedSnapshot = shadow.snapshot();

    // 可见的回放：先清空再逐动作播放
    engine.reset();
    replaying = true;
    replayIndex = -1;
    els.replayResult.innerHTML = '';
    log(`开始回放 ${events.length} 个动作…`);
    render();

    let i = 0;
    const step = () => {
      if (!replaying) return; // 被“停止回放”中断
      replayIndex = i;
      const ev = events[i];
      if (ev.type === 'press') flashKey(ev.digit);
      dispatch(ev, { fromReplay: true });
      i++;
      if (i >= events.length) {
        finishReplay(expectedSnapshot); // 最后一个事件执行完立即收尾
      } else {
        replayTimer = setTimeout(step, replaySpeed);
      }
    };
    replayTimer = setTimeout(step, replaySpeed);
  }

  function stopReplay() {
    if (!replaying) return;
    clearTimeout(replayTimer);
    replaying = false;
    replayIndex = -1;
    els.replayResult.innerHTML = '<div class="fail">回放已手动停止，未进行核对</div>';
    log('回放被手动停止', 'msg-danger');
    render();
  }

  function finishReplay(expectedSnapshot) {
    replaying = false;
    replayIndex = -1;
    const replayedSnapshot = engine.snapshot();
    const diffs = Engine.diffSnapshots(expectedSnapshot, replayedSnapshot);

    const box = els.replayResult;
    if (diffs.length === 0) {
      box.innerHTML =
        '<div class="ok">✓ 回放核对通过：输出文字、候选选择、剩余暂存键逐项一致</div>' +
        `<div>已确认 ${replayedSnapshot.committed.length} 段，` +
        `暂存 ${replayedSnapshot.staged ? replayedSnapshot.staged.code.split('').join(' ') : '为空'}</div>`;
      log('回放核对通过，快照完全一致', 'msg-good');
    } else {
      box.innerHTML = '<div class="fail">✗ 回放核对发现差异：</div><ul>' +
        diffs.map(d => `<li>${d}</li>`).join('') + '</ul>';
      log('回放核对发现差异', 'msg-danger');
    }
    render();
  }

  // ================= 事件绑定 =================
  document.querySelectorAll('.key').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = btn.dataset.digit;
      flashKey(d);
      dispatch({ type: 'press', digit: d });
    });
  });

  els.btnConfirm.addEventListener('click', () => dispatch({ type: 'confirm' }));
  els.btnBackspace.addEventListener('click', () => dispatch({ type: 'backspace' }));
  els.btnCancel.addEventListener('click', () => dispatch({ type: 'cancel' }));
  els.btnReset.addEventListener('click', () => dispatch({ type: 'reset' }));

  els.modeSeg.querySelectorAll('button').forEach(b =>
    b.addEventListener('click', () => dispatch({ type: 'setMode', to: b.dataset.mode })));
  els.tableSeg.querySelectorAll('button').forEach(b =>
    b.addEventListener('click', () => dispatch({ type: 'switchTable', to: b.dataset.table })));
  els.speedSeg.querySelectorAll('button').forEach(b =>
    b.addEventListener('click', () => { replaySpeed = Number(b.dataset.speed); render(); }));

  els.btnRecord.addEventListener('click', startRecording);
  els.btnStop.addEventListener('click', stopRecording);
  els.btnReplay.addEventListener('click', () => replay(recordedEvents));
  els.btnStopReplay.addEventListener('click', stopReplay);
  document.querySelectorAll('[data-preset]').forEach(b =>
    b.addEventListener('click', () => replay(PRESETS[b.dataset.preset])));
  els.btnClearLog.addEventListener('click', () => { els.log.innerHTML = ''; });

  document.addEventListener('keydown', e => {
    if (replaying) return;
    if (['1', '2', '3', '4'].includes(e.key)) {
      flashKey(e.key);
      dispatch({ type: 'press', digit: e.key });
    } else if (e.key === 'Enter') {
      dispatch({ type: 'confirm' });
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      dispatch({ type: 'backspace' });
    } else if (e.key === 'Escape') {
      dispatch({ type: 'cancel' });
    }
  });

  render();
})();
