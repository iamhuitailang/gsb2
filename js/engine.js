/*
 * 核心引擎:
 *  - buildEntries / analyze: 计算每个范围最终生效的绑定、来源与全部冲突
 *  - previewChange: 在应用前预演改动(替代了哪些命令、应用后还剩什么冲突)
 *  - KeyDispatcher: 运行时按键分发(两步序列、范围链、组字拦截)
 */
(function (root, factory) {
  const deps = (typeof require === 'function')
    ? { keys: require('./keys.js'), defaults: require('./defaults.js') }
    : { keys: root.KB, defaults: root.DEFAULTS };
  const mod = factory(deps.keys, deps.defaults);
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else Object.assign(root, mod);
})(typeof self !== 'undefined' ? self : this, function (KB, DEFAULTS) {
  'use strict';

  const { SCOPES, SCOPE_MAP, COMMANDS, COMMAND_MAP, freshConfig } = DEFAULTS;
  const SEQUENCE_TIMEOUT = 1500;

  function clone(x) { return JSON.parse(JSON.stringify(x)); }

  function defaultConfig() {
    const cfg = freshConfig();
    for (const cmd of COMMANDS) {
      if (cmd.default) cfg.scopes[cmd.home].bindings[cmd.id] = cmd.default;
    }
    return cfg;
  }

  /* 扁平化全部绑定条目 */
  function buildEntries(config) {
    const entries = [];
    for (const scope of SCOPES) {
      const bindings = (config.scopes[scope.id] && config.scopes[scope.id].bindings) || {};
      for (const [commandId, binding] of Object.entries(bindings)) {
        if (!binding) continue;
        const chords = KB.splitBinding(binding);
        const cmd = COMMAND_MAP[commandId];
        entries.push({
          scope: scope.id,
          commandId,
          commandName: cmd ? cmd.name : commandId,
          home: cmd ? cmd.home : null,
          binding,
          chords,
          known: !!cmd,
          source: !cmd ? 'unknown'
            : scope.id !== cmd.home ? 'moved'
            : binding === cmd.default ? 'default'
            : 'custom',
        });
      }
    }
    return entries;
  }

  function entriesOf(config, scopeId) {
    return buildEntries(config).filter(e => e.scope === scopeId);
  }

  /* 全量分析: 冲突、遮蔽、输入拦截、缺失 */
  function analyze(config) {
    const entries = buildEntries(config);
    const conflicts = [];
    const byScope = {};
    for (const s of SCOPES) byScope[s.id] = [];
    for (const e of entries) {
      if (byScope[e.scope]) byScope[e.scope].push(e);
    }

    // 结构问题: 未知命令 / 非法绑定
    for (const e of entries) {
      if (!e.known) {
        conflicts.push({
          type: 'unknown', level: 'error', scope: e.scope,
          title: '未知命令「' + e.commandId + '」',
          detail: '内置命令清单里没有这个命令, 该绑定不会生效',
          entries: [e],
        });
        continue;
      }
      const parsed = KB.parseBinding(e.binding, KB.isMac());
      if (parsed.error) {
        conflicts.push({
          type: 'invalid', level: 'error', scope: e.scope,
          title: '绑定无法解析: ' + e.binding,
          detail: parsed.error,
          entries: [e],
        });
      }
    }

    // 同范围冲突
    for (const scope of SCOPES) {
      const list = byScope[scope.id].filter(e => e.known);
      const exactGroups = new Map();
      for (const e of list) {
        const key = e.binding;
        if (!exactGroups.has(key)) exactGroups.set(key, []);
        exactGroups.get(key).push(e);
      }
      for (const [binding, group] of exactGroups) {
        if (group.length > 1) {
          conflicts.push({
            type: 'duplicate', level: 'error', scope: scope.id,
            title: '同一范围重复绑定 ' + KB.displayBinding(binding),
            detail: group.map(g => g.commandName).join('、') + ' 抢用同一个按键, 运行时都不会触发',
            entries: group,
          });
        }
      }
      // 前缀歧义: 单和弦 A 与 以 A 为第一步的序列同时存在
      const singles = new Map(); // chordId -> entry
      for (const e of list) {
        if (e.chords.length === 1) singles.set(e.chords[0], e);
      }
      const seenPrefix = new Set();
      for (const e of list) {
        if (e.chords.length === 2) {
          const first = e.chords[0];
          const single = singles.get(first);
          if (single && single.commandId !== e.commandId) {
            const key = first + '|' + e.commandId + '|' + single.commandId;
            if (!seenPrefix.has(key)) {
              seenPrefix.add(key);
              conflicts.push({
                type: 'prefix', level: 'error', scope: scope.id,
                title: '序列前缀歧义: ' + KB.displayChord(first),
                detail: '「' + single.commandName + '」占用单键 ' + KB.displayChord(first) +
                  ', 序列「' + e.commandName + '」(' + KB.displayBinding(e.binding) +
                  ') 的第一步永远等不到第二下',
                entries: [single, e],
              });
            }
          }
        }
      }
    }

    // 跨范围遮蔽(只检查声明重叠的范围对, 每对只报一次)
    const orderedScopes = SCOPES.map(s => s.id);
    for (const scope of SCOPES) {
      for (const otherId of scope.overlaps) {
        if (orderedScopes.indexOf(scope.id) >= orderedScopes.indexOf(otherId)) continue;
        const a = byScope[scope.id].filter(e => e.known);
        const b = byScope[otherId].filter(e => e.known);
        const chordMap = new Map(); // chordId -> 出现的条目(任意步骤)
        for (const e of a.concat(b)) {
          for (const c of e.chords) {
            if (!chordMap.has(c)) chordMap.set(c, []);
            chordMap.get(c).push(e);
          }
        }
        for (const [chordId, hits] of chordMap) {
          const scopesHit = new Set(hits.map(h => h.scope));
          if (scopesHit.size < 2) continue;
          // 全局裸打字键的遮蔽归入 typing 类(在下面统一报), 其余跨范围同键报 shadow
          if (hits.some(h => h.scope === 'global') && KB.isBareTypingChord(chordId)) continue;
          conflicts.push({
            type: 'shadow', level: 'warning', scope: null,
            title: '跨范围重叠: ' + KB.displayChord(chordId),
            detail: hits.map(h => '[' + SCOPE_MAP[h.scope].name + '] ' + h.commandName +
              '(' + KB.displayBinding(h.binding) + ')').join(' 与 ') +
              ' — 聚焦在局部范围时局部绑定优先, 全局绑定被遮蔽',
            entries: hits,
          });
        }
      }
    }

    // 输入拦截: 全局范围的裸打字键
    for (const e of byScope.global) {
      if (!e.known) continue;
      const first = e.chords[0];
      if (KB.isBareTypingChord(first)) {
        conflicts.push({
          type: 'typing', level: 'warning', scope: 'global',
          title: '全局裸键会与文本输入冲突: ' + KB.displayChord(first),
          detail: '「' + e.commandName + '」使用无修饰键的 ' + KB.displayChord(first) +
            ', 在编辑区或重命名输入框打字期间该命令不会触发(输入优先)',
          entries: [e],
        });
      }
    }

    // 缺失: 内置命令完全没有绑定
    const usedCommands = new Set(entries.map(e => e.commandId));
    const missing = COMMANDS.filter(c => !usedCommands.has(c.id))
      .map(c => ({ commandId: c.id, commandName: c.name, home: c.home }));

    // 每个范围的视图模型(按命令目录排序)
    const scopeViews = SCOPES.map(scope => {
      const list = byScope[scope.id];
      const byCommand = new Map(list.map(e => [e.commandId, e]));
      const rows = COMMANDS.map(cmd => {
        const e = byCommand.get(cmd.id);
        return {
          commandId: cmd.id, commandName: cmd.name, desc: cmd.desc,
          home: cmd.home, inScope: cmd.home === scope.id,
          binding: e ? e.binding : null,
          source: e ? e.source : null,
          defaultBinding: cmd.default,
        };
      });
      return { scope: scope.id, name: scope.name, desc: scope.desc, rows, entries: list };
    });

    return {
      entries, conflicts, missing, scopeViews,
      errorCount: conflicts.filter(c => c.level === 'error').length,
      warningCount: conflicts.filter(c => c.level === 'warning').length,
    };
  }

  /* 查找命令当前所在范围与条目 */
  function locate(config, commandId) {
    const out = [];
    for (const scope of SCOPES) {
      const binding = config.scopes[scope.id].bindings[commandId];
      if (binding) out.push({ scope: scope.id, binding });
    }
    return out;
  }

  /*
   * 预演一次改动, 不修改原配置。
   * action:
   *   {type:'set',       scope, commandId, binding}  binding=null 表示清除
   *   {type:'move',      commandId, fromScope, toScope, binding?}
   *   {type:'reset',     scope, commandId}
   *   {type:'resetAll'}
   */
  function previewChange(config, action) {
    const next = clone(config);
    const replaced = [];
    const notes = [];

    const evict = (scopeId, binding, keepCommand) => {
      const bucket = next.scopes[scopeId].bindings;
      for (const [cid, b] of Object.entries(bucket)) {
        if (cid !== keepCommand && b === binding) {
          replaced.push({ scope: scopeId, commandId: cid, binding: b });
          delete bucket[cid];
        }
      }
    };

    if (action.type === 'set') {
      const bucket = next.scopes[action.scope].bindings;
      if (action.binding) {
        const parsed = KB.parseBinding(action.binding, KB.isMac());
        if (parsed.error) return { error: parsed.error };
        action.binding = parsed.binding;
        evict(action.scope, action.binding, action.commandId);
        bucket[action.commandId] = action.binding;
      } else if (bucket[action.commandId]) {
        notes.push('已清除「' + (COMMAND_MAP[action.commandId] || {}).name + '」的绑定');
        delete bucket[action.commandId];
      }
    } else if (action.type === 'move') {
      const from = next.scopes[action.fromScope].bindings;
      const to = next.scopes[action.toScope].bindings;
      const current = from[action.commandId];
      if (!current) return { error: '该命令不在此范围中' };
      const binding = action.binding || current;
      const parsed = KB.parseBinding(binding, KB.isMac());
      if (parsed.error) return { error: parsed.error };
      delete from[action.commandId];
      evict(action.toScope, parsed.binding, action.commandId);
      to[action.commandId] = parsed.binding;
      notes.push('「' + (COMMAND_MAP[action.commandId] || {}).name + '」已从「' +
        SCOPE_MAP[action.fromScope].name + '」位移到「' + SCOPE_MAP[action.toScope].name + '」');
    } else if (action.type === 'reset') {
      const cmd = COMMAND_MAP[action.commandId];
      if (!cmd) return { error: '未知命令' };
      // 先清除该命令在所有范围的现有绑定(含位移到其他范围的情况)
      for (const s of SCOPES) {
        if (next.scopes[s.id].bindings[action.commandId]) {
          notes.push('已移除「' + SCOPE_MAP[s.id].name + '」中的现有绑定');
          delete next.scopes[s.id].bindings[action.commandId];
        }
      }
      if (cmd.default) {
        const homeBucket = next.scopes[cmd.home].bindings;
        evict(cmd.home, cmd.default, action.commandId);
        homeBucket[action.commandId] = cmd.default;
        notes.push('已在「' + SCOPE_MAP[cmd.home].name + '」恢复默认 ' +
          KB.displayBinding(cmd.default));
      } else {
        notes.push('「' + cmd.name + '」默认不分配按键');
      }
    } else if (action.type === 'resetAll') {
      return {
        next: defaultConfig(),
        replaced: [],
        notes: ['全部绑定已恢复为内置默认值'],
        after: analyze(defaultConfig()),
      };
    } else {
      return { error: '未知操作类型' };
    }

    return { next, replaced, notes, after: analyze(next) };
  }

  /* 运行时分发器 */
  class KeyDispatcher {
    constructor(opts) {
      this.getActiveScope = opts.getActiveScope; // () => 'global'|'editor'|'list'
      this.getConfig = opts.getConfig;
      this.onCommand = opts.onCommand;           // (commandId, entry) => void
      this.onToast = opts.onToast || function () {};
      this.isEditable = opts.isEditable || function () { return false; };
      this.pending = null; // {chord, timer}
    }

    static get TIMEOUT() { return SEQUENCE_TIMEOUT; }

    chainFor(activeScope) {
      return activeScope === 'global' ? ['global'] : [activeScope, 'global'];
    }

    lookup(chain, chordId) {
      const entries = buildEntries(this.getConfig()).filter(e => e.known &&
        KB.parseBinding(e.binding, KB.isMac()).error == null);
      const exact = [];
      const prefixes = [];
      for (const scopeId of chain) {
        for (const e of entries) {
          if (e.scope !== scopeId) continue;
          if (e.chords.length === 1 && e.chords[0] === chordId) exact.push(e);
          if (e.chords.length === 2 && e.chords[0] === chordId) prefixes.push(e);
        }
        if (exact.length || prefixes.length) break; // 局部范围优先, 命中即停
      }
      return { exact, prefixes };
    }

    clearPending(reason) {
      if (this.pending) {
        clearTimeout(this.pending.timer);
        const chord = this.pending.chord;
        this.pending = null;
        if (reason) this.onToast('序列已取消: ' + KB.displayChord(chord) + '（' + reason + '）');
      }
    }

    /* 处理真实 KeyboardEvent; 返回 true 表示消费该按键 */
    dispatch(e) {
      // 输入法组字期间一律不触发命令
      if (e.isComposing || e.keyCode === 229) return false;
      const norm = KB.normalizeEvent(e);
      if (norm.unsupported || norm.modOnly) return false;

      const activeScope = this.getActiveScope();
      const chain = this.chainFor(activeScope);

      // 序列第二步
      if (this.pending) {
        const wanted = this.pending.chord + ' ' + norm.chordId;
        const entries = buildEntries(this.getConfig()).filter(en => en.known);
        const match = entries.find(en => chain.includes(en.scope) && en.binding === wanted);
        if (match) {
          this.clearPending();
          this.fire(match);
          return true;
        }
        // 第一下所在范围还有别的序列 → 第二下不匹配
        const stillPrefix = entries.some(en => chain.includes(en.scope) &&
          en.chords.length === 2 && en.chords[0] === this.pending.chord);
        this.clearPending(stillPrefix ? '第二键不匹配任何序列' : '等待超时');
        if (!stillPrefix) return this.dispatchFresh(norm, chain);
        return true;
      }
      return this.dispatchFresh(norm, chain);
    }

    dispatchFresh(norm, chain) {
      const { exact, prefixes } = this.lookup(chain, norm.chordId);

      // 全局裸打字键在可编辑目标里让位于输入
      const globalBare = exact.find(en => en.scope === 'global' &&
        KB.isBareTypingChord(en.chords[0]));
      if (globalBare && this.isEditable()) {
        const local = exact.find(en => en.scope !== 'global');
        if (!local) return false;
      }

      if (exact.length > 1) {
        this.onToast('按键冲突未执行: ' + exact.map(en => en.commandName).join('、') +
          ' 同时绑定 ' + KB.displayChord(norm.chordId));
        return true;
      }
      if (exact.length === 1 && prefixes.length) {
        this.onToast('前缀歧义未执行: 「' + exact[0].commandName + '」与序列「' +
          prefixes.map(p => p.commandName).join('、') + '」共用首键 ' +
          KB.displayChord(norm.chordId));
        return true;
      }
      if (exact.length === 1) {
        this.fire(exact[0]);
        return true;
      }
      if (prefixes.length) {
        this.pending = {
          chord: norm.chordId,
          timer: setTimeout(() => {
            this.pending = null;
            this.onToast('序列等待超时');
          }, SEQUENCE_TIMEOUT),
        };
        this.onToast('已按 ' + KB.displayChord(norm.chordId) + ', 请按第二键…（' +
          prefixes.map(p => p.commandName).join(' / ') + '）');
        return true;
      }
      return false;
    }

    fire(entry) {
      this.onCommand(entry.commandId, entry);
    }

    reset() { this.clearPending(); }
  }

  return {
    defaultConfig, buildEntries, entriesOf, analyze, locate,
    previewChange, KeyDispatcher, clone,
  };
});
