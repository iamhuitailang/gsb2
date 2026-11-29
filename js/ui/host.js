/* 主持人视图：发言台、插话保位、暂停重排、虚拟人员代操作、固定样例 */
(function () {
  'use strict';

  var R = window.PodiumReducer;
  var Store = window.PodiumStore;
  var ui = window.UI;
  var h = ui.h;
  var name = R.personName;
  var members = R.PEOPLE.filter(function (p) { return p.role === 'member'; });

  var demoCursor = 0;
  var demoResults = {}; // step index -> { ok, detail }
  var demoAuto = false;
  var demoTimer = null;

  function handCode(state, id) {
    return state.hands[id] ? state.hands[id].handId.slice(-8) : null;
  }

  // ---------- 演示面板 ----------
  function runDemoStep() {
    var steps = window.PodiumDemo.steps;
    if (demoCursor >= steps.length) return;
    var step = steps[demoCursor];
    var state = Store.getState();
    var action = step.action(state);
    if (action && action.type !== '__noop__') {
      state = Store.dispatch(action);
    }
    var errs = R.checkInvariants(state);
    var result = step.check(state);
    if (errs.length) result = { ok: false, detail: result.detail + '\n不变量失败：' + errs.join('；') };
    demoResults[demoCursor] = result;
    demoCursor += 1;
    if (demoCursor >= steps.length) {
      demoAuto = false;
      if (demoTimer) { clearTimeout(demoTimer); demoTimer = null; }
    }
    ui.rerender();
  }

  function startAuto() {
    demoAuto = true;
    function tick() {
      if (!demoAuto || demoCursor >= window.PodiumDemo.steps.length) { demoAuto = false; return; }
      runDemoStep();
      if (demoAuto) demoTimer = setTimeout(tick, 900);
    }
    tick();
  }

  function stopAuto() {
    demoAuto = false;
    if (demoTimer) { clearTimeout(demoTimer); demoTimer = null; }
  }

  function resetDemo() {
    stopAuto();
    demoCursor = 0;
    demoResults = {};
    window.PodiumDemo.reset();
    Store.dispatch(R.actions.reset());
    ui.rerender();
  }

  function renderDemoPanel() {
    var steps = window.PodiumDemo.steps;
    var done = demoCursor;
    return h('section', { class: 'panel demo-panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', null, '🧪 固定样例核对（插话保位 / 迟到撤销 / 重新举手 / 暂停重排）'),
        h('div', { class: 'demo-controls' }, [
          h('span', { class: 'demo-progress' }, '进度 ' + done + ' / ' + steps.length),
          h('button', { class: 'btn primary sm', 'data-demo': 'step', disabled: done >= steps.length }, '执行下一步'),
          h('button', { class: 'btn success sm', 'data-demo': 'auto', disabled: demoAuto || done >= steps.length }, '自动逐步播放'),
          h('button', { class: 'btn sm', 'data-demo': 'stop', disabled: !demoAuto }, '暂停播放'),
          h('button', { class: 'btn ghost-danger sm', 'data-demo': 'reset' }, '重置样例'),
        ]),
      ]),
      h('div', { class: 'panel-body' }, [
        h('p', { class: 'hint' }, '每一步执行后会校验实际发言人与等待队列，并检查全局不变量（队列无重复、举手与队列一致）。全部步骤结束后打开“变动记录”可回看全过程。'),
        h('ol', { class: 'step-list' }, steps.map(function (step, i) {
          var result = demoResults[i];
          var cls = 'step-item' + (i < done ? (result && result.ok ? ' done' : ' fail') : '');
          return h('li', { class: cls }, [
            h('span', { class: 'step-no' }, String(i + 1)),
            h('div', { class: 'step-main' }, [
              h('div', { class: 'step-title' }, step.title),
              h('div', { class: 'step-desc' }, step.desc),
              result
                ? h('div', { class: 'step-check ' + (result.ok ? 'ok' : 'bad') }, (result.ok ? '✓ ' : '✗ ') + result.detail)
                : (i === done ? h('div', { class: 'step-check muted' }, '← 下一步将执行') : null),
            ]),
          ]);
        })),
      ]),
    ]);
  }

  // ---------- 发言台 ----------
  function renderStage(s) {
    var speaking = h('div', { class: 'stage-slot' + (s.current ? ' speaking active' : '') }, [
      h('div', { class: 'slot-label' }, '🎤 正在发言'),
      s.current
        ? h('div', { class: 'slot-name' }, name(s.current))
        : h('div', { class: 'slot-name muted' }, '空发言台'),
      s.current ? h('div', { class: 'slot-note' }, '举手已消费，结束后由“下一位”接台') : h('div', { class: 'slot-note' }, '等待主持人点“下一位”'),
    ]);

    var paused = h('div', { class: 'stage-slot' + (s.pausedSpeaker ? ' paused active' : '') }, [
      h('div', { class: 'slot-label' }, '⏸ 位置保留中'),
      s.pausedSpeaker
        ? h('div', { class: 'slot-name' }, name(s.pausedSpeaker))
        : h('div', { class: 'slot-name muted' }, '无'),
      s.pausedSpeaker ? h('div', { class: 'slot-note' }, '插话结束后自动回到此人继续') : h('div', { class: 'slot-note' }, '有插话时才会挂起原发言人'),
    ]);

    var interrupter = h('div', { class: 'stage-slot' + (s.interrupt ? ' interrupt active' : '') }, [
      h('div', { class: 'slot-label' }, '⚡ 临时插话'),
      s.interrupt
        ? h('div', { class: 'slot-name' }, name(s.interrupt))
        : h('div', { class: 'slot-name muted' }, '无'),
      s.interrupt
        ? h('button', { class: 'btn warn sm', 'data-act': 'end-interrupt' }, '结束插话，回到原发言人')
        : h('div', { class: 'slot-note' }, '从下方人员区选择“临时插话”'),
    ]);

    return h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', null, '发言台'),
        h('div', { class: 'btn-row' }, [
          s.paused ? h('span', { class: 'badge paused' }, '顺序处理已暂停') : h('span', { class: 'badge idle' }, '顺序处理进行中'),
          h('button', {
            class: 'btn ' + (s.paused ? 'success' : 'warn'),
            'data-act': s.paused ? 'resume' : 'pause',
          }, s.paused ? '恢复顺序处理' : '暂停顺序处理'),
          h('button', {
            class: 'btn primary',
            'data-act': 'next',
            disabled: s.paused || !!s.interrupt || s.queue.length === 0,
            title: s.paused ? '已暂停' : (s.interrupt ? '插话进行中' : ''),
          }, '下一位 →'),
          h('button', { class: 'btn', 'data-open-log': '' }, '变动记录'),
        ]),
      ]),
      h('div', { class: 'panel-body' }, [h('div', { class: 'stage' }, [speaking, paused, interrupter])]),
    ]);
  }

  // ---------- 等待队列 / 重排 ----------
  function renderQueue(s) {
    var shown = s.reorder ? s.reorder.draft : s.queue;
    var items = shown.length
      ? shown.map(function (id, idx) {
          var inDraft = !!s.reorder;
          return h('li', { class: 'queue-item' + (inDraft ? ' draft' : ''), key: id }, [
            h('span', { class: 'queue-pos' }, String(idx + 1)),
            h('div', null, [
              h('div', { class: 'q-name' }, name(id)),
              h('div', { class: 'q-code' }, '举手代号 …' + (handCode(s, id) || '—')),
            ]),
            h('div', { class: 'q-actions' }, inDraft ? [
              h('button', { class: 'btn sm', 'data-reorder-move': idx + '|' + (idx - 1), disabled: idx === 0 }, '前移'),
              h('button', { class: 'btn sm', 'data-reorder-move': idx + '|' + (idx + 1), disabled: idx === shown.length - 1 }, '后移'),
            ] : [
              h('button', { class: 'btn sm', 'data-lower': id, title: '代其撤销举手' }, '代撤销'),
              h('button', {
                class: 'btn sm',
                'data-interrupt': id,
                disabled: !s.current || !!s.interrupt,
                title: s.current ? '从队列中临时插话，原位置逻辑自动处理' : '当前无人发言',
              }, '临时插话'),
            ]),
          ]);
        })
      : [h('div', { class: 'queue-empty' }, '暂无等待人员')];

    var head = s.reorder
      ? h('div', { class: 'panel-head' }, [
          h('h2', null, '等待顺序 · 重排预览（草稿，尚未生效）'),
          h('div', { class: 'btn-row' }, [
            h('button', { class: 'btn success sm', 'data-act': 'reorder-apply' }, '应用重排'),
            h('button', { class: 'btn sm', 'data-act': 'reorder-cancel' }, '取消预览'),
          ]),
        ])
      : h('div', { class: 'panel-head' }, [
          h('h2', null, '等待顺序（实际）'),
          h('div', { class: 'btn-row' }, [
            h('button', { class: 'btn sm', 'data-act': 'reorder-open', disabled: !s.paused || s.queue.length < 2 }, '预览重排…'),
          ]),
        ]);

    var banner = s.reorder
      ? h('div', { class: 'preview-banner' },
          '正在预览重排：实际顺序仍为「' + s.queue.map(name).join(' → ') + '」，两个视图此刻看到的实际顺序一致；点击“应用重排”后才一次性更新。')
      : h('div', { class: 'hint' }, '重排需先暂停顺序处理；同一人员在队列中保证只出现一次。');

    return h('section', { class: 'panel' }, [
      head,
      h('div', { class: 'panel-body' }, [
        banner,
        h('ul', { class: 'queue-list' }, items),
      ]),
    ]);
  }

  // ---------- 全员名单（主持人可代虚拟人员操作） ----------
  function statusBadge(s, p) {
    if (p.id === s.interrupt) return h('span', { class: 'badge interrupt' }, '插话中');
    if (p.id === s.current) return h('span', { class: 'badge speaking' }, '发言中');
    if (p.id === s.pausedSpeaker) return h('span', { class: 'badge paused' }, '位置保留');
    if (s.queue.includes(p.id)) return h('span', { class: 'badge waiting' }, '等待第 ' + (s.queue.indexOf(p.id) + 1) + ' 位');
    return h('span', { class: 'badge idle' }, '未举手');
  }

  function renderPeople(s) {
    return h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', null, '全员与举手（可代虚拟人员操作）'),
        h('span', { class: 'hint', style: 'margin-top:0' }, '主持人视图可替任意虚拟人员发出/撤销举手'),
      ]),
      h('div', { class: 'panel-body' }, [
        h('div', { class: 'people-grid' }, members.map(function (p) {
          var hand = s.hands[p.id];
          var busy = p.id === s.current || p.id === s.interrupt;
          return h('div', { class: 'person-card', key: p.id }, [
            h('div', { class: 'pc-top' }, [
              h('span', { class: 'pc-name' }, p.name),
              statusBadge(s, p),
            ]),
            hand ? h('div', { class: 'pc-code' }, '当前举手代号 …' + hand.handId.slice(-8)) : h('div', { class: 'pc-code muted' }, '无有效举手'),
            h('div', { class: 'pc-actions' }, [
              h('button', { class: 'btn success sm', 'data-raise': p.id, disabled: busy || !!hand }, hand ? '已举手' : '代举手'),
              h('button', { class: 'btn sm', 'data-lower': p.id, disabled: !hand }, '代撤销'),
              h('button', {
                class: 'btn warn sm',
                'data-interrupt': p.id,
                disabled: !s.current || !!s.interrupt || busy,
                title: !s.current ? '当前无人发言' : (s.interrupt ? '插话进行中' : ''),
              }, '临时插话'),
            ]),
          ]);
        })),
      ]),
    ]);
  }

  function render() {
    var s = Store.getState();
    return [
      renderStage(s),
      h('div', { class: 'grid-2' }, [
        renderQueue(s),
        renderPeople(s),
      ]),
      renderDemoPanel(),
    ];
  }

  // ---------- 事件处理 ----------
  function onClick(e) {
    var t = e.target.closest('[data-act],[data-raise],[data-lower],[data-interrupt],[data-reorder-move],[data-demo]');
    if (!t) return;

    if (t.dataset.demo) {
      var mode = t.dataset.demo;
      if (mode === 'step') runDemoStep();
      else if (mode === 'auto') startAuto();
      else if (mode === 'stop') stopAuto();
      else if (mode === 'reset') resetDemo();
      return;
    }

    var s = Store.getState();
    if (t.dataset.raise) ui.dispatch(R.actions.raise(t.dataset.raise));
    else if (t.dataset.lower) ui.dispatch(R.actions.lower(t.dataset.lower, (s.hands[t.dataset.lower] || {}).handId));
    else if (t.dataset.interrupt) ui.dispatch(R.actions.interrupt(t.dataset.interrupt));
    else if (t.dataset.reorderMove) {
      var parts = t.dataset.reorderMove.split('|');
      ui.dispatch(R.actions.moveReorder(Number(parts[0]), Number(parts[1])));
    } else if (t.dataset.act) {
      switch (t.dataset.act) {
        case 'next': ui.dispatch(R.actions.nextSpeaker()); break;
        case 'pause': ui.dispatch(R.actions.setPaused(true)); break;
        case 'resume': ui.dispatch(R.actions.setPaused(false)); break;
        case 'end-interrupt': ui.dispatch(R.actions.endInterrupt()); break;
        case 'reorder-open': ui.dispatch(R.actions.openReorder()); break;
        case 'reorder-apply': ui.dispatch(R.actions.applyReorder()); break;
        case 'reorder-cancel': ui.dispatch(R.actions.cancelReorder()); break;
      }
    }
  }

  window.HostView = { render: render, onClick: onClick };
})();
