/*
 * 小剧场词板 —— 核心引擎（不依赖 DOM）
 *
 * 职责：
 *  - 剧本 / 角色过滤后的播放队列（原始剧本顺序永不修改）
 *  - 每句停留时间、播放 / 暂停 / 恢复、手动跳转与上一句 / 下一句
 *  - 临时跳过集合（支持连续区间），当前句落在跳过范围内时按原顺序找下一句
 *  - 绝对时间戳调度：窗口 / 字号变化、切后台都不丢计时
 *  - 可切换时钟：真实时间（网页）与固定节拍虚拟时钟（演示 / 测试）
 *
 * 事件通过 on(fn) 订阅，事件对象带 at（时钟毫秒）与 status() 快照。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TheaterEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BEAT_MS = 1000; // 固定节拍演示：1 拍 = 1 秒虚拟时间

  function realNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  /**
   * 可切换时钟。real 模式走单调真实时间；beat 模式走可步进的虚拟时间，
   * 演示台与 Node 测试用它把「固定节拍」变成确定性过程。
   */
  class SwitchableClock {
    constructor() {
      this.mode = 'real'; // 'real' | 'beat'
      this._virtual = 0;
    }
    now() {
      return this.mode === 'beat' ? this._virtual : realNow();
    }
    enterBeatMode() {
      this.mode = 'beat';
      this._virtual = 0;
      return this._virtual;
    }
    exitBeatMode() {
      this.mode = 'real';
      return realNow();
    }
    resetVirtual(t) {
      this._virtual = t || 0;
      return this._virtual;
    }
    advance(ms) {
      this._virtual += ms;
      return this._virtual;
    }
    get virtualTime() {
      return this._virtual;
    }
  }

  const SOURCE_LABELS = {
    'timer': '自动计时',
    'user': '手动操作',
    'prev': '上一句',
    'next': '下一句',
    'click': '点击句子',
    'jump': '跳转下拉',
    'demo': '演示脚本',
    'demo-back': '演示·手动回退',
    'demo-setup': '演示·开场',
    'demo-resume': '演示·恢复',
    'background-hidden': '切后台策略',
    'background-return': '回前台策略'
  };

  class PrompterEngine {
    /**
     * @param {object} opts
     * @param {Array}  opts.scripts      剧本数组
     * @param {object} [opts.clock]      时钟（默认 SwitchableClock）
     * @param {number} [opts.dwellMs]    每句停留毫秒
     * @param {string} [opts.backgroundPolicy] 'pause' | 'continue'
     */
    constructor(opts) {
      opts = opts || {};
      this.scripts = opts.scripts || [];
      this.clock = opts.clock || new SwitchableClock();
      this.dwellMs = opts.dwellMs || 3000;
      this.backgroundPolicy = opts.backgroundPolicy || 'pause';

      this.scriptIndex = 0;
      this.roleFilter = 'all'; // 'all' 或角色 id
      /** 跳过标记：key = `${scriptId}::${lineId}`，按轮次保留，不改动剧本 */
      this.skip = new Set();

      this.currentKey = null;
      this.playing = false;
      this.deadline = null;   // 播放中：下一次自动推进的绝对时钟时刻
      this.remaining = null;  // 暂停时：当前句剩余停留毫秒（恢复时沿用）
      this.finished = false;
      this._backgroundPaused = false;

      this._listeners = new Set();

      this._selectScript(0, { silent: true });
    }

    /* ---------------- 事件 ---------------- */

    on(fn) {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    }

    emit(type, extra) {
      const event = Object.assign(
        { type, at: this.clock.now(), status: this.status() },
        extra || {}
      );
      this._listeners.forEach((fn) => {
        try { fn(event); } catch (err) { /* 监听器异常不影响引擎 */ }
      });
      return event;
    }

    /* ---------------- 剧本与队列 ---------------- */

    get script() {
      return this.scripts[this.scriptIndex] || null;
    }

    keyOf(line) {
      return `${this.script.id}::${line.id}`;
    }

    keyFor(scriptIndex, lineId) {
      const s = this.scripts[scriptIndex];
      return `${s.id}::${lineId}`;
    }

    lineByKey(key) {
      if (!this.script) return null;
      return this.script.lines.find((l) => this.keyOf(l) === key) || null;
    }

    /** 当前角色过滤后的播放队列（元素是原剧本 line 对象，顺序不变） */
    visibleLines() {
      const s = this.script;
      if (!s) return [];
      if (this.roleFilter === 'all') return s.lines.slice();
      return s.lines.filter((l) => l.role === this.roleFilter);
    }

    rolesOf(script) {
      const out = [];
      (script || this.script).lines.forEach((l) => {
        if (!out.some((r) => r.id === l.role)) {
          out.push({ id: l.role, name: l.name });
        }
      });
      return out;
    }

    currentLine() {
      return this.currentKey ? this.lineByKey(this.currentKey) : null;
    }

    currentQueueIndex() {
      return this.visibleLines().findIndex((l) => this.keyOf(l) === this.currentKey);
    }

    currentOriginalIndex() {
      const cur = this.currentLine();
      return cur ? this.script.lines.indexOf(cur) : -1;
    }

    isSkippedKey(key) {
      return this.skip.has(key);
    }

    isCurrentSkipped() {
      return !!this.currentKey && this.skip.has(this.currentKey);
    }

    /** 在过滤队列中，从 fromQueueIndex 之后按顺序找第一个未跳过的句子 */
    nextPlayableIndex(fromQueueIndex, dir) {
      const q = this.visibleLines();
      const step = dir >= 0 ? 1 : -1;
      for (let i = fromQueueIndex + step; i >= 0 && i < q.length; i += step) {
        if (!this.skip.has(this.keyOf(q[i]))) return i;
      }
      return -1;
    }

    /* ---------------- 状态快照（UI / 日志 / 测试共用） ---------------- */

    status() {
      const q = this.visibleLines();
      const qi = this.currentQueueIndex();
      const cur = this.currentLine();
      const now = this.clock.now();
      let nextTrigger = null;   // 下次自动移动的绝对时钟时刻
      let countdownMs = null;   // 距下次触发
      let resumePreview = null; // 暂停时若立即恢复，预计触发时刻

      if (this.playing && this.deadline != null) {
        nextTrigger = this.deadline;
        countdownMs = Math.max(0, this.deadline - now);
      } else if (!this.playing) {
        const rem = this.remaining == null ? this.dwellMs : this.remaining;
        resumePreview = now + rem;
      }

      return {
        clockMode: this.clock.mode,
        now,
        beat: now / BEAT_MS,
        scriptIndex: this.scriptIndex,
        scriptId: this.script ? this.script.id : null,
        scriptTitle: this.script ? this.script.title : null,
        roleFilter: this.roleFilter,
        queueLength: q.length,
        queueIndex: qi,
        originalIndex: this.currentOriginalIndex(),
        current: cur ? {
          key: this.currentKey,
          lineId: cur.id,
          role: cur.role,
          roleName: cur.name,
          text: cur.text
        } : null,
        playing: this.playing,
        finished: this.finished,
        dwellMs: this.dwellMs,
        deadline: this.deadline,
        remaining: this.remaining,
        nextTrigger,
        countdownMs,
        resumePreview,
        backgroundPolicy: this.backgroundPolicy,
        backgroundPaused: this._backgroundPaused,
        skippedKeys: Array.from(this.skip),
        skippedInScript: this.script ? this.script.lines
          .filter((l) => this.skip.has(this.keyOf(l)))
          .map((l) => l.id) : []
      };
    }

    /* ---------------- 配置 ---------------- */

    setDwell(ms) {
      this.dwellMs = Math.max(200, Number(ms) || 3000);
      // 播放中调整停留时间：从现在起按新时长重新计时，避免滑块拖动后语义模糊
      if (this.playing) this._arm();
      else this.remaining = this.dwellMs;
      this.emit('dwell-change', { dwellMs: this.dwellMs });
      return this.dwellMs;
    }

    setBackgroundPolicy(policy) {
      this.backgroundPolicy = policy === 'continue' ? 'continue' : 'pause';
      this.emit('policy-change', { backgroundPolicy: this.backgroundPolicy });
    }

    setRoleFilter(role) {
      this.roleFilter = role || 'all';
      const q = this.visibleLines();
      // 当前句不在新过滤队列中：落到队列第一句（过滤是视图模式切换）
      if (this.currentQueueIndex() === -1 && q.length) {
        this.currentKey = this.keyOf(q[0]);
        this._afterPositionChange('filter');
      } else {
        this.emit('filter', { roleFilter: this.roleFilter });
      }
    }

    _selectScript(index, opts) {
      if (index < 0 || index >= this.scripts.length) return false;
      this.scriptIndex = index;
      this.roleFilter = 'all';
      this.playing = false;
      this.deadline = null;
      this.remaining = null;
      this.finished = false;
      this._backgroundPaused = false;
      const first = this.script.lines[0];
      this.currentKey = first ? this.keyOf(first) : null;
      if (!opts || !opts.silent) {
        this.emit('script', { scriptIndex: index });
      }
      return true;
    }

    setScript(index) {
      if (this._selectScript(index)) {
        this.emit('script', { scriptIndex: index });
      }
    }

    /** 载入外部自定义剧本（追加到列表并切换） */
    addScript(script) {
      this.scripts.push(script);
      this._selectScript(this.scripts.length - 1);
      this.emit('script', { scriptIndex: this.scripts.length - 1, custom: true });
      return this.scriptIndex;
    }

    /* ---------------- 计时内核 ---------------- */

    _arm() {
      this.deadline = this.clock.now() + this.dwellMs;
      this.remaining = null;
    }

    /** 位置变化后的统一计时规则：从「实际当前句」重新起算一整段停留 */
    _afterPositionChange(source, extra) {
      this.finished = false;
      if (this.playing) {
        this._arm();
      } else {
        this.remaining = this.dwellMs;
        this.deadline = null;
      }
      return this.emit('manual', Object.assign({ source: source || 'user' }, extra || {}));
    }

    /**
     * 驱动一次计时检查。网页里由 100ms 轮询调用；
     * 固定节拍演示 / 测试里由节拍步进调用。
     */
    tick() {
      if (!this.playing) return null;
      // 当前高亮落在待跳过范围内：按顺序找下一句（不改剧本顺序）
      if (this.isCurrentSkipped()) {
        return this._resolveSkipped('current-in-range');
      }
      if (this.deadline != null && this.clock.now() >= this.deadline) {
        return this.advance('timer');
      }
      return null;
    }

    /** 自动推进到队列里下一个未跳过句子 */
    advance(reason) {
      const qi = this.currentQueueIndex();
      const fromLine = this.currentLine();
      const ni = this.nextPlayableIndex(qi, +1);
      if (ni === -1) {
        this.playing = false;
        this.deadline = null;
        this.remaining = null;
        this.finished = true;
        return this.emit('end', {
          reason: reason || 'timer',
          fromKey: this.currentKey
        });
      }
      const q = this.visibleLines();
      const toLine = q[ni];
      const skippedOver = [];
      for (let i = qi + 1; i < ni; i++) {
        skippedOver.push(q[i].id);
      }
      this.currentKey = this.keyOf(toLine);
      this._arm();
      return this.emit('advance', {
        reason: reason || 'timer',
        fromKey: fromLine ? this.keyOf(fromLine) : null,
        toKey: this.currentKey,
        fromQueueIndex: qi,
        toQueueIndex: ni,
        skippedOver
      });
    }

    /** 当前句在跳过范围内时的顺序定位（可能连续越过整段区间） */
    _resolveSkipped(reason) {
      const qi = this.currentQueueIndex();
      const ni = this.nextPlayableIndex(qi, +1);
      if (ni === -1) {
        this.playing = false;
        this.deadline = null;
        this.remaining = null;
        this.finished = true;
        return this.emit('end', { reason: 'skip-exhausted' });
      }
      const q = this.visibleLines();
      const rangeIds = [];
      for (let i = qi; i < ni; i++) rangeIds.push(q[i].id);
      this.currentKey = this.keyOf(q[ni]);
      this._arm();
      return this.emit('skip-resolve', {
        reason: reason || 'current-in-range',
        fromQueueIndex: qi,
        toQueueIndex: ni,
        skippedRange: rangeIds
      });
    }

    /* ---------------- 播放控制 ---------------- */

    play(reason) {
      if (this.playing) return this.status();
      if (this.finished || this.currentQueueIndex() === -1) {
        // 已到结尾再按播放：回到当前过滤队列第一句重新开始
        const q = this.visibleLines();
        if (q.length) this.currentKey = this.keyOf(q[0]);
        this.finished = false;
      }
      this.playing = true;
      // 恢复瞬间若当前句已被标记跳过，立即按顺序定位下一句
      if (this.isCurrentSkipped()) {
        const ev = this._resolveSkipped(reason || 'resume-skip');
        if (ev && ev.type === 'end') return this.status();
        return this.status();
      }
      if (this.remaining != null) {
        this.deadline = this.clock.now() + this.remaining;
        this.remaining = null;
      } else {
        this._arm();
      }
      this.emit('play', { reason: reason || 'user' });
      return this.status();
    }

    pause(reason) {
      if (!this.playing) return this.status();
      this.remaining = this.deadline == null
        ? this.dwellMs
        : Math.max(0, this.deadline - this.clock.now());
      this.playing = false;
      this.deadline = null;
      this.emit('pause', { reason: reason || 'user', remaining: this.remaining });
      return this.status();
    }

    toggle() {
      return this.playing ? this.pause() : this.play();
    }

    /** 手动跳到指定 key（点击句子 / 下拉跳转）——计时从实际位置重算 */
    goToKey(key, source) {
      const line = this.lineByKey(key);
      if (!line) return null;
      this.currentKey = key;
      return this._afterPositionChange(source || 'click');
    }

    goToQueueIndex(qi, source) {
      const q = this.visibleLines();
      if (qi < 0 || qi >= q.length) return null;
      this.currentKey = this.keyOf(q[qi]);
      return this._afterPositionChange(source || 'jump');
    }

    prev(source) {
      const qi = this.currentQueueIndex();
      if (qi > 0) return this.goToQueueIndex(qi - 1, source || 'prev');
      return null;
    }

    next(source) {
      const qi = this.currentQueueIndex();
      if (qi >= 0 && qi < this.visibleLines().length - 1) {
        return this.goToQueueIndex(qi + 1, source || 'next');
      }
      return null;
    }

    /** 回到第一句并处于暂停（演示重置 / 新一轮用） */
    resetToFirst() {
      const q = this.visibleLines();
      this.playing = false;
      this.deadline = null;
      this.remaining = null;
      this.finished = false;
      if (q.length) this.currentKey = this.keyOf(q[0]);
      return this.status();
    }

    /* ---------------- 跳过标记（本轮排练） ---------------- */

    toggleSkip(key) {
      const line = this.lineByKey(key);
      if (!line) return null;
      const added = !this.skip.has(key);
      if (added) this.skip.add(key); else this.skip.delete(key);
      this.emit('skip-change', {
        action: added ? 'add' : 'remove',
        keys: [key],
        lineIds: [line.id],
        range: false
      });
      // 标记后当前高亮正好落在跳过范围内：立即顺序找下一句
      if (added && this.playing && this.isCurrentSkipped()) {
        this.tick();
      }
      return { added, key };
    }

    /**
     * 标记一段连续区间（按原剧本顺序，含起止），不修改任何行。
     * 若当前句落在区间内且正在播放，立即顺序定位。
     */
    markRange(startKey, endKey) {
      const lines = this.script.lines;
      const i = lines.findIndex((l) => this.keyOf(l) === startKey);
      const j = lines.findIndex((l) => this.keyOf(l) === endKey);
      if (i === -1 || j === -1) return null;
      const [a, b] = i <= j ? [i, j] : [j, i];
      const slice = lines.slice(a, b + 1);
      const keys = slice.map((l) => this.keyOf(l));
      keys.forEach((k) => this.skip.add(k));
      this.emit('skip-change', {
        action: 'add-range',
        keys,
        lineIds: slice.map((l) => l.id),
        range: true,
        startLineId: lines[a].id,
        endLineId: lines[b].id
      });
      if (this.playing && this.isCurrentSkipped()) this.tick();
      return { start: lines[a], end: lines[b], keys };
    }

    clearSkips(scope) {
      let removed = [];
      if (scope === 'all') {
        removed = Array.from(this.skip);
        this.skip.clear();
      } else {
        const prefix = `${this.script.id}::`;
        removed = Array.from(this.skip).filter((k) => k.indexOf(prefix) === 0);
        removed.forEach((k) => this.skip.delete(k));
      }
      this.emit('skip-change', { action: 'clear', keys: removed, range: false });
      return removed;
    }

    /* ---------------- 页面可见性 / 后台策略 ---------------- */

    /**
     * 页面切后台 / 回前台（真实 visibilitychange 与演示模拟共用）。
     * policy='pause'：隐藏时暂停并保留剩余时间，返回时自动恢复；
     * policy='continue'：保持连续计时，返回时 tick 按绝对时刻补一次推进。
     */
    handleVisibility(hidden, source) {
      if (hidden) {
        if (this.backgroundPolicy === 'pause' && this.playing) {
          this._backgroundPaused = true;
          // 无论真实 visibilitychange 还是演示模拟，记录统一的后台原因
          this.pause('background-hidden');
        } else {
          this.emit('visibility', { hidden: true, policy: this.backgroundPolicy, source: source || 'visibilitychange' });
        }
        return this.status();
      }
      const wasBgPaused = this._backgroundPaused;
      this._backgroundPaused = false;
      this.emit('visibility', { hidden: false, policy: this.backgroundPolicy, autoResume: wasBgPaused, source: source || 'visibilitychange' });
      if (wasBgPaused && this.backgroundPolicy === 'pause') {
        this.play('background-return');
      }
      // 回到前台立刻检查一次超时（后台定时器可能被节流）
      this.tick();
      return this.status();
    }
  }

  return { PrompterEngine, SwitchableClock, BEAT_MS, SOURCE_LABELS, realNow };
});
