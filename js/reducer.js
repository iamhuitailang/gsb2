/*
 * 发言台状态机（纯函数，无 DOM 依赖）
 * UMD：浏览器挂到 window.PodiumReducer，Node 下 module.exports
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PodiumReducer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- 固定虚拟人员：1 名主持人 + 6 名参与者 ----
  const PEOPLE = [
    { id: 'p1', name: '林岚', role: 'host' },
    { id: 'p2', name: '周舟', role: 'member' },
    { id: 'p3', name: '陈默', role: 'member' },
    { id: 'p4', name: '赵启', role: 'member' },
    { id: 'p5', name: '许知夏', role: 'member' },
    { id: 'p6', name: '何越', role: 'member' },
    { id: 'p7', name: '方澄', role: 'member' },
  ];
  const PERSON_MAP = Object.fromEntries(PEOPLE.map((p) => [p.id, p]));
  const personName = (id) => (id && PERSON_MAP[id] ? PERSON_MAP[id].name : '—');
  const shortHand = (handId) => String(handId).slice(-8);

  let counter = 0;
  function uid(prefix) {
    counter += 1;
    return (
      prefix +
      '-' +
      Date.now().toString(36) +
      '-' +
      counter.toString(36) +
      Math.random().toString(36).slice(2, 6)
    );
  }
  const now = () => Date.now();

  function initialState() {
    return {
      version: 1,
      seq: 0, // 每次落日志（含被拦截的操作）都 +1，跨标签页据此判断是否有新版本
      current: null, // 正常发言中的人
      pausedSpeaker: null, // 被插话暂时挂起的原发言人
      interrupt: null, // 正在插话的人
      queue: [], // 等待发言顺序，保证同一人只出现一次
      hands: {}, // personId -> { handId, at }，有效举手及其代号
      paused: false, // 只暂停“顺序处理”，举手/撤销仍可进行
      reorder: null, // 重排预览：{ original: [], draft: [] }，应用前不影响实际顺序
      log: [], // 变动记录（含被拦截的操作）
      updatedAt: null,
    };
  }

  // ---- action creators ----
  const raise = (personId) => ({ type: 'RAISE', personId, at: now() });
  const lower = (personId, handId) => ({ type: 'LOWER', personId, handId, at: now() });
  const nextSpeaker = () => ({ type: 'NEXT', at: now() });
  const interrupt = (personId) => ({ type: 'INTERRUPT', personId, at: now() });
  const endInterrupt = () => ({ type: 'END_INTERRUPT', at: now() });
  const setPaused = (paused) => ({ type: 'SET_PAUSED', paused: !!paused, at: now() });
  const openReorder = () => ({ type: 'REORDER_OPEN', at: now() });
  const moveReorder = (from, to) => ({ type: 'REORDER_MOVE', from, to, at: now() });
  const cancelReorder = () => ({ type: 'REORDER_CANCEL', at: now() });
  const applyReorder = () => ({ type: 'REORDER_APPLY', at: now() });
  const reset = () => ({ type: 'RESET', at: now() });

  function addLog(state, type, personId, text, kind) {
    const seq = state.seq + 1;
    return {
      ...state,
      seq,
      updatedAt: now(),
      log: [
        ...state.log,
        { id: 'e' + seq, seq, at: now(), type, personId: personId || null, text, kind: kind || 'event' },
      ],
    };
  }

  // 被拦截/无效的操作不改变业务状态，只记入变动记录，便于回看核对
  function blocked(state, action, reason) {
    const who = action.personId ? personName(action.personId) : '主持人';
    return addLog(state, 'BLOCKED', action.personId || null, `【已拦截】${who}：${reason}`, 'blocked');
  }

  function reducer(state, action) {
    state = state || initialState();
    switch (action.type) {
      case 'RAISE': {
        if (!PERSON_MAP[action.personId]) return blocked(state, action, '人员不存在');
        if (action.personId === state.current) return blocked(state, action, '正在发言中，无需举手');
        if (action.personId === state.interrupt) return blocked(state, action, '正在插话中，无需举手');
        if (state.hands[action.personId])
          return blocked(state, action, '该人员已有有效举手，重复举手被忽略（等待中不会出现两次）');
        const handId = action.handId || uid('h');
        const hands = { ...state.hands, [action.personId]: { handId, at: action.at || now() } };
        let queue = state.queue;
        if (!queue.includes(action.personId)) queue = [...queue, action.personId];
        const s = { ...state, hands, queue };
        return addLog(
          s,
          'RAISE',
          action.personId,
          `${personName(action.personId)} 举手（代号 ${shortHand(handId)}），进入等待队列第 ${queue.length} 位`
        );
      }

      case 'LOWER': {
        const hand = state.hands[action.personId];
        if (!hand) return blocked(state, action, '该人员当前没有有效举手，撤销被忽略');
        // 关键规则：旧视图拿着过期代号的迟到撤销，不能撤掉后来新发的举手
        if (action.handId && hand.handId !== action.handId)
          return blocked(
            state,
            action,
            `迟到的撤销：当前举手代号为 ${shortHand(hand.handId)}，旧视图代号 ${shortHand(
              action.handId
            )} 已失效，撤销被忽略，新举手保持有效`
          );
        const hands = { ...state.hands };
        delete hands[action.personId];
        const queue = state.queue.filter((id) => id !== action.personId);
        const s = { ...state, hands, queue };
        return addLog(
          s,
          'LOWER',
          action.personId,
          `${personName(action.personId)} 撤销举手（代号 ${shortHand(hand.handId)}），移出等待队列`
        );
      }

      case 'NEXT': {
        if (state.paused) return blocked(state, action, '顺序处理已暂停，请先恢复');
        if (state.interrupt) return blocked(state, action, '插话进行中，请先结束插话再继续');
        if (state.queue.length === 0) return blocked(state, action, '等待队列为空，无人可接');
        const nextId = state.queue[0];
        const hands = { ...state.hands };
        delete hands[nextId]; // 轮到发言即消费掉这次举手
        const s = {
          ...state,
          current: nextId,
          pausedSpeaker: null,
          queue: state.queue.slice(1),
          hands,
        };
        return addLog(s, 'NEXT', nextId, `轮到 ${personName(nextId)} 开始发言`);
      }

      case 'INTERRUPT': {
        if (!state.current) return blocked(state, action, '当前无人发言，可直接使用“下一位”');
        if (state.interrupt)
          return blocked(state, action, `插话进行中（${personName(state.interrupt)}），请先结束当前插话`);
        const id = action.personId;
        if (!PERSON_MAP[id]) return blocked(state, action, '人员不存在');
        if (id === state.current) return blocked(state, action, '该人员正在发言，无需插话');
        const wasWaiting = state.queue.includes(id);
        const hands = { ...state.hands };
        delete hands[id];
        // 若插话人本在等待队列，一并移出，保证同一人不会在等待中出现两次
        const queue = state.queue.filter((x) => x !== id);
        const s = { ...state, pausedSpeaker: state.current, interrupt: id, queue, hands };
        return addLog(
          s,
          'INTERRUPT',
          id,
          `主持人临时请 ${personName(id)} 插话，原发言人 ${personName(
            state.current
          )} 的位置已保留${wasWaiting ? '；插话人原在等待队列中，已移出避免重复' : ''}`
        );
      }

      case 'END_INTERRUPT': {
        if (!state.interrupt) return blocked(state, action, '当前没有进行中的插话');
        const interrupter = state.interrupt;
        const resume = state.pausedSpeaker;
        const s = { ...state, interrupt: null, pausedSpeaker: null, current: resume };
        return addLog(
          s,
          'END_INTERRUPT',
          interrupter,
          `结束 ${personName(interrupter)} 的插话，回到 ${
            resume ? personName(resume) + ' 继续发言' : '空发言台'
          }`
        );
      }

      case 'SET_PAUSED': {
        const paused = !!action.paused;
        if (state.paused === paused)
          return blocked(state, action, paused ? '已经处于暂停状态' : '当前并未暂停');
        const s = { ...state, paused };
        return addLog(
          s,
          paused ? 'PAUSE' : 'RESUME',
          null,
          paused ? '主持人暂停顺序处理（举手、撤销、重排仍可进行）' : '主持人恢复顺序处理'
        );
      }

      case 'REORDER_OPEN': {
        if (!state.paused) return blocked(state, action, '请先暂停顺序处理，再预览重排');
        if (state.reorder) return blocked(state, action, '重排预览已经打开');
        const s = { ...state, reorder: { original: [...state.queue], draft: [...state.queue] } };
        return addLog(s, 'REORDER_OPEN', null, '打开重排预览，应用前实际顺序不变');
      }

      case 'REORDER_MOVE': {
        if (!state.reorder) return blocked(state, action, '没有打开的重排预览');
        const draft = [...state.reorder.draft];
        if (draft.length < 2) return blocked(state, action, '等待队列不足两人，无需重排');
        const from = Number(action.from);
        const to = Number(action.to);
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= draft.length || to >= draft.length)
          return blocked(state, action, '重排位置无效');
        const [item] = draft.splice(from, 1);
        draft.splice(to, 0, item);
        return { ...state, reorder: { ...state.reorder, draft } };
      }

      case 'REORDER_CANCEL': {
        if (!state.reorder) return blocked(state, action, '没有打开的重排预览');
        const s = { ...state, reorder: null };
        return addLog(s, 'REORDER_CANCEL', null, '取消重排预览，实际顺序不变');
      }

      case 'REORDER_APPLY': {
        if (!state.reorder) return blocked(state, action, '没有打开的重排预览');
        const draft = state.reorder.draft;
        const sameSet =
          draft.length === state.queue.length &&
          new Set(draft).size === draft.length &&
          draft.every((id) => state.queue.includes(id));
        if (!sameSet)
          return blocked(
            state,
            action,
            '预览期间等待名单发生变化，重排草稿已过期，请取消后重新预览'
          );
        const s = { ...state, queue: [...draft], reorder: null };
        return addLog(
          s,
          'REORDER_APPLY',
          null,
          `应用重排，等待顺序变为：${draft.map(personName).join(' → ')}`
        );
      }

      case 'RESET': {
        const s = initialState();
        return addLog(s, 'RESET', null, '主持人重置演练，所有举手与顺序已清空');
      }

      default:
        return state;
    }
  }

  // 不变量：任何操作后都应成立，供固定样例与随机压测核对
  function checkInvariants(state) {
    const errs = [];
    if (new Set(state.queue).size !== state.queue.length) errs.push('等待队列存在重复人员');
    for (const id of state.queue) if (!state.hands[id]) errs.push(`${personName(id)} 在队列中却没有有效举手`);
    for (const id of Object.keys(state.hands)) {
      if (id === state.current || id === state.interrupt)
        errs.push(`${personName(id)} 正在发言却仍保留举手记录`);
      if (!state.queue.includes(id)) errs.push(`${personName(id)} 有有效举手却不在等待队列中`);
    }
    if (state.interrupt && !state.pausedSpeaker) errs.push('插话存在但原发言人位置丢失');
    if (state.reorder && state.reorder.draft.length !== state.queue.length)
      errs.push('重排草稿与实际队列长度不一致');
    return errs;
  }

  // 便于测试与演示的简要快照
  function snapshot(state) {
    return {
      current: state.current,
      interrupt: state.interrupt,
      pausedSpeaker: state.pausedSpeaker,
      paused: state.paused,
      queue: [...state.queue],
      hands: Object.keys(state.hands).sort(),
    };
  }

  return {
    PEOPLE,
    PERSON_MAP,
    personName,
    initialState,
    reducer,
    checkInvariants,
    snapshot,
    actions: { raise, lower, nextSpeaker, interrupt, endInterrupt, setPaused, openReorder, moveReorder, cancelReorder, applyReorder, reset },
  };
});
