/* 参与者视图：以某位虚拟人员身份举手/撤销，查看发言台与实际顺序 */
(function () {
  'use strict';

  var R = window.PodiumReducer;
  var Store = window.PodiumStore;
  var ui = window.UI;
  var h = ui.h;
  var name = R.personName;
  var members = R.PEOPLE.filter(function (p) { return p.role === 'member'; });

  // 模拟一个“停留在旧页面的标签页”：记下当时的举手代号，之后用旧代号迟到撤销
  var staleTab = null; // { handId, label }

  function render(s) {
    var pref = Store.loadPref();
    var meId = pref.personId && R.PERSON_MAP[pref.personId] ? pref.personId : 'p2';
    var me = R.PERSON_MAP[meId];
    var myHand = s.hands[meId];
    var busy = meId === s.current || meId === s.interrupt;

    var myStatus = meId === s.interrupt
      ? h('span', { class: 'badge interrupt' }, '正在插话')
      : meId === s.current
        ? h('span', { class: 'badge speaking' }, '正在发言')
        : myHand
          ? h('span', { class: 'badge waiting' }, '等待第 ' + (s.queue.indexOf(meId) + 1) + ' 位')
          : h('span', { class: 'badge idle' }, '未举手');

    // 自己的操作区
    var myPanel = h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [
        h('h2', null, '我的操作'),
        h('div', { class: 'btn-row' }, [
          h('label', { class: 'muted' }, '以身份参与：'),
          h('select', { class: 'person-select', id: 'person-select' }, members.map(function (p) {
            return h('option', { value: p.id, selected: p.id === meId }, p.name);
          })),
        ]),
      ]),
      h('div', { class: 'panel-body' }, [
        h('div', { class: 'me-banner' }, [
          h('div', null, [
            h('div', { class: 'me-name' }, me.name),
            h('div', { style: 'margin-top:4px' }, [myStatus]),
          ]),
          h('div', { class: 'btn-row' }, [
            h('button', {
              class: 'btn success',
              'data-my': 'raise',
              disabled: busy || !!myHand,
            }, myHand ? '已举手（等待中）' : '举手'),
            h('button', {
              class: 'btn ghost-danger',
              'data-my': 'lower',
              disabled: !myHand,
            }, '撤销举手'),
            h('button', { class: 'btn', 'data-open-log': '' }, '变动记录'),
          ]),
        ]),
        myHand
          ? h('div', { class: 'hand-code-box', style: 'margin-top:14px' }, [
              '当前有效举手代号：', h('code', null, '…' + myHand.handId.slice(-8)),
              h('div', { class: 'hint', style: 'margin-top:4px' }, '撤销时必须携带这个代号；代号不匹配的迟到撤销会被拒绝。'),
            ])
          : h('p', { class: 'hint' }, busy ? '你正在发言/插话，无需举手。' : '还没有举手，点击“举手”进入等待队列。'),
        renderStaleBox(s, meId, myHand),
      ]),
    ]);

    // 发言台（只读）
    var stagePanel = h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [h('h2', null, '发言台（只读）')]),
      h('div', { class: 'panel-body' }, [
        h('div', { class: 'stage' }, [
          h('div', { class: 'stage-slot' + (s.current ? ' speaking active' : '') }, [
            h('div', { class: 'slot-label' }, '🎤 正在发言'),
            s.current ? h('div', { class: 'slot-name' }, name(s.current)) : h('div', { class: 'slot-name muted' }, '空'),
          ]),
          h('div', { class: 'stage-slot' + (s.pausedSpeaker ? ' paused active' : '') }, [
            h('div', { class: 'slot-label' }, '⏸ 位置保留'),
            s.pausedSpeaker ? h('div', { class: 'slot-name' }, name(s.pausedSpeaker)) : h('div', { class: 'slot-name muted' }, '无'),
          ]),
          h('div', { class: 'stage-slot' + (s.interrupt ? ' interrupt active' : '') }, [
            h('div', { class: 'slot-label' }, '⚡ 临时插话'),
            s.interrupt ? h('div', { class: 'slot-name' }, name(s.interrupt)) : h('div', { class: 'slot-name muted' }, '无'),
          ]),
        ]),
        s.paused ? h('p', { class: 'hint' }, '主持人已暂停顺序处理（举手、撤销仍可进行）。') : null,
      ]),
    ]);

    return [
      myPanel,
      h('div', { class: 'grid-2' }, [
        stagePanel,
        renderQueuePanel(s),
      ]),
      renderPeoplePanel(s, meId),
    ];
  }

  // 实际等待顺序：与主持人视图同源，永远显示同一份顺序
  function renderQueuePanel(s) {
    var items = s.queue.length
      ? s.queue.map(function (id, idx) {
          return h('li', { class: 'queue-item', key: id }, [
            h('span', { class: 'queue-pos' }, String(idx + 1)),
            h('div', null, [
              h('div', { class: 'q-name' }, name(id)),
              h('div', { class: 'q-code' }, '举手代号 …' + ((s.hands[id] || {}).handId || '—').slice(-8)),
            ]),
          ]);
        })
      : [h('div', { class: 'queue-empty' }, '暂无等待人员')];

    var note = s.reorder
      ? h('div', { class: 'preview-banner' }, '主持人正在预览重排，尚未应用；以下仍是双方一致的实际顺序。')
      : h('div', { class: 'hint' }, '与主持人视图共享同一份状态，顺序始终一致。');

    return h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [h('h2', null, '接下来的顺序（实际）')]),
      h('div', { class: 'panel-body' }, [note, h('ul', { class: 'queue-list' }, items)]),
    ]);
  }

  // 旧视图迟到撤销模拟
  function renderStaleBox(s, meId, myHand) {
    var captureBtn = myHand
      ? h('button', {
          class: 'btn sm',
          'data-stale': 'capture',
          disabled: !!(staleTab && staleTab.handId === myHand.handId),
          title: '模拟另一个停留在旧页面的标签页，记下当前举手代号',
        }, staleTab && staleTab.handId === myHand.handId ? '旧视图已定格在此代号' : '让旧视图定格当前代号')
      : h('button', { class: 'btn sm', disabled: true }, '先举手才能定格旧视图');

    var staleInfo = staleTab
      ? h('div', { class: 'kv-line', style: 'margin:8px 0' }, [
          h('span', null, '旧视图持有的代号：'),
          h('code', { class: 'mono' }, '…' + staleTab.handId.slice(-8)),
          staleTab.handId !== (myHand && myHand.handId)
            ? h('span', { class: 'badge blocked' }, '已过期')
            : h('span', { class: 'badge waiting' }, '与当前一致'),
        ])
      : h('p', { class: 'hint', style: 'margin:6px 0' }, '尚未定格旧视图。');

    return h('div', { class: 'stale-box' }, [
      h('h3', null, '🕰 模拟“旧视图迟到的撤销”'),
      h('p', null, '先让旧视图定格代号，再撤销并重新举手（代号会更新），最后让旧视图用旧代号撤销——新举手应保持有效。'),
      captureBtn,
      staleInfo,
      h('div', { class: 'btn-row' }, [
        h('button', {
          class: 'btn ghost-danger sm',
          'data-stale': 'lower',
          disabled: !staleTab,
          title: '用旧视图保存的旧代号发起撤销',
        }, '用旧代号迟到撤销'),
        h('button', { class: 'btn sm', 'data-stale': 'clear', disabled: !staleTab }, '清除旧视图'),
      ]),
    ]);
  }

  function renderPeoplePanel(s, meId) {
    return h('section', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [h('h2', null, '全员状态（只读）')]),
      h('div', { class: 'panel-body' }, [
        h('div', { class: 'people-grid' }, members.map(function (p) {
          var hand = s.hands[p.id];
          var badge = p.id === s.interrupt
            ? h('span', { class: 'badge interrupt' }, '插话中')
            : p.id === s.current
              ? h('span', { class: 'badge speaking' }, '发言中')
              : hand
                ? h('span', { class: 'badge waiting' }, '等待第 ' + (s.queue.indexOf(p.id) + 1) + ' 位')
                : h('span', { class: 'badge idle' }, '未举手');
          return h('div', { class: 'person-card' + (p.id === meId ? ' me' : ''), key: p.id }, [
            h('div', { class: 'pc-top' }, [
              h('span', { class: 'pc-name' }, p.name + (p.id === meId ? '（我）' : '')),
              badge,
            ]),
            h('div', { class: 'pc-code' }, hand ? '举手代号 …' + hand.handId.slice(-8) : '无有效举手'),
          ]);
        })),
      ]),
    ]);
  }

  function onChange(e) {
    var select = e.target.closest('#person-select');
    if (!select) return;
    var pref = Store.loadPref();
    pref.personId = select.value;
    Store.savePref(pref);
    staleTab = null; // 切换身份后旧视图不再适用
    ui.rerender();
  }

  function myId() {
    var id = Store.loadPref().personId;
    return id && R.PERSON_MAP[id] ? id : 'p2';
  }

  function onClick(e) {
    var my = e.target.closest('[data-my]');
    if (my) {
      var meId = myId();
      var s = Store.getState();
      if (my.dataset.my === 'raise') ui.dispatch(R.actions.raise(meId));
      else if (my.dataset.my === 'lower') {
        var hand = s.hands[meId];
        if (hand) ui.dispatch(R.actions.lower(meId, hand.handId));
      }
      return;
    }

    var stale = e.target.closest('[data-stale]');
    if (stale) {
      var id = myId();
      var state = Store.getState();
      var currentHand = state.hands[id];
      var mode = stale.dataset.stale;
      if (mode === 'capture') {
        if (currentHand) {
          staleTab = { handId: currentHand.handId };
          ui.toast('旧视图已定格代号 …' + currentHand.handId.slice(-8));
          ui.rerender();
        }
      } else if (mode === 'lower') {
        if (staleTab) {
          // 关键：用旧代号撤销，若代号已更新则被状态机拦截
          ui.dispatch(R.actions.lower(id, staleTab.handId));
        }
      } else if (mode === 'clear') {
        staleTab = null;
        ui.rerender();
      }
    }
  }

  window.ParticipantView = {
    render: render,
    onClick: onClick,
    onChange: onChange,
    resetStale: function () { staleTab = null; },
  };
})();
