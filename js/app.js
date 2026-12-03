/* 视图/输入层：把 Pointer 事件喂给 TouchModel，并负责渲染与回放 */
(function () {
  'use strict';
  const { createModel, buildScenario, buildCrossScenario, verify, ROLE, ROLE_TEXT } = TouchModel;
  const model = createModel();

  const board = document.getElementById('board');
  const paperEl = document.getElementById('paper');
  const refLayer = document.getElementById('ref-layer');
  const fingerLayer = document.getElementById('finger-layer');
  const logEl = document.getElementById('event-log');
  const fingerStatusEl = document.getElementById('finger-status');
  const refTbody = document.getElementById('ref-tbody');
  const zoomValueEl = document.getElementById('zoom-value');
  const paperTxEl = document.getElementById('paper-tx');
  const paperCommittedEl = document.getElementById('paper-committed');
  const bounceEl = document.getElementById('paper-bounce');
  const verifyBox = document.getElementById('verify-box');
  const verifyText = document.getElementById('verify-text');
  const btnReplay = document.getElementById('btn-replay');
  const recDot = document.getElementById('rec-dot');
  const recLabel = document.getElementById('rec-label');
  const speedSel = document.getElementById('replay-speed');

  const TYPE_TEXT = { down: '按下', move: '移动', up: '松开', cancel: '取消', zoom: '缩放' };
  let inputLocked = false;
  let lastMouseFinger = null;
  const heldMouse = new Set();

  // ---- 录制：第一次手动操作时定格当时的模型快照，之后按时间差收集事件 ----
  let recording = null;
  let lastRecordAt = 0;

  function toBoardXY(ev) {
    const rect = board.getBoundingClientRect();
    return [
      (ev.clientX - rect.left) * (model.board.w / rect.width),
      (ev.clientY - rect.top) * (model.board.h / rect.height),
    ];
  }

  function startRecording() {
    if (recording || inputLocked) return;
    recording = { snapshot: model.snapshot(), events: [] };
    lastRecordAt = performance.now();
    recDot.hidden = false;
    recLabel.hidden = false;
  }
  function stopRecording() {
    recording = null;
    recDot.hidden = true;
    recLabel.hidden = true;
    btnReplay.disabled = true;
  }
  function record(ev) {
    if (!recording) return;
    const now = performance.now();
    recording.events.push({ ev, dt: now - lastRecordAt });
    lastRecordAt = now;
    if (model.fingers.size === 0) btnReplay.disabled = false;
  }

  function dispatch(ev) {
    if (inputLocked) return;
    startRecording();
    record(ev);
    model.handle(ev);
    render();
  }

  // ---------- 输入：触控/手写笔直接用 pointerId，鼠标用左右键模拟两根手指 ----------
  function touchFingerId(ev) {
    return ev.pointerType === 'mouse' ? null : 'T' + ev.pointerId;
  }
  function mouseFingerId(ev) {
    // 提示语：左键＝手指1、右键＝手指2；按住 Shift 也归手指2
    if (ev.shiftKey) return 'F2';
    return ev.button === 2 ? 'F2' : 'F1';
  }

  board.addEventListener('contextmenu', (e) => e.preventDefault());

  board.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    try { board.setPointerCapture(ev.pointerId); } catch (_) { /* 捕获后可在窗外收到松开 */ }
    const [x, y] = toBoardXY(ev);
    if (ev.pointerType === 'mouse') {
      const id = mouseFingerId(ev);
      heldMouse.add(id);
      lastMouseFinger = id;
      dispatch({ type: 'down', id, x, y });
    } else {
      dispatch({ type: 'down', id: touchFingerId(ev), x, y });
    }
  });

  window.addEventListener('pointermove', (ev) => {
    if (inputLocked) return;
    const [x, y] = toBoardXY(ev);
    if (ev.pointerType === 'mouse') {
      if (heldMouse.size === 0) return;
      let id;
      if (ev.shiftKey && heldMouse.has('F2')) id = 'F2';
      else if ((ev.buttons & 2) && heldMouse.has('F2')) id = 'F2';
      else if ((ev.buttons & 1) && heldMouse.has('F1')) id = 'F1';
      else id = heldMouse.has(lastMouseFinger) ? lastMouseFinger : [...heldMouse].pop();
      dispatch({ type: 'move', id, x, y });
    } else {
      const id = touchFingerId(ev);
      if (!model.fingers.has(id)) return; // 不是落在画板上的指针，忽略
      dispatch({ type: 'move', id, x, y });
    }
  });

  function endPointer(ev, type) {
    const [x, y] = toBoardXY(ev);
    if (ev.pointerType === 'mouse') {
      const id = mouseFingerId(ev);
      if (!heldMouse.has(id)) return;
      heldMouse.delete(id);
      dispatch({ type, id, x, y });
    } else {
      const id = touchFingerId(ev);
      if (!model.fingers.has(id)) return;
      dispatch({ type, id, x, y });
    }
  }
  window.addEventListener('pointerup', (ev) => endPointer(ev, 'up'));
  window.addEventListener('pointercancel', (ev) => endPointer(ev, 'cancel'));

  // 鼠标拖出页面外：浏览器可能不再补 pointerup，这里兜底结束动作
  document.addEventListener('mouseleave', (ev) => {
    if (ev.relatedTarget !== null || heldMouse.size === 0) return;
    for (const id of [...heldMouse]) {
      const f = model.fingers.get(id);
      heldMouse.delete(id);
      dispatch({ type: 'up', id, x: f ? f.x : 0, y: f ? f.y : 0 });
    }
  });
  // 窗口失焦：系统级取消，撤销当前未确认的手，先前已确认动作保留
  window.addEventListener('blur', () => {
    if (inputLocked || model.fingers.size === 0) return;
    model.cancelCurrent();
    heldMouse.clear();
    render();
  });
  // Esc 同样触发系统取消，方便桌面演练
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !inputLocked && model.fingers.size > 0) {
      model.cancelCurrent();
      heldMouse.clear();
      render();
    }
  });

  // 滚轮以光标为锚缩放，缩放后仍可继续拖
  board.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (inputLocked) return;
    const [x, y] = toBoardXY(ev);
    model.zoomAt(ev.deltaY < 0 ? 1.15 : 1 / 1.15, x, y);
    render();
  }, { passive: false });

  // ---------- 工具栏 ----------
  document.getElementById('btn-zoom-in').addEventListener('click', () => {
    model.zoomAt(1.2, model.board.w / 2, model.board.h / 2); render();
  });
  document.getElementById('btn-zoom-out').addEventListener('click', () => {
    model.zoomAt(1 / 1.2, model.board.w / 2, model.board.h / 2); render();
  });
  document.getElementById('btn-reset').addEventListener('click', () => {
    stopRecording();
    model.reset();
    verifyBox.hidden = true;
    render();
  });
  document.getElementById('btn-clear-log').addEventListener('click', () => {
    model.log.length = 0; renderLog();
  });

  // ---------- 回放引擎 ----------
  let replayTimers = [];
  function runSteps(steps, onDone) {
    cancelReplayTimers();
    inputLocked = true;
    const speed = parseFloat(speedSel.value);
    let t = 0;
    steps.forEach((step, i) => {
      t += step.t / speed;
      replayTimers.push(setTimeout(() => {
        model.handle(step.ev);
        render();
        if (i === steps.length - 1) {
          inputLocked = false;
          onDone && onDone();
        }
      }, t));
    });
  }
  function cancelReplayTimers() {
    replayTimers.forEach(clearTimeout);
    replayTimers = [];
  }

  function startDemo(build, mode) {
    stopRecording();
    cancelReplayTimers();
    model.reset();
    verifyBox.hidden = true;
    render();
    const steps = build(mode);
    runSteps(steps, () => {
      if (mode === 'cross') {
        // 交叉脚本：全程 F1 必须是捏纸、F2 必须是参考点，角色不随位置互换
        const ok = model.log.every((e) =>
          (e.id !== 'F1' || e.role === ROLE.PAPER) &&
          (e.id !== 'F2' || e.role === ROLE.REF));
        showVerify(ok, ok ? '两指交叉后身份未互换：F1 全程捏纸，F2 全程拖参考点'
          : '身份发生互换，异常');
      } else {
        const r = verify(model, mode);
        showVerify(r.pass, `${r.message}（画纸平移已回弹到 ${r.paperTx}）`);
      }
    });
  }
  document.getElementById('btn-demo-normal').addEventListener('click',
    () => startDemo(buildScenario, 'normal'));
  document.getElementById('btn-demo-cancel').addEventListener('click',
    () => startDemo(buildScenario, 'cancel'));
  document.getElementById('btn-demo-cross').addEventListener('click',
    () => startDemo(buildCrossScenario, 'cross'));

  btnReplay.addEventListener('click', () => {
    if (!recording || recording.events.length === 0) return;
    const data = recording;
    cancelReplayTimers();
    model.restore(data.snapshot);
    verifyBox.hidden = true;
    render();
    inputLocked = true;
    const speed = parseFloat(speedSel.value);
    let t = 0;
    data.events.forEach((item, i) => {
      t += item.dt / speed;
      replayTimers.push(setTimeout(() => {
        model.handle(item.ev);
        render();
        if (i === data.events.length - 1) inputLocked = false;
      }, t));
    });
  });

  function showVerify(pass, text) {
    verifyBox.hidden = false;
    verifyBox.className = 'verify ' + (pass ? 'pass' : 'fail');
    verifyText.textContent = text;
  }

  // ---------- 渲染 ----------
  function fingerClass(id, index) {
    if (id === 'F1') return 'f1';
    if (id === 'F2') return 'f2';
    return index % 2 === 0 ? 'f1' : 'f2';
  }

  function render() {
    const { paper } = model;

    // 画纸
    paperEl.style.left = paper.x + 'px';
    paperEl.style.top = paper.y + 'px';
    paperEl.style.width = paper.w + 'px';
    paperEl.style.height = paper.h + 'px';
    paperEl.style.transform =
      `translate(${paper.tx}px, ${paper.ty}px) scale(${paper.scale})`;
    paperEl.style.transformOrigin = '0 0';
    paperEl.querySelectorAll('.grip').forEach((g) =>
      g.classList.toggle('grabbed', model.paperFinger !== null));

    // 参考点
    const dots = new Map();
    refLayer.querySelectorAll('.ref-dot').forEach((d) => dots.set(d.dataset.id, d));
    model.refs.forEach((r) => {
      const [sx, sy] = model.toScreen(r.x, r.y);
      let el = dots.get(r.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ref-dot';
        el.dataset.id = r.id;
        el.innerHTML = `${r.id}<span class="delta"></span>`;
        refLayer.appendChild(el);
      }
      el.style.left = sx + 'px';
      el.style.top = sy + 'px';
      const dragging = model.activeRef && model.activeRef.refId === r.id;
      el.classList.toggle('dragging', !!dragging);
      el.querySelector('.delta').textContent = `Δ(${r.sx.toFixed(1)}, ${r.sy.toFixed(1)})`;
      el.querySelector('.delta').style.display =
        dragging || r.sx !== 0 || r.sy !== 0 ? '' : 'none';
    });

    // 手指标记
    fingerLayer.innerHTML = '';
    let i = 0;
    for (const f of model.fingers.values()) {
      const cls = fingerClass(f.id, i++);
      const el = document.createElement('div');
      el.className = `finger ${cls} role-${f.role}`;
      el.style.left = f.x + 'px';
      el.style.top = f.y + 'px';
      el.innerHTML = `<span>${f.id}</span><span class="role-tag">${ROLE_TEXT[f.role]}</span>`;
      fingerLayer.appendChild(el);
    }

    // 手指状态卡
    fingerStatusEl.innerHTML = '';
    if (model.fingers.size === 0) {
      fingerStatusEl.innerHTML =
        '<div class="finger-row"><span class="dot f1"></span><span class="name">手指 1</span>' +
        '<span class="role">未落下（鼠标左键）</span></div>' +
        '<div class="finger-row"><span class="dot f2"></span><span class="name">手指 2</span>' +
        '<span class="role">未落下（鼠标右键 / Shift+左键）</span></div>';
    } else {
      let j = 0;
      for (const f of model.fingers.values()) {
        const row = document.createElement('div');
        row.className = 'finger-row active';
        row.innerHTML =
          `<span class="dot ${fingerClass(f.id, j++)}"></span>` +
          `<span class="name">${f.id}</span>` +
          `<span class="role">角色：<b>${ROLE_TEXT[f.role]}</b></span>`;
        fingerStatusEl.appendChild(row);
      }
    }

    // 参考点表格
    refTbody.innerHTML = model.refs.map((r) => `
      <tr class="${model.activeRef && model.activeRef.refId === r.id ? 'active' : ''}">
        <td>${r.id}</td>
        <td class="num">(${r.x.toFixed(1)}, ${r.y.toFixed(1)})</td>
        <td class="num">(${r.sx.toFixed(1)}, ${r.sy.toFixed(1)})</td>
      </tr>`).join('');

    // 画纸读数
    zoomValueEl.textContent = paper.scale.toFixed(2);
    paperTxEl.textContent = `${Math.round(paper.tx)}, ${Math.round(paper.ty)}`;
    paperCommittedEl.textContent =
      `${Math.round(paper.committed.tx)}, ${Math.round(paper.committed.ty)}`;
    const bouncing = model.paperFinger !== null &&
      (paper.tx !== paper.committed.tx || paper.ty !== paper.committed.ty);
    bounceEl.hidden = !bouncing;

    renderLog();
  }

  function renderLog() {
    if (model.log.length === 0) {
      logEl.innerHTML = '<div class="log-empty">暂无事件，点按画板或运行内置脚本</div>';
      return;
    }
    logEl.innerHTML = model.log.map((e) => {
      const whoClass = e.id === 'F1' ? 'f1' : e.id === 'F2' ? 'f2' : 'sys';
      return `<div class="log-row ${e.type}">
        <span class="tick">#${e.tick}</span>
        <span class="who ${whoClass}">${e.id}</span>
        <span class="what">${TYPE_TEXT[e.type] || e.type}</span>
        <span class="note">${e.note || ''}</span>
      </div>`;
    }).join('');
    logEl.scrollTop = logEl.scrollHeight;
  }

  render();
})();
