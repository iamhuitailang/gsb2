/*
 * state.js — 应用状态
 *  - layers: 覆盖层(可多层, 按顺序叠加在内置主题之上)
 *  - baseline: 对照组快照, 锁定后不再随编辑变化, 除非显式重新锁定/重置
 *  - 撤销/重做: 只存在内存里(本次会话), 关闭页面即清空 —— 满足"撤销只影响本次修改"
 *  - 草稿: 允许带循环/对比度提醒保存, 持久化到 localStorage
 */
(function (root, factory) {
  const api = factory(
    typeof module === 'object' && module.exports ? require('./tokens.js') : root.ThemeTokens,
    typeof module === 'object' && module.exports ? require('./engine.js') : root.ThemeEngine
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThemeState = api;
})(typeof self !== 'undefined' ? self : globalThis, function (T, E) {
  'use strict';

  const STORAGE_KEY = 'theme-debugger-state-v1';
  let seq = 1;
  const uid = (p) => p + '-' + Date.now().toString(36) + '-' + (seq++);

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function defaultState() {
    return {
      baseTheme: 'light',
      layers: [],
      baseline: null, // { baseTheme, layers, lockedAt, label }
      drafts: [],
      sampleLayerId: null
    };
  }

  function loadPersisted() {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      const s = defaultState();
      if (T.BUILTIN_THEMES[data.baseTheme]) s.baseTheme = data.baseTheme;
      if (Array.isArray(data.layers)) s.layers = dataLayers(data.layers);
      if (Array.isArray(data.drafts)) s.drafts = data.drafts;
      if (data.baseline && data.baseline.layers) s.baseline = data.baseline;
      if (data.sampleLayerId) s.sampleLayerId = data.sampleLayerId;
      return s;
    } catch (err) {
      console.warn('读取本地状态失败, 使用默认状态', err);
      return null;
    }
  }

  function dataLayers(layers) {
    return layers.map((l, i) => ({
      id: l.id || uid('layer'),
      name: String(l.name || ('覆盖层 ' + (i + 1))),
      entries: l.entries && typeof l.entries === 'object' ? l.entries : {}
    }));
  }

  function createStore() {
    let state = loadPersisted() || defaultState();
    const listeners = new Set();
    // 会话内历史, 不持久化
    const undoStack = [];
    const redoStack = [];

    function persist() {
      if (typeof localStorage === 'undefined') return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          baseTheme: state.baseTheme,
          layers: state.layers,
          baseline: state.baseline,
          drafts: state.drafts,
          sampleLayerId: state.sampleLayerId
        }));
      } catch (err) { console.warn('持久化失败', err); }
    }

    function emit() { persist(); listeners.forEach(fn => fn(state)); }
    function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
    const getState = () => state;

    // 所有变更入口先记历史; baseline 与 drafts 不进撤销栈(它们本身就是快照)
    function snapshotForHistory() {
      return { baseTheme: state.baseTheme, layers: clone(state.layers), sampleLayerId: state.sampleLayerId };
    }
    function pushHistory() {
      undoStack.push(snapshotForHistory());
      if (undoStack.length > 100) undoStack.shift();
      redoStack.length = 0;
    }

    function undo() {
      if (!undoStack.length) return false;
      redoStack.push(snapshotForHistory());
      const prev = undoStack.pop();
      state.baseTheme = prev.baseTheme;
      state.layers = prev.layers;
      state.sampleLayerId = prev.sampleLayerId || null;
      emit();
      return true;
    }
    function redo() {
      if (!redoStack.length) return false;
      undoStack.push(snapshotForHistory());
      const next = redoStack.pop();
      state.baseTheme = next.baseTheme;
      state.layers = next.layers;
      state.sampleLayerId = next.sampleLayerId || null;
      emit();
      return true;
    }
    const canUndo = () => undoStack.length > 0;
    const canRedo = () => redoStack.length > 0;

    // ---------- 基础主题 ----------
    function setBaseTheme(name) {
      if (!T.BUILTIN_THEMES[name] || name === state.baseTheme) return;
      pushHistory();
      state.baseTheme = name;
      emit();
    }

    // ---------- 覆盖层 ----------
    function addLayer(name) {
      pushHistory();
      const layer = { id: uid('layer'), name: name || ('覆盖层 ' + (state.layers.length + 1)), entries: {} };
      state.layers.push(layer);
      emit();
      return layer;
    }
    function removeLayer(id) {
      pushHistory();
      state.layers = state.layers.filter(l => l.id !== id);
      if (state.sampleLayerId === id) state.sampleLayerId = null;
      emit();
    }
    function markSampleLayer(id) {
      state.sampleLayerId = id;
      emit();
    }
    function clearSampleLayer() {
      pushHistory();
      state.layers = state.layers.filter(l => l.id !== state.sampleLayerId);
      state.sampleLayerId = null;
      emit();
    }
    function renameLayer(id, name) {
      const layer = state.layers.find(l => l.id === id);
      if (!layer) return;
      pushHistory();
      layer.name = name;
      emit();
    }
    function moveLayer(id, dir) {
      const i = state.layers.findIndex(l => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= state.layers.length) return;
      pushHistory();
      [state.layers[i], state.layers[j]] = [state.layers[j], state.layers[i]];
      emit();
    }

    // 单角色覆盖。entry=null 表示删除该角色的覆盖
    function setRoleEntry(layerId, role, entry) {
      const layer = state.layers.find(l => l.id === layerId);
      if (!layer) return;
      pushHistory();
      if (entry === null) delete layer.entries[role];
      else layer.entries[role] = clone(entry);
      emit();
    }

    // 整层批量替换(带差异预览由 UI 先算好, 确认后调这里)
    function replaceLayerEntries(layerId, entries) {
      const layer = state.layers.find(l => l.id === layerId);
      if (!layer) return;
      pushHistory();
      layer.entries = clone(entries);
      emit();
    }

    function importLayers(layers) {
      pushHistory();
      state.layers = state.layers.concat(dataLayers(layers));
      emit();
    }

    function resetAll() {
      pushHistory();
      state.layers = [];
      state.sampleLayerId = null;
      emit();
    }

    // ---------- 对照组(基线) ----------
    function lockBaseline(label) {
      state.baseline = {
        baseTheme: state.baseTheme,
        layers: clone(state.layers),
        lockedAt: new Date().toISOString(),
        label: label || ('对照版本 ' + new Date().toLocaleTimeString())
      };
      emit();
    }
    // 回到对照组: 工作区恢复成基线内容, 但基线本身保留
    function resetToBaseline() {
      if (!state.baseline) return;
      pushHistory();
      state.baseTheme = state.baseline.baseTheme;
      state.layers = clone(state.baseline.layers);
      state.sampleLayerId = null;
      emit();
    }
    function clearBaseline() {
      state.baseline = null;
      emit();
    }

    // ---------- 草稿(可带提醒保存) ----------
    function saveDraft(name) {
      const report = E.validate(state.baseTheme, state.layers);
      const draft = {
        id: uid('draft'),
        name: name || ('草稿 ' + new Date().toLocaleString()),
        savedAt: new Date().toISOString(),
        baseTheme: state.baseTheme,
        layers: clone(state.layers),
        issueCount: report.errors.length + report.warnings.length,
        errors: report.errors.map(e => ({ kind: e.kind, role: e.role, detail: e.detail })),
        warnings: report.warnings.map(w => ({ role: w.role, component: w.component, detail: w.detail }))
      };
      state.drafts.unshift(draft);
      persist();
      emit();
      return draft;
    }
    function loadDraft(id) {
      const draft = state.drafts.find(d => d.id === id);
      if (!draft) return;
      pushHistory();
      state.baseTheme = draft.baseTheme;
      state.layers = clone(draft.layers);
      state.sampleLayerId = null;
      emit();
    }
    function deleteDraft(id) {
      state.drafts = state.drafts.filter(d => d.id !== id);
      persist();
      emit();
    }

    return {
      subscribe, getState, emit,
      undo, redo, canUndo, canRedo,
      setBaseTheme,
      addLayer, removeLayer, renameLayer, moveLayer, markSampleLayer, clearSampleLayer,
      setRoleEntry, replaceLayerEntries, importLayers, resetAll,
      lockBaseline, resetToBaseline, clearBaseline,
      saveDraft, loadDraft, deleteDraft
    };
  }

  return { createStore, STORAGE_KEY, clone, uid };
});
