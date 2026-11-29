/*
 * 应用状态仓库：localStorage 持久化、撤销栈、JSON 导入导出。
 * 所有写操作都经过 store.mutate，自动落盘并通知 UI 重渲染。
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'nameplate-tool-state-v1';
  const SCHEMA_VERSION = 1;
  const UNDO_LIMIT = 50;

  function hasStorage() {
    try {
      const k = '__np_test__';
      global.localStorage.setItem(k, '1');
      global.localStorage.removeItem(k);
      return true;
    } catch (e) {
      return false;
    }
  }

  const memoryFallback = new Map();
  const storage = {
    get(key) {
      if (hasStorage()) return global.localStorage.getItem(key);
      return memoryFallback.has(key) ? memoryFallback.get(key) : null;
    },
    set(key, val) {
      if (hasStorage()) global.localStorage.setItem(key, val);
      else memoryFallback.set(key, val);
    },
    remove(key) {
      if (hasStorage()) global.localStorage.removeItem(key);
      else memoryFallback.delete(key);
    }
  };

  function freshState() {
    const base = global.NameplateData.builtinState();
    return {
      schemaVersion: SCHEMA_VERSION,
      badges: base.badges,
      rules: base.rules,
      protected: base.protected,
      // 手工决定：decisionKey -> { type: 'keep' } | { type: 'rule', ruleId }
      decisions: {},
      // 已应用的名牌 id（草稿中其余仍为待处理）
      appliedBadgeIds: [],
      // 每次应用的变更记录（导出后可核对变动范围）
      changeLog: [],
      view: 'single',
      selectedBadgeId: base.badges[0].id,
      selectedBadgeIds: [],
      showProjected: false
    };
  }

  const listeners = [];

  const store = {
    state: null,
    undoStack: [],

    init() {
      const raw = storage.get(STORAGE_KEY);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (validState(parsed)) {
            this.state = parsed;
            this.undoStack = [];
            return;
          }
        } catch (e) {
          // 损坏的存档忽略，回退内置样例
        }
      }
      this.state = freshState();
      this.persist();
    },

    subscribe(fn) {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },

    emit(reason) {
      for (const fn of listeners) fn(this.state, reason);
    },

    persist() {
      storage.set(STORAGE_KEY, JSON.stringify(this.state));
    },

    // 执行一次状态变更；takeUndo=true 时把变更前快照压入撤销栈
    mutate(label, fn, takeUndo) {
      const snapshot = JSON.parse(JSON.stringify(this.state));
      fn(this.state);
      if (takeUndo) {
        this.undoStack.push({ label, snapshot });
        if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
      }
      this.persist();
      this.emit(label);
    },

    canUndo() {
      return this.undoStack.length > 0;
    },

    undoLabel() {
      const top = this.undoStack[this.undoStack.length - 1];
      return top ? top.label : '';
    },

    undo() {
      const entry = this.undoStack.pop();
      if (!entry) return false;
      this.state = entry.snapshot;
      this.persist();
      this.emit('undo:' + entry.label);
      return true;
    },

    resetAll() {
      this.undoStack = [];
      this.state = freshState();
      this.persist();
      this.emit('reset');
    },

    /* ---- 名牌文本编辑（仍保留所有决定与待处理项）---- */
    updateBadgeText(badgeId, field, lang, value) {
      this.mutate('edit-text', (s) => {
        const badge = s.badges.find((b) => b.id === badgeId);
        badge[field][lang] = value;
        // 文本变了，旧的区间决定可能错位：清除该字段相关决定，避免误绑
        const prefix = badgeId + '|' + field + '|' + lang + '|';
        for (const key of Object.keys(s.decisions)) {
          if (key.startsWith(prefix)) delete s.decisions[key];
        }
      }, false);
    },

    /* ---- 规则增删改 ---- */
    addRule(rule) {
      this.mutate('add-rule', (s) => {
        rule.id = rule.id || nextId(s.rules, 'r');
        rule.enabled = rule.enabled !== false;
        s.rules.push(rule);
      }, false);
    },

    updateRule(ruleId, patch) {
      this.mutate('update-rule', (s) => {
        const rule = s.rules.find((r) => r.id === ruleId);
        Object.assign(rule, patch);
      }, false);
    },

    removeRule(ruleId) {
      this.mutate('remove-rule', (s) => {
        s.rules = s.rules.filter((r) => r.id !== ruleId);
      }, false);
    },

    /* ---- 例外增删 ---- */
    addProtected(ex) {
      this.mutate('add-exception', (s) => {
        ex.id = ex.id || nextId(s.protected, 'p');
        s.protected.push(ex);
      }, false);
    },

    removeProtected(exId) {
      this.mutate('remove-exception', (s) => {
        s.protected = s.protected.filter((p) => p.id !== exId);
      }, false);
    },

    /* ---- 手工决定：保留原样 / 执行某条规则 ---- */
    decide(groupKey, decision) {
      this.mutate('decide', (s) => {
        s.decisions[groupKey] = decision;
      }, false);
    },

    clearDecision(groupKey) {
      this.mutate('clear-decision', (s) => {
        delete s.decisions[groupKey];
      }, false);
    },

    /* ---- 选择与视图 ---- */
    setView(view) {
      this.mutate('set-view', (s) => { s.view = view; }, false);
    },

    selectBadge(badgeId) {
      this.mutate('select-badge', (s) => { s.selectedBadgeId = badgeId; }, false);
    },

    toggleBatchBadge(badgeId) {
      this.mutate('toggle-select', (s) => {
        const i = s.selectedBadgeIds.indexOf(badgeId);
        if (i >= 0) s.selectedBadgeIds.splice(i, 1);
        else s.selectedBadgeIds.push(badgeId);
      }, false);
    },

    setShowProjected(v) {
      this.mutate('toggle-projected', (s) => { s.showProjected = v; }, false);
    },

    /* ---- 批量应用：只应用选中的几张，其余继续待处理 ---- */
    applySelected() {
      const ids = this.state.selectedBadgeIds.slice();
      if (!ids.length) return;
      const time = new Date().toISOString();
      this.mutate('应用 ' + ids.length + ' 张名牌', (s) => {
        for (const id of ids) {
          const badge = s.badges.find((b) => b.id === id);
          const { badge: next, changes } = global.NameplateEngine.applyBadge(s, id);
          Object.assign(badge, next);
          s.appliedBadgeIds.push(id);
          // 应用后清除落在这些已处理文本上的区间决定（文本已变）
          for (const key of Object.keys(s.decisions)) {
            if (key.startsWith(id + '|')) delete s.decisions[key];
          }
          s.changeLog.push({ time, badgeId: id, changes });
        }
        s.selectedBadgeIds = [];
      }, true);
    },

    /* ---- 导出 / 导入 ---- */
    exportJSON() {
      const payload = {
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        badges: this.state.badges,
        rules: this.state.rules,
        protected: this.state.protected,
        decisions: this.state.decisions,
        appliedBadgeIds: this.state.appliedBadgeIds,
        changeLog: this.state.changeLog
      };
      return JSON.stringify(payload, null, 2);
    },

    importJSON(text) {
      const parsed = JSON.parse(text);
      if (!validState(parsed)) {
        throw new Error('文件结构不符合本工具的导出格式，已取消导入。');
      }
      const incoming = {
        schemaVersion: SCHEMA_VERSION,
        badges: parsed.badges,
        rules: parsed.rules,
        protected: parsed.protected,
        decisions: parsed.decisions || {},
        appliedBadgeIds: parsed.appliedBadgeIds || [],
        changeLog: parsed.changeLog || [],
        view: this.state.view,
        selectedBadgeId: this.state.selectedBadgeId,
        selectedBadgeIds: [],
        showProjected: this.state.showProjected
      };
      this.mutate('导入草稿', () => {
        this.state = incoming;
      }, true);
    }
  };

  function nextId(list, prefix) {
    let n = list.length + 1;
    let id;
    do {
      id = prefix + n;
      n += 1;
    } while (list.some((item) => item.id === id));
    return id;
  }

  function validState(v) {
    if (!v || typeof v !== 'object') return false;
    if (!Array.isArray(v.badges) || !Array.isArray(v.rules) || !Array.isArray(v.protected)) return false;
    for (const b of v.badges) {
      if (!b.id || !b.title || !b.name || !b.org || !b.free) return false;
      for (const f of ['title', 'name', 'org', 'free']) {
        if (typeof b[f].zh !== 'string' || typeof b[f].en !== 'string') return false;
      }
    }
    for (const r of v.rules) {
      if (typeof r.find !== 'string' || typeof r.replace !== 'string') return false;
    }
    return true;
  }

  global.NameplateStore = { store, freshState, STORAGE_KEY, SCHEMA_VERSION };
})(typeof window !== 'undefined' ? window : globalThis);
