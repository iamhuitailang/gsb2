/*
 * localStorage 持久化：
 *  - 草稿规则 + 待确认标记
 *  - 当前样本、diff 比较项勾选（用错误 id 作稳定 key，重新加载样例后可恢复）
 *  - 冻结的评分结果快照（规则变更不影响快照内容）
 */
(function (global) {
  'use strict';

  var Data = global.GRData || (typeof require === 'function' ? require('./data.js') : null);
  var KEYS = {
    draft: 'gr.draft.v' + Data.VERSION,
    state: 'gr.state.v' + Data.VERSION,
    freezes: 'gr.freezes.v' + Data.VERSION
  };

  function read(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (raw === null) { return fallback; }
      return JSON.parse(raw);
    } catch (err) {
      return fallback;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      return false;
    }
  }

  function remove(key) {
    try { localStorage.removeItem(key); } catch (err) { /* ignore */ }
  }

  function defaultDraftState() {
    return {
      rules: Data.buildDraftRules(),
      meta: {
        pendingRuleId: Data.DRAFT_META_INIT.pendingRuleId,
        pendingNote: Data.DRAFT_META_INIT.pendingNote,
        savedAt: null,
        dirty: false
      }
    };
  }

  function defaultAppState() {
    return {
      selectedSampleId: Data.SAMPLES[0].id,
      // { [sampleId]: [rowKey, ...] }，rowKey 由错误 id 构成，重新加载样例后仍可匹配
      selectedDiffRows: {},
      activeTab: 'diff'
    };
  }

  function loadDraft() {
    var saved = read(KEYS.draft, null);
    if (!saved || !Array.isArray(saved.rules)) {
      return defaultDraftState();
    }
    // 参考规则新增 id 时，自动补齐到草稿，避免引擎匹配缺项
    var byId = {};
    saved.rules.forEach(function (r) { byId[r.id] = r; });
    Data.REFERENCE_RULES.forEach(function (ref) {
      if (!byId[ref.id]) {
        var copy = JSON.parse(JSON.stringify(ref));
        saved.rules.push(copy);
        byId[ref.id] = copy;
      }
    });
    saved.meta = saved.meta || defaultDraftState().meta;
    // 待确认标记指向的规则若已不存在，自动清空，避免下拉框出现悬空选项
    if (saved.meta.pendingRuleId &&
      !saved.rules.some(function (r) { return r.id === saved.meta.pendingRuleId; })) {
      saved.meta.pendingRuleId = null;
    }
    return saved;
  }

  function saveDraft(draftState) {
    write(KEYS.draft, draftState);
  }

  function clearDraft() {
    remove(KEYS.draft);
  }

  function loadAppState() {
    var state = read(KEYS.state, null);
    var fallback = defaultAppState();
    if (!state) { return fallback; }
    return {
      selectedSampleId: state.selectedSampleId || fallback.selectedSampleId,
      selectedDiffRows: state.selectedDiffRows || {},
      activeTab: state.activeTab || fallback.activeTab
    };
  }

  function saveAppState(state) {
    write(KEYS.state, state);
  }

  function loadFreezes() {
    var list = read(KEYS.freezes, []);
    return Array.isArray(list) ? list : [];
  }

  function saveFreezes(list) {
    write(KEYS.freezes, list);
  }

  function addFreeze(snapshot) {
    var list = loadFreezes();
    list.unshift(snapshot);
    saveFreezes(list);
    return list;
  }

  function removeFreeze(id) {
    var list = loadFreezes().filter(function (s) { return s.id !== id; });
    saveFreezes(list);
    return list;
  }

  function mergeImportedFreezes(imported) {
    var list = loadFreezes();
    var existing = {};
    list.forEach(function (s) { existing[s.id] = true; });
    var added = 0;
    imported.forEach(function (s) {
      if (!s || !s.id || existing[s.id]) { return; }
      list.unshift(s);
      existing[s.id] = true;
      added += 1;
    });
    saveFreezes(list);
    return { list: list, added: added };
  }

  global.GRStorage = {
    KEYS: KEYS,
    loadDraft: loadDraft,
    saveDraft: saveDraft,
    clearDraft: clearDraft,
    defaultDraftState: defaultDraftState,
    loadAppState: loadAppState,
    saveAppState: saveAppState,
    defaultAppState: defaultAppState,
    loadFreezes: loadFreezes,
    saveFreezes: saveFreezes,
    addFreeze: addFreeze,
    removeFreeze: removeFreeze,
    mergeImportedFreezes: mergeImportedFreezes
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.GRStorage;
  }
})(typeof window !== 'undefined' ? window : globalThis);
