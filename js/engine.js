/*
 * 四键短码输入引擎（纯逻辑，无 DOM 依赖）。
 *
 * 状态分两层：
 *   committed: 已确认的字符/原码标记，每项保留当时所用码表、按键与选中候选，
 *              切换码表后不会被重翻，退格可整段撤回。
 *   staged:    当前未确认的一段按键，绑定开始输入时的码表；
 *              { tableId, code, selected }
 *
 * 两种确认规则：
 *   manual 人工确认：到码表边界也不自动落字，由“确认”或点候选确认。
 *   auto   到下一键也无法继续才确认：新键既不是当前码的延伸、也没有任何
 *          更长的码以“当前码+新键”开头时，先把旧段（默认候选）确认掉，
 *          新键留给下一段继续用。
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.KbEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function buildTrie(entries) {
    const trie = {};       // 所有出现过的前缀 -> true
    const exact = {};      // 完整码 -> 候选字数组
    for (const e of entries) {
      exact[e.code] = e.chars.slice();
      for (let i = 1; i <= e.code.length; i++) trie[e.code.slice(0, i)] = true;
    }
    return { trie, exact };
  }

  class Engine {
    constructor(tables, opts = {}) {
      this.tables = tables.map(t => ({ id: t.id, name: t.name, entries: t.entries }));
      this.tries = {};
      for (const t of this.tables) this.tries[t.id] = buildTrie(t.entries);
      this.mode = opts.mode || 'manual';       // 'manual' | 'auto'
      this.activeTableId = opts.tableId || this.tables[0].id;
      this.pendingTableId = null;
      this.committed = [];
      this.staged = null;
    }

    get activeTable() {
      return this.tables.find(t => t.id === this.activeTableId);
    }

    // ---- 当前暂存段在其绑定码表下的视图：候选 + 还能往哪接 ----
    getView() {
      if (!this.staged) {
        return { code: '', exact: false, candidates: [], continuations: [] };
      }
      const { trie, exact } = this.tries[this.staged.tableId];
      const code = this.staged.code;
      const candidates = exact[code] ? exact[code].slice() : [];
      const continuations = [];
      for (const d of ['1', '2', '3', '4']) {
        if (trie[code + d]) continuations.push(d);
      }
      return {
        code,
        exact: !!exact[code],
        candidates,
        continuations,
        tableId: this.staged.tableId,
        tableName: this.tables.find(t => t.id === this.staged.tableId).name,
        selected: this.staged.selected
      };
    }

    // ---- 按下数字键 ----
    press(digit) {
      if (!this.staged) {
        this.staged = { tableId: this.activeTableId, code: String(digit), selected: null };
        this._refreshSelection();
        return { type: 'press', digit, started: true };
      }
      const { trie } = this.tries[this.staged.tableId];
      const next = this.staged.code + digit;
      if (trie[next]) {
        this.staged.code = next;
        this._refreshSelection();
        return { type: 'press', digit, extended: true };
      }

      // 新键接不上：auto 模式先确认旧段（若旧段成码），新键留给下一段
      if (this.mode === 'auto') {
        const { exact } = this.tries[this.staged.tableId];
        const oldCode = this.staged.code;
        if (exact[oldCode]) {
          this._commitStaged('auto', { keepPending: true });
          this.staged = { tableId: this.activeTableId, code: String(digit), selected: null };
          this._refreshSelection();
          return { type: 'press', digit, autoCommitted: true };
        }
      }
      // 人工模式，或 auto 下旧段本身也不成码：键仍然入段，标记为接不上
      this.staged.code = next;
      this.staged.selected = null;
      return { type: 'press', digit, dead: true };
    }

    _refreshSelection() {
      if (!this.staged) return;
      const { exact } = this.tries[this.staged.tableId];
      this.staged.selected = exact[this.staged.code] ? 0 : null;
    }

    // ---- 点候选：选中并立即确认 ----
    pickCandidate(index) {
      if (!this.staged) return null;
      const { exact } = this.tries[this.staged.tableId];
      const chars = exact[this.staged.code];
      if (!chars || index < 0 || index >= chars.length) return null;
      this.staged.selected = index;
      const token = this._commitStaged('pick', { keepPending: false });
      return { type: 'pick', index, token };
    }

    // ---- 人工确认：确认当前暂存段的选中候选 ----
    confirm() {
      if (!this.staged) return null;
      const { exact } = this.tries[this.staged.tableId];
      const chars = exact[this.staged.code];
      if (!chars) return null;
      if (this.staged.selected == null) this.staged.selected = 0;
      const token = this._commitStaged('manual', { keepPending: false });
      return { type: 'confirm', token };
    }

    _commitStaged(how, opts = {}) {
      const { exact } = this.tries[this.staged.tableId];
      const chars = exact[this.staged.code] || null;
      const token = {
        kind: chars ? 'char' : 'raw',
        char: chars ? chars[this.staged.selected || 0] : null,
        code: this.staged.code,
        tableId: this.staged.tableId,
        tableName: this.tables.find(t => t.id === this.staged.tableId).name,
        candidateIndex: chars ? (this.staged.selected || 0) : null,
        candidates: chars ? chars.slice() : null,
        how
      };
      this.committed.push(token);
      this.staged = null;
      // 自动确认后同一按键还要开新段，新段留在旧表，换表继续挂起
      if (!opts.keepPending) this._applyPendingTable();
      return token;
    }

    _applyPendingTable() {
      if (this.pendingTableId && !this.staged) {
        this.activeTableId = this.pendingTableId;
        this.pendingTableId = null;
      }
    }

    // ---- 退格：确认前退一个键；确认后撤回完整字符（含当时候选） ----
    backspace() {
      if (this.staged) {
        if (this.staged.code.length > 1) {
          this.staged.code = this.staged.code.slice(0, -1);
          this._refreshSelection();
          return { type: 'backspace', removedKey: true };
        }
        this.staged = null;
        this._applyPendingTable();
        return { type: 'backspace', droppedSegment: true };
      }
      if (this.committed.length) {
        const token = this.committed.pop();
        this.staged = {
          tableId: token.tableId,
          code: token.code,
          selected: token.candidateIndex
        };
        // 撤回后又出现暂存段，挂起的换表继续等待
        return { type: 'backspace', withdrew: token };
      }
      return null;
    }

    // ---- 取消：清空尚未确认的暂存段（已确认文字不动） ----
    cancel() {
      if (!this.staged) return { type: 'cancel', cleared: 0 };
      const n = this.staged.code.length;
      this.staged = null;
      this._applyPendingTable();
      return { type: 'cancel', cleared: n };
    }

    switchTable(tableId) {
      if (!this.tables.some(t => t.id === tableId)) return null;
      const prev = this.activeTableId;
      if (prev === tableId) return { type: 'switchTable', from: prev, to: tableId };
      // 有未确认暂存段时，新码表要等这段按原表结算后才生效，
      // 保证“旧段按原表、新段才用新表”，也让录制回放能逐事件复现
      if (this.staged) {
        this.pendingTableId = tableId;
        return { type: 'switchTable', from: prev, to: tableId, deferred: true };
      }
      this.activeTableId = tableId;
      return { type: 'switchTable', from: prev, to: tableId };
    }

    setMode(mode) {
      if (mode !== 'manual' && mode !== 'auto') return null;
      const prev = this.mode;
      this.mode = mode;
      return { type: 'setMode', from: prev, to: mode };
    }

    reset() {
      this.committed = [];
      this.staged = null;
      this.pendingTableId = null;
      this.activeTableId = this.tables[0].id;
    }

    // ---- 回放用：可深比的快照（输出文字、候选选择、剩余暂存键） ----
    snapshot() {
      return {
        mode: this.mode,
        activeTableId: this.activeTableId,
        committed: this.committed.map(t => ({
          kind: t.kind,
          char: t.char,
          code: t.code,
          tableId: t.tableId,
          candidateIndex: t.candidateIndex
        })),
        staged: this.staged
          ? {
              tableId: this.staged.tableId,
              code: this.staged.code,
              selected: this.staged.selected
            }
          : null
      };
    }

    applyEvent(ev) {
      switch (ev.type) {
        case 'press': return this.press(ev.digit);
        case 'pick': return this.pickCandidate(ev.index);
        case 'confirm': return this.confirm();
        case 'backspace': return this.backspace();
        case 'cancel': return this.cancel();
        case 'switchTable': return this.switchTable(ev.to);
        case 'setMode': return this.setMode(ev.to);
        case 'reset': return this.reset();
        default: throw new Error('未知事件: ' + ev.type);
      }
    }

    static diffSnapshots(a, b, prefix = '') {
      const diffs = [];
      const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
      for (const k of keys) {
        const path = prefix ? prefix + '.' + k : k;
        const va = a ? a[k] : undefined;
        const vb = b ? b[k] : undefined;
        if (Array.isArray(va) || Array.isArray(vb)) {
          const aa = va || [];
          const bb = vb || [];
          if (aa.length !== bb.length) {
            diffs.push(`${path}: 长度 ${aa.length} ≠ ${bb.length}`);
            continue;
          }
          aa.forEach((item, i) => {
            if (typeof item === 'object' && item !== null) {
              diffs.push(...Engine.diffSnapshots(item, bb[i], `${path}[${i}]`));
            } else if (item !== bb[i]) {
              diffs.push(`${path}[${i}]: ${JSON.stringify(item)} ≠ ${JSON.stringify(bb[i])}`);
            }
          });
        } else if (typeof va === 'object' || typeof vb === 'object') {
          if (va == null || vb == null) {
            if (va !== vb) diffs.push(`${path}: ${JSON.stringify(va)} ≠ ${JSON.stringify(vb)}`);
          } else {
            diffs.push(...Engine.diffSnapshots(va, vb, path));
          }
        } else if (va !== vb) {
          diffs.push(`${path}: ${JSON.stringify(va)} ≠ ${JSON.stringify(vb)}`);
        }
      }
      return diffs;
    }
  }

  return { Engine, buildTrie };
});
