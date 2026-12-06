/*
 * 纯状态机:不碰 DOM / localStorage / 定时器,可在 Node 下单测。
 *
 * 竞态保护的核心约定:
 *  - 每次用户修改都会把该项草稿版本 draftVer 自增,并记录草稿内容。
 *  - 保存请求「快照」发起那一刻的 draftVer 作为 reqVer 带给服务端。
 *  - 响应回来时按 reqVersion 对账:
 *      成功:仅当 reqVer === 当前 draftVer(响应期间用户没有再改)才写入 saved*,
 *            否则只结束进行中计数 —— 旧结果绝不能覆盖更新的草稿。
 *      失败:草稿原样保留;若没有更新版本的请求仍在飞行,就把错误挂到该项上
 *            (即使失败的是旧版本,只要草稿从未被确认过,用户仍需要重试)。
 *  - 草稿只能由用户输入修改,任何网络响应都不会改写 draft*。
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    global.Store = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STATUS_IDLE = 'idle';
  var STATUS_DIRTY = 'dirty';
  var STATUS_SAVING = 'saving';
  var STATUS_ERROR = 'error';
  var STATUS_SYNCED = 'synced';

  /** 取某一项的状态对象,缺失时惰性创建。 */
  function entry(state, deviceId, itemId) {
    if (!state.devices[deviceId]) state.devices[deviceId] = { items: {} };
    var dev = state.devices[deviceId];
    if (!dev.items[itemId]) {
      dev.items[itemId] = {
        draftValue: null,
        draftNote: '',
        draftVer: 0,
        savedValue: null,
        savedNote: '',
        savedVer: 0,
        lastSentVer: 0, // 最近一次已发请求携带的版本,用于避免重复发送、支持重叠保存
        inflight: 0,
        lastError: null
      };
    }
    return dev.items[itemId];
  }

  /** 用户修改草稿(值或备注),版本号 +1,并清掉之前留下的错误提示。 */
  function setDraft(state, deviceId, itemId, patch) {
    var it = entry(state, deviceId, itemId);
    if (Object.prototype.hasOwnProperty.call(patch, 'value')) it.draftValue = patch.value;
    if (Object.prototype.hasOwnProperty.call(patch, 'note')) it.draftNote = patch.note;
    it.draftVer += 1;
    it.lastError = null;
    return it;
  }

  /** 发起一次保存:记录进行中数量与已发送版本,返回请求需要携带的版本号与负载。 */
  function beginSave(state, deviceId, itemId) {
    var it = entry(state, deviceId, itemId);
    var reqVer = it.draftVer;
    it.inflight += 1;
    it.lastSentVer = reqVer;
    return {
      deviceId: deviceId,
      itemId: itemId,
      reqVer: reqVer,
      payload: {
        value: it.draftValue,
        note: it.draftNote
      }
    };
  }

  /**
   * 是否值得再发一次保存:
   *  - 存在尚未发送过的新草稿版本(draftVer > lastSentVer),即使旧请求还在飞行也可发,
   *    这正是「连续修改两次、两次保存重叠」的入口;
   *  - 或上一次结果是失败且没有请求在飞行(失败重试,草稿版本未变也允许重发)。
   */
  function canSave(state, deviceId, itemId) {
    var it = entry(state, deviceId, itemId);
    if (it.draftValue == null) return false;
    if (it.draftVer > it.lastSentVer) return true;
    return !!it.lastError && it.inflight === 0;
  }

  /**
   * 处理单项保存结果。
   * 返回 { applied: bool, reason: string }
   *  - applied=true:已写为已保存值;
   *  - reason:
   *      saved          成功且为最新版本,已落库
   *      stale-success  成功但版本过期(用户期间又改了),不落库、不碰草稿
   *      failed         失败,草稿保留并挂错误(等待重试)
   *      stale-failure  失败且有更新版本的请求仍在飞行,错误让位给新请求
   */
  function resolveSave(state, deviceId, itemId, result) {
    var it = entry(state, deviceId, itemId);
    if (it.inflight > 0) it.inflight -= 1;
    var reqVer = result.reqVer;

    if (result.ok) {
      if (reqVer === it.draftVer) {
        it.savedValue = it.draftValue;
        it.savedNote = it.draftNote;
        it.savedVer = reqVer;
        it.lastError = null;
        return { applied: true, reason: 'saved' };
      }
      // 旧请求成功,但用户期间已经改出新草稿:只结束计数,不动 saved*,更不动 draft*。
      return { applied: false, reason: 'stale-success' };
    }

    // 失败:草稿永不回退。还有更新版本的请求在飞时,错误让位;否则挂出错误等待重试。
    if (it.inflight > 0) {
      return { applied: false, reason: 'stale-failure' };
    }
    it.lastError = result.error || '保存失败';
    return { applied: false, reason: 'failed' };
  }

  /** 派生 UI 状态。 */
  function getStatus(it) {
    if (it.inflight > 0) return STATUS_SAVING;
    if (it.lastError) return STATUS_ERROR;
    if (it.draftVer > it.savedVer) return STATUS_DIRTY;
    if (it.savedVer > 0) return STATUS_SYNCED;
    return STATUS_IDLE;
  }

  function isDirty(it) { return it.draftVer > it.savedVer; }
  function hasError(it) { return !!it.lastError; }

  /** 按状态分组列出某设备的检查项。 */
  function lists(state, deviceId, itemIds) {
    var out = { dirty: [], error: [], inflight: [], synced: [], idle: [] };
    itemIds.forEach(function (id) {
      var s = getStatus(entry(state, deviceId, id));
      if (s === STATUS_SAVING) out.inflight.push(id);
      else if (s === STATUS_ERROR) out.error.push(id);
      else if (s === STATUS_DIRTY) out.dirty.push(id);
      else if (s === STATUS_SYNCED) out.synced.push(id);
      else out.idle.push(id);
    });
    return out;
  }

  /** 重置某设备的全部草稿与已保存值。 */
  function resetDevice(state, deviceId) {
    state.devices[deviceId] = { items: {} };
  }

  return {
    STATUS: {
      IDLE: STATUS_IDLE,
      DIRTY: STATUS_DIRTY,
      SAVING: STATUS_SAVING,
      ERROR: STATUS_ERROR,
      SYNCED: STATUS_SYNCED
    },
    entry: entry,
    setDraft: setDraft,
    beginSave: beginSave,
    canSave: canSave,
    resolveSave: resolveSave,
    getStatus: getStatus,
    isDirty: isDirty,
    hasError: hasError,
    lists: lists,
    resetDevice: resetDevice
  };
});
