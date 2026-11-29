/*
 * 固定样例：用同一组动作逐步核对插话保位、迟到撤销失效、重新举手与暂停重排。
 * 每一步：action(state) 生成动作；check(state) 返回 { ok, detail } 校验实际结果。
 */
(function () {
  'use strict';

  var R = window.PodiumReducer;
  var A = R.actions;
  var name = R.personName;

  // 记录 p3 第一次举手的代号，供“旧视图迟到撤销”一步使用
  var oldHandId = null;

  function fmt(state) {
    var parts = [];
    parts.push('发言：' + (state.current ? name(state.current) : '空'));
    if (state.interrupt) parts.push('插话：' + name(state.interrupt));
    parts.push('等待：' + (state.queue.length ? state.queue.map(name).join(' → ') : '（空）'));
    if (state.paused) parts.push('已暂停');
    return parts.join('｜');
  }

  // 通用校验：发言人 + 队列
  function expect(expectCurrent, expectQueue) {
    return function (state) {
      var curOk = state.current === expectCurrent;
      var qOk = JSON.stringify(state.queue) === JSON.stringify(expectQueue);
      var detail = fmt(state);
      if (!curOk) detail += '\n期望发言人：' + (expectCurrent ? name(expectCurrent) : '空');
      if (!qOk) detail += '\n期望队列：' + (expectQueue.length ? expectQueue.map(name).join(' → ') : '（空）');
      return { ok: curOk && qOk, detail: detail };
    };
  }

  // 只校验“最后一条记录是拦截”，业务状态沿用上一步
  function expectBlocked(state) {
    var last = state.log[state.log.length - 1];
    var ok = !!last && last.kind === 'blocked';
    return {
      ok: ok,
      detail: fmt(state) + '\n最后一条记录：' + (last ? last.text : '无'),
    };
  }

  var steps = [
    {
      title: '重置为初始状态',
      desc: '清空所有举手与顺序，保证样例可重复运行。',
      action: function () { return A.reset(); },
      check: function (s) { return { ok: s.current === null && s.queue.length === 0, detail: fmt(s) }; },
    },
    {
      title: '周舟举手',
      desc: '参与者发出举手，进入等待队列。',
      action: function () { return A.raise('p2'); },
      check: expect(null, ['p2']),
    },
    {
      title: '陈默、赵启依次举手',
      desc: '队列按举手先后排列。',
      action: function () { return A.raise('p3'); },
      check: expect(null, ['p2', 'p3']),
    },
    {
      title: '赵启举手',
      desc: '三人等待。',
      action: function () { return A.raise('p4'); },
      check: expect(null, ['p2', 'p3', 'p4']),
    },
    {
      title: '陈默重复举手（应被忽略）',
      desc: '同一人员在等待中不会出现两次，动作记入拦截记录。',
      action: function () { return A.raise('p3'); },
      check: function (s) {
        var b = expectBlocked(s);
        return { ok: b.ok && JSON.stringify(s.queue) === JSON.stringify(['p2', 'p3', 'p4']), detail: b.detail };
      },
    },
    {
      title: '主持人点“下一位”，周舟发言',
      desc: '队首出列开始发言，其举手被消费。',
      action: function () { return A.nextSpeaker(); },
      check: expect('p2', ['p3', 'p4']),
    },
    {
      title: '周舟发言中再举手（应被拦截）',
      desc: '正在发言的人无需举手。',
      action: function () { return A.raise('p2'); },
      check: expectBlocked,
    },
    {
      title: '陈默撤销举手',
      desc: '从等待队列移除，赵启前移。',
      action: function (s) { return A.lower('p3', s.hands.p3.handId); },
      check: expect('p2', ['p4']),
    },
    {
      title: '陈默重新举手',
      desc: '撤销后可再次举手，排到队尾并获得新的举手代号。',
      action: function () { return A.raise('p3'); },
      check: expect('p2', ['p4', 'p3']),
    },
    {
      title: '下一位：赵启发言',
      desc: '周舟发言结束，队首赵启接位。',
      action: function () { return A.nextSpeaker(); },
      check: expect('p4', ['p3']),
    },
    {
      title: '许知夏举手',
      desc: '为后续“从队列中插话”的场景做准备。',
      action: function () { return A.raise('p5'); },
      check: expect('p4', ['p3', 'p5']),
    },
    {
      title: '主持人临时请何越插话（不在队列）',
      desc: '赵启的位置被保留，何越直接插话。',
      action: function () { return A.interrupt('p6'); },
      check: function (s) {
        var ok = s.current === 'p4' && s.interrupt === 'p6' && s.pausedSpeaker === 'p4' &&
          JSON.stringify(s.queue) === JSON.stringify(['p3', 'p5']);
        return { ok: ok, detail: fmt(s) + '\n原发言人保留位：' + name(s.pausedSpeaker) };
      },
    },
    {
      title: '插话中尝试点“下一位”（应被拦截）',
      desc: '插话结束前顺序处理不能推进。',
      action: function () { return A.nextSpeaker(); },
      check: expectBlocked,
    },
    {
      title: '结束插话，赵启回到发言台',
      desc: '插话人离场，原发言人从保留位恢复，等待队列不变。',
      action: function () { return A.endInterrupt(); },
      check: expect('p4', ['p3', 'p5']),
    },
    {
      title: '主持人临时请许知夏插话（本在队列中）',
      desc: '插话人从等待队列移出，保证同一人不会在等待中出现两次。',
      action: function () { return A.interrupt('p5'); },
      check: function (s) {
        var ok = s.interrupt === 'p5' && s.pausedSpeaker === 'p4' &&
          JSON.stringify(s.queue) === JSON.stringify(['p3']) && !s.queue.includes('p5');
        return { ok: ok, detail: fmt(s) };
      },
    },
    {
      title: '结束插话，再次回到赵启',
      desc: '许知夏的插话结束，赵启继续，队列只剩陈默。',
      action: function () { return A.endInterrupt(); },
      check: expect('p4', ['p3']),
    },
    {
      title: '陈默用当前代号正确撤销',
      desc: '记下这一代号，模拟旧视图稍后拿着它迟到操作。',
      action: function (s) {
        oldHandId = s.hands.p3.handId;
        return A.lower('p3', oldHandId);
      },
      check: expect('p4', []),
    },
    {
      title: '陈默重新举手（获得新代号）',
      desc: '新举手与旧代号是两次独立操作。',
      action: function () { return A.raise('p3'); },
      check: function (s) {
        var ok = JSON.stringify(s.queue) === JSON.stringify(['p3']) && s.hands.p3.handId !== oldHandId;
        return { ok: ok, detail: fmt(s) + '\n旧代号 …' + oldHandId.slice(-8) + ' 已失效' };
      },
    },
    {
      title: '旧视图迟到的撤销（必须被拦截）',
      desc: '拿着上一次举手的旧代号撤销，不能撤掉后来新发的举手。',
      action: function () { return A.lower('p3', oldHandId); },
      check: function (s) {
        var b = expectBlocked(s);
        var stillRaised = !!s.hands.p3 && s.queue.includes('p3');
        return { ok: b.ok && stillRaised, detail: b.detail + '\n新举手仍然有效：' + (stillRaised ? '是' : '否') };
      },
    },
    {
      title: '主持人暂停顺序处理',
      desc: '只暂停推进，举手、撤销与重排仍可操作。',
      action: function () { return A.setPaused(true); },
      check: function (s) {
        return { ok: s.paused === true && s.current === 'p4', detail: fmt(s) };
      },
    },
    {
      title: '暂停时点“下一位”（应被拦截）',
      desc: '顺序处理暂停期间不能推进发言人。',
      action: function () { return A.nextSpeaker(); },
      check: expectBlocked,
    },
    {
      title: '许知夏举手（暂停期间仍可举手）',
      desc: '暂停只冻结顺序推进，不影响举手。',
      action: function () { return A.raise('p5'); },
      check: function (s) {
        return { ok: s.paused && JSON.stringify(s.queue) === JSON.stringify(['p3', 'p5']), detail: fmt(s) };
      },
    },
    {
      title: '何越举手',
      desc: '凑齐三人，准备预览重排。',
      action: function () { return A.raise('p6'); },
      check: function (s) {
        return { ok: JSON.stringify(s.queue) === JSON.stringify(['p3', 'p5', 'p6']), detail: fmt(s) };
      },
    },
    {
      title: '打开重排预览',
      desc: '草稿复制当前队列，应用前实际顺序不变。',
      action: function () { return A.openReorder(); },
      check: function (s) {
        var ok = !!s.reorder && JSON.stringify(s.reorder.draft) === JSON.stringify(['p3', 'p5', 'p6']) &&
          JSON.stringify(s.queue) === JSON.stringify(['p3', 'p5', 'p6']);
        return { ok: ok, detail: fmt(s) + '\n预览草稿：' + s.reorder.draft.map(name).join(' → ') };
      },
    },
    {
      title: '把队首陈默移到队尾（仅草稿）',
      desc: '实际队列仍是原顺序，两个视图看到的实际顺序一致。',
      action: function () { return A.moveReorder(0, 2); },
      check: function (s) {
        var ok = JSON.stringify(s.reorder.draft) === JSON.stringify(['p5', 'p6', 'p3']) &&
          JSON.stringify(s.queue) === JSON.stringify(['p3', 'p5', 'p6']);
        return { ok: ok, detail: fmt(s) + '\n草稿：' + s.reorder.draft.map(name).join(' → ') };
      },
    },
    {
      title: '应用重排',
      desc: '实际顺序一次性更新，主持与参与者视图通过同一份存储看到相同结果。',
      action: function () { return A.applyReorder(); },
      check: function (s) {
        var ok = s.reorder === null && JSON.stringify(s.queue) === JSON.stringify(['p5', 'p6', 'p3']);
        return { ok: ok, detail: fmt(s) };
      },
    },
    {
      title: '恢复顺序处理',
      desc: '解除暂停。',
      action: function () { return A.setPaused(false); },
      check: function (s) { return { ok: s.paused === false, detail: fmt(s) }; },
    },
    {
      title: '下一位：许知夏按新顺序发言',
      desc: '重排后的队首先出列。',
      action: function () { return A.nextSpeaker(); },
      check: expect('p5', ['p6', 'p3']),
    },
    {
      title: '收尾：不变量总核对',
      desc: '队列无重复、举手与队列一致、记录完整。可打开“变动记录”回看全过程。',
      action: function () { return { type: '__noop__' }; },
      check: function (s) {
        var errs = R.checkInvariants(s);
        return {
          ok: errs.length === 0,
          detail: fmt(s) + '\n不变量：' + (errs.length ? errs.join('；') : '全部通过') +
            '\n变动记录共 ' + s.log.length + ' 条（含被拦截操作）',
        };
      },
    },
  ];

  window.PodiumDemo = {
    steps: steps,
    // 供测试/重置使用
    reset: function () { oldHandId = null; },
  };
})();
