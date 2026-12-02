/*
 * core.js — 试听测试纯逻辑层
 * 不碰 DOM；浏览器挂 window.AB_CORE，Node 下 module.exports（test/smoke.cjs 复用）。
 *
 * 关键不变量：
 *  - 轮次计划（每轮 X 的真实来源 xSide、动机种子）只在 createSheet 时由答卷种子
 *    生成一次并冻结在 sheet.plan 里；刷新、续测、改答案都不会重新抽身份。
 *  - 偶数轮数下，xSide 序列由「等量 A/B 牌堆 + 种子洗牌」得到，严格 50/50。
 *  - 放弃标记 abandonedAt 与锁定标记 lockedAt 相互独立：放弃阻止续填，锁定才揭晓真相。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./data.js'));
  } else {
    root.AB_CORE = factory(root.AB_DATA);
  }
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  /* ---------------- 基础工具 ---------------- */

  function nowIso() {
    return new Date().toISOString();
  }

  function uid(prefix) {
    return (
      (prefix || 'id') +
      '_' +
      Date.now().toString(36) +
      '_' +
      Math.random().toString(36).slice(2, 9)
    );
  }

  function clone(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    const i = Math.floor(n);
    if (i < min || i > max) return fallback;
    return i;
  }

  // mulberry32：确定性 32 位 PRNG，同一 seed 永远同一序列。
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 把若干整数混合成一个 32 位种子（用于从答卷种子派生每轮动机种子）。
  function hash32() {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < arguments.length; i += 1) {
      h ^= arguments[i] | 0;
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function shuffleInPlace(arr, rng) {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  /* ---------------- 轮次计划（顺序与真相的唯一来源） ---------------- */

  /**
   * 由种子构建整组轮次计划。
   * @param {number} seed 答卷种子（32 位整数）
   * @param {number} rounds 轮数，必须为正偶数；否则按最近的合法值收敛
   * @returns {Array<{index:number,motifSeed:number,xSide:'A'|'B'}>}
   */
  function buildPlan(seed, rounds) {
    let n = clampInt(rounds, 2, 64, D.DEMO_ROUNDS);
    if (n % 2 === 1) n -= 1; // 奇数无法等量，收敛到偶数
    const s = seed >>> 0;
    const half = n / 2;

    // 平衡牌堆：half 个 A + half 个 B，用种子洗牌。
    const bag = [];
    for (let i = 0; i < half; i += 1) bag.push('A');
    for (let i = 0; i < half; i += 1) bag.push('B');
    shuffleInPlace(bag, mulberry32(s));

    const plan = [];
    for (let i = 0; i < n; i += 1) {
      plan.push({
        index: i,
        motifSeed: hash32(s, i + 1, 0x9e3779b9),
        xSide: bag[i]
      });
    }
    return plan;
  }

  // 固定演示的标准计划：任何「固定 8 轮演示」答卷都与它逐轮一致。
  function canonicalDemoPlan() {
    return buildPlan(D.FIXED_DEMO_SEED, D.DEMO_ROUNDS);
  }

  function planSignature(plan) {
    return plan.map(function (p) {
      return p.xSide + ':' + p.motifSeed;
    });
  }

  function plansEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return planSignature(a).join('|') === planSignature(b).join('|');
  }

  function countSides(plan) {
    const counts = { A: 0, B: 0 };
    plan.forEach(function (p) {
      counts[p.xSide] += 1;
    });
    return counts;
  }

  /* ---------------- 程序合成声音规格（纯数据，可在 Node/浏览器共用） ---------------- */

  const PENTA_MINOR = [0, 3, 5, 7, 10]; // 小调五声音阶，怎么随机组合都不刺耳

  // 三种固定节奏型（以拍为单位），由轮次种子挑选。
  const MOTIF_PATTERNS = [
    [{ b: 0, d: 0.5 }, { b: 0.5, d: 0.5 }, { b: 1.0, d: 1.0 }],
    [{ b: 0, d: 0.25 }, { b: 0.25, d: 0.25 }, { b: 0.5, d: 0.5 }, { b: 1.0, d: 1.0 }],
    [{ b: 0, d: 0.75 }, { b: 0.75, d: 0.25 }, { b: 1.0, d: 1.0 }]
  ];

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  /**
   * 生成某一版本（'A'|'B'）在某个轮次动机种子下的声音规格。
   * 同一 motifSeed + 同一 side 永远得到同一规格；X 用计划里的 xSide 调用，
   * 所以 X 与对应参考音是同一份合成参数。
   */
  function cueSpec(side, motifSeed) {
    const version = D.VERSIONS[side];
    if (!version) throw new Error('未知声音版本: ' + side);
    const rng = mulberry32(motifSeed >>> 0);
    const tempo = 96 + Math.floor(rng() * 20); // 96..115 BPM
    const beatSec = 60 / tempo;
    const baseMidi = 67 + Math.floor(rng() * 4); // G4..Bb4 起音区
    const pattern = MOTIF_PATTERNS[Math.floor(rng() * MOTIF_PATTERNS.length)];

    let pos = Math.floor(rng() * 4); // 五声音阶两八度内的位置 0..9
    const notes = pattern.map(function (n) {
      const walk = Math.floor(rng() * 5) - 2; // -2..+2 随机游走
      pos = Math.max(0, Math.min(9, pos + walk));
      const midi = baseMidi + PENTA_MINOR[pos % 5] + 12 * Math.floor(pos / 5);
      return {
        midi: midi,
        freq: midiToFreq(midi),
        start: n.b * beatSec,
        dur: n.d * beatSec
      };
    });

    return {
      side: side,
      motifSeed: motifSeed >>> 0,
      tempo: tempo,
      notes: notes,
      timbre: clone(version.timbre)
    };
  }

  function specDurationSec(spec) {
    let end = 0;
    spec.notes.forEach(function (n) {
      end = Math.max(end, n.start + n.dur + (spec.timbre.tail || 0.5));
    });
    return end + 0.05;
  }

  /* ---------------- 状态结构与持久化 ---------------- */

  function createEmptyState() {
    return {
      version: D.SCHEMA_VERSION,
      sheets: {},
      activeSheetId: null,
      createdAt: nowIso()
    };
  }

  // storage 只需实现 getItem/setItem/removeItem；浏览器传 localStorage 包装，
  // Node 测试传内存对象。
  function createStorage(backend, key) {
    const k = key || D.STORAGE_KEY;
    return {
      key: k,
      get: function () {
        try {
          return backend.getItem(k);
        } catch (e) {
          return null;
        }
      },
      set: function (value) {
        try {
          backend.setItem(k, value);
          return true;
        } catch (e) {
          return false;
        }
      },
      remove: function () {
        try {
          backend.removeItem(k);
        } catch (e) {
          /* 忽略 */
        }
      }
    };
  }

  function browserStorage() {
    return createStorage(window.localStorage);
  }

  function memoryStorage() {
    const map = {};
    return createStorage({
      getItem: function (k) {
        return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
      },
      setItem: function (k, v) {
        map[k] = String(v);
      },
      removeItem: function (k) {
        delete map[k];
      }
    });
  }

  function normalizeRound(raw, index) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const counts = r.replayCounts && typeof r.replayCounts === 'object' ? r.replayCounts : {};
    return {
      index: index,
      status: [D.ROUND_STATUS.PENDING, D.ROUND_STATUS.ANSWERED, D.ROUND_STATUS.SKIPPED].indexOf(r.status) >= 0
        ? r.status
        : D.ROUND_STATUS.PENDING,
      choice: r.choice === 'A' || r.choice === 'B' ? r.choice : null,
      history: Array.isArray(r.history)
        ? r.history.filter(function (h) {
            return h && (h.choice === 'A' || h.choice === 'B');
          })
        : [],
      playEvents: Array.isArray(r.playEvents)
        ? r.playEvents.filter(function (e) {
            return e && (e.clip === 'A' || e.clip === 'B' || e.clip === 'X');
          })
        : [],
      replayCounts: {
        A: clampInt(counts.A, 0, 99999, 0),
        B: clampInt(counts.B, 0, 99999, 0),
        X: clampInt(counts.X, 0, 99999, 0)
      },
      firstPlayOrder: Array.isArray(r.firstPlayOrder)
        ? r.firstPlayOrder.filter(function (c) {
            return c === 'A' || c === 'B' || c === 'X';
          })
        : [],
      enteredAt: typeof r.enteredAt === 'string' ? r.enteredAt : null,
      answeredAt: typeof r.answeredAt === 'string' ? r.answeredAt : null,
      skippedAt: typeof r.skippedAt === 'string' ? r.skippedAt : null,
      lastAnswerAt: typeof r.lastAnswerAt === 'string' ? r.lastAnswerAt : null,
      abandonedHere: !!r.abandonedHere,
      abandonedAt: typeof r.abandonedAt === 'string' ? r.abandonedAt : null
    };
  }

  // 读盘后归一化：缺字段补默认；计划丢失时用种子确定性重建（结果与原计划一致）。
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || !raw.sheets || typeof raw.sheets !== 'object') {
      return createEmptyState();
    }
    const state = createEmptyState();
    state.version = D.SCHEMA_VERSION;
    state.activeSheetId = typeof raw.activeSheetId === 'string' ? raw.activeSheetId : null;
    state.createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : state.createdAt;

    Object.keys(raw.sheets).forEach(function (id) {
      const s = raw.sheets[id];
      if (!s || typeof s !== 'object') return; // 坏记录直接丢弃，避免拖垮整页
      const seed = clampInt(s.seed, 0, 4294967295, D.FIXED_DEMO_SEED);
      const roundsCount = clampInt(
        s.roundsCount || (Array.isArray(s.plan) ? s.plan.length : D.DEMO_ROUNDS),
        2, 64, D.DEMO_ROUNDS
      );
      // 计划缺失/长度不符时用种子确定性重建（同一算法，结果与原计划一致）。
      let plan = Array.isArray(s.plan) && s.plan.length === roundsCount ? s.plan : buildPlan(seed, roundsCount);
      plan = plan.map(function (p, i) {
        return {
          index: i,
          motifSeed: clampInt(p && p.motifSeed, 0, 4294967295, hash32(seed, i + 1)),
          xSide: p && (p.xSide === 'A' || p.xSide === 'B') ? p.xSide : (i % 2 === 0 ? 'A' : 'B')
        };
      });

      const rawRounds = Array.isArray(s.rounds) ? s.rounds : [];
      const rounds = [];
      for (let i = 0; i < roundsCount; i += 1) {
        rounds.push(normalizeRound(rawRounds[i], i));
      }

      state.sheets[id] = {
        id: id,
        listener: typeof s.listener === 'string' && s.listener.trim() ? s.listener : '未命名听者',
        kind: s.kind === 'fixed-demo' ? 'fixed-demo' : 'custom',
        seed: clampInt(s.seed, 0, 4294967295, D.FIXED_DEMO_SEED),
        roundsCount: roundsCount,
        plan: plan,
        rounds: rounds,
        status: typeof s.status === 'string' ? s.status : D.SHEET_STATE.ACTIVE,
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : nowIso(),
        updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : nowIso(),
        currentIndex: clampInt(s.currentIndex, 0, roundsCount - 1, 0),
        events: Array.isArray(s.events) ? s.events.filter(function (e) { return e && typeof e.type === 'string'; }) : [],
        abandonedAt: typeof s.abandonedAt === 'string' ? s.abandonedAt : null,
        abandonRound: Number.isInteger(s.abandonRound) ? s.abandonRound : null,
        abandonNote: typeof s.abandonNote === 'string' ? s.abandonNote : '',
        lockedAt: typeof s.lockedAt === 'string' ? s.lockedAt : null,
        lockNote: typeof s.lockNote === 'string' ? s.lockNote : ''
      };
    });

    if (state.activeSheetId && !state.sheets[state.activeSheetId]) state.activeSheetId = null;
    return state;
  }

  function loadState(storage) {
    const raw = storage.get();
    if (raw == null) return createEmptyState();
    try {
      return normalizeState(JSON.parse(raw));
    } catch (e) {
      return createEmptyState();
    }
  }

  function saveState(storage, state) {
    return storage.set(JSON.stringify(state));
  }

  function wipeState(storage) {
    storage.remove();
  }

  function serializeState(state) {
    return JSON.stringify(state, null, 2);
  }

  /* ---------------- 答卷与轮次操作（状态机） ---------------- */

  /**
   * 创建一张新答卷。计划在此刻冻结。
   * opts: { listener, rounds, seed?, kind? }
   * seed 省略/非法时随机生成；固定演示显式传 D.FIXED_DEMO_SEED。
   */
  function createSheet(state, opts) {
    opts = opts || {};
    const listener = String(opts.listener == null ? '' : opts.listener).trim() || '未命名听者';
    const rounds = clampInt(opts.rounds, 2, 64, D.DEFAULT_ROUNDS);
    const seed = Number.isFinite(Number(opts.seed)) && opts.seed !== '' && opts.seed != null
      ? clampInt(opts.seed, 0, 4294967295, (Math.random() * 0xffffffff) >>> 0)
      : (Math.random() * 0xffffffff) >>> 0;
    const kind = opts.kind === 'fixed-demo' ? 'fixed-demo' : 'custom';
    const at = opts.at || nowIso();
    const id = opts.id || uid('sheet');
    const plan = buildPlan(seed, rounds);
    const sheet = {
      id: id,
      listener: listener,
      kind: kind,
      seed: seed,
      roundsCount: rounds,
      plan: plan,
      rounds: plan.map(function (p) {
        return normalizeRound(null, p.index);
      }),
      status: D.SHEET_STATE.ACTIVE,
      createdAt: at,
      updatedAt: at,
      currentIndex: 0,
      events: [
        { at: at, type: 'created', listener: listener, rounds: rounds, seed: seed, kind: kind }
      ],
      abandonedAt: null,
      abandonRound: null,
      abandonNote: '',
      lockedAt: null,
      lockNote: ''
    };
    state.sheets[id] = sheet;
    state.activeSheetId = id;
    return sheet;
  }

  function getSheet(state, id) {
    return state.sheets[id] || null;
  }

  function addEvent(sheet, type, payload, at) {
    const ev = { at: at || nowIso(), type: type };
    if (payload && typeof payload === 'object') {
      Object.keys(payload).forEach(function (k) {
        ev[k] = payload[k];
      });
    }
    sheet.events.push(ev);
    sheet.updatedAt = ev.at;
    return ev;
  }

  function isEditingBlocked(sheet) {
    // 锁定后只读；放弃标记后由本人/他人都不能再填。
    return !!(sheet.lockedAt || sheet.abandonedAt);
  }

  function enterRound(sheet, index, via, at) {
    const i = clampInt(index, 0, sheet.roundsCount - 1, sheet.currentIndex);
    sheet.currentIndex = i;
    const round = sheet.rounds[i];
    if (!round.enteredAt) round.enteredAt = at || nowIso();
    addEvent(sheet, 'round_enter', { round: i + 1, via: via || 'nav' }, at);
    return i;
  }

  // 记录一次播放（A/B/X），同时累计重听次数与首次试听顺序。
  function recordPlay(sheet, index, clip, at) {
    if (D.CLIPS.indexOf(clip) < 0) return null;
    const i = clampInt(index, 0, sheet.roundsCount - 1, sheet.currentIndex);
    const round = sheet.rounds[i];
    const ts = at || nowIso();
    const seq = round.playEvents.length + 1;
    round.playEvents.push({ seq: seq, clip: clip, at: ts });
    round.replayCounts[clip] += 1;
    if (round.firstPlayOrder.indexOf(clip) < 0) round.firstPlayOrder.push(clip);
    sheet.updatedAt = ts;
    return { seq: seq, at: ts };
  }

  function canAnswerRound(round) {
    // 协议：A、B、X 都至少听过一次才允许记录判断（重听不限次数）。
    return round.replayCounts.A > 0 && round.replayCounts.B > 0 && round.replayCounts.X > 0;
  }

  function allResolved(sheet) {
    return sheet.rounds.every(function (r) {
      return r.status !== D.ROUND_STATUS.PENDING;
    });
  }

  // 根据轮次状态刷新答卷派生状态（不覆盖放弃/锁定终态标记）。
  function refreshStatus(sheet, at) {
    if (sheet.lockedAt || sheet.abandonedAt) return sheet.status;
    sheet.status = allResolved(sheet) ? D.SHEET_STATE.FINISHED : D.SHEET_STATE.ACTIVE;
    sheet.updatedAt = at || nowIso();
    return sheet.status;
  }

  function recordAnswer(sheet, index, choice, at) {
    if (isEditingBlocked(sheet)) {
      return { ok: false, reason: 'sheet_terminal' };
    }
    if (choice !== 'A' && choice !== 'B') return { ok: false, reason: 'bad_choice' };
    const i = clampInt(index, 0, sheet.roundsCount - 1, sheet.currentIndex);
    const round = sheet.rounds[i];
    if (!canAnswerRound(round)) return { ok: false, reason: 'not_auditioned' };
    const ts = at || nowIso();
    const changed = round.choice !== choice;
    round.history.push({ choice: choice, at: ts });
    round.choice = choice;
    round.status = D.ROUND_STATUS.ANSWERED;
    round.lastAnswerAt = ts;
    if (!round.answeredAt) round.answeredAt = ts;
    addEvent(sheet, 'answer', { round: i + 1, choice: choice, changed: changed }, ts);
    refreshStatus(sheet, ts);
    return { ok: true, changed: changed };
  }

  function recordSkip(sheet, index, at) {
    if (isEditingBlocked(sheet)) return { ok: false, reason: 'sheet_terminal' };
    const i = clampInt(index, 0, sheet.roundsCount - 1, sheet.currentIndex);
    const round = sheet.rounds[i];
    const ts = at || nowIso();
    round.status = D.ROUND_STATUS.SKIPPED;
    round.skippedAt = ts;
    addEvent(sheet, 'skip', { round: i + 1 }, ts);
    refreshStatus(sheet, ts);
    return { ok: true };
  }

  function undoSkip(sheet, index, at) {
    if (isEditingBlocked(sheet)) return { ok: false, reason: 'sheet_terminal' };
    const i = clampInt(index, 0, sheet.roundsCount - 1, sheet.currentIndex);
    const round = sheet.rounds[i];
    const ts = at || nowIso();
    if (round.status === D.ROUND_STATUS.SKIPPED) {
      round.status = D.ROUND_STATUS.PENDING;
      round.skippedAt = null;
      addEvent(sheet, 'skip_undo', { round: i + 1 }, ts);
      refreshStatus(sheet, ts);
    }
    return { ok: true };
  }

  function markPause(sheet, at) {
    addEvent(sheet, 'pause', {}, at);
  }

  function markResume(sheet, at) {
    addEvent(sheet, 'resume', {}, at);
  }

  /**
   * 听者主动中途放弃：打永久标记。
   * - abandonedAt / abandonRound（1 基）/ abandonNote 留在答卷上；
   * - 放弃时所在轮也打 abandonedHere 标记；
   * - 之后 test 路由一律重定向到复核，任何动作都不能再写这份答卷；
   * - 已保存的答复原样保留，复核里归入「完成」计数，但答卷整体不计入完成答卷。
   */
  function abandonSheet(sheet, note, at) {
    if (sheet.lockedAt) return { ok: false, reason: 'locked' };
    if (sheet.abandonedAt) return { ok: false, reason: 'already_abandoned' };
    const ts = at || nowIso();
    const i = clampInt(sheet.currentIndex, 0, sheet.roundsCount - 1, 0);
    sheet.abandonedAt = ts;
    sheet.abandonRound = i + 1;
    sheet.abandonNote = String(note == null ? '' : note).slice(0, 500);
    const round = sheet.rounds[i];
    round.abandonedHere = true;
    round.abandonedAt = ts;
    sheet.status = D.SHEET_STATE.ABANDONED;
    addEvent(sheet, 'abandon', { round: i + 1, note: sheet.abandonNote }, ts);
    return { ok: true };
  }

  /**
   * 复核人锁定整张答卷：锁定后才允许在界面显示每轮真实 X 来源。
   * 锁定不清除放弃标记（若有），锁定后只读。
   */
  function lockSheet(sheet, note, at) {
    if (sheet.lockedAt) return { ok: false, reason: 'already_locked' };
    const ts = at || nowIso();
    sheet.lockedAt = ts;
    sheet.lockNote = String(note == null ? '' : note).slice(0, 500);
    if (!sheet.abandonedAt) sheet.status = allResolved(sheet) ? D.SHEET_STATE.FINISHED : D.SHEET_STATE.ACTIVE;
    addEvent(sheet, 'lock', { note: sheet.lockNote, counts: roundCounts(sheet) }, ts);
    return { ok: true };
  }

  /* ---------------- 选择器 / 统计 / 导出 ---------------- */

  // 界面派生状态（锁定优先于放弃展示，但放弃标记仍单独显示）。
  function sheetState(sheet) {
    if (sheet.lockedAt) return D.SHEET_STATE.LOCKED;
    if (sheet.abandonedAt) return D.SHEET_STATE.ABANDONED;
    return allResolved(sheet) ? D.SHEET_STATE.FINISHED : D.SHEET_STATE.ACTIVE;
  }

  function roundCounts(sheet) {
    const c = { total: sheet.rounds.length, answered: 0, skipped: 0, pending: 0 };
    sheet.rounds.forEach(function (r) {
      if (r.status === D.ROUND_STATUS.ANSWERED) c.answered += 1;
      else if (r.status === D.ROUND_STATUS.SKIPPED) c.skipped += 1;
      else c.pending += 1;
    });
    c.resolved = c.answered + c.skipped;
    return c;
  }

  function scoreOf(sheet) {
    let judged = 0;
    let correct = 0;
    const perRound = sheet.rounds.map(function (r, i) {
      const truth = sheet.plan[i].xSide;
      if (r.status !== D.ROUND_STATUS.ANSWERED) {
        return { index: i, truth: truth, choice: r.choice, judged: false, correct: false };
      }
      judged += 1;
      const ok = r.choice === truth;
      if (ok) correct += 1;
      return { index: i, truth: truth, choice: r.choice, judged: true, correct: ok };
    });
    return { judged: judged, correct: correct, skipped: roundCounts(sheet).skipped, perRound: perRound };
  }

  // 固定演示答卷与标准计划的一致性核验（只返回结论，不在这里泄露序列）。
  function demoConformance(sheet) {
    if (sheet.kind !== 'fixed-demo') return null;
    const canonical = canonicalDemoPlan();
    const sides = countSides(sheet.plan);
    return {
      seedMatches: sheet.seed === D.FIXED_DEMO_SEED,
      lengthMatches: sheet.plan.length === D.DEMO_ROUNDS,
      balanced: sides.A === D.DEMO_ROUNDS / 2 && sides.B === D.DEMO_ROUNDS / 2,
      planMatchesCanonical: plansEqual(sheet.plan, canonical),
      counts: sides
    };
  }

  // 单张答卷导出（复核/存档/跨环境比对用）。
  function sheetExport(sheet) {
    return {
      format: 'ab-cue-sheet',
      formatVersion: D.SCHEMA_VERSION,
      exportedAt: nowIso(),
      sheet: sheet,
      counts: roundCounts(sheet),
      score: scoreOf(sheet),
      demoConformance: demoConformance(sheet),
      canonicalDemoPlan: sheet.kind === 'fixed-demo' ? canonicalDemoPlan() : undefined
    };
  }

  function listSheets(state) {
    return Object.keys(state.sheets)
      .map(function (id) { return state.sheets[id]; })
      .sort(function (a, b) { return (b.createdAt || '').localeCompare(a.createdAt || ''); });
  }

  return {
    D: D,
    nowIso: nowIso,
    uid: uid,
    clone: clone,
    mulberry32: mulberry32,
    hash32: hash32,
    shuffleInPlace: shuffleInPlace,
    buildPlan: buildPlan,
    canonicalDemoPlan: canonicalDemoPlan,
    planSignature: planSignature,
    plansEqual: plansEqual,
    countSides: countSides,
    cueSpec: cueSpec,
    specDurationSec: specDurationSec,
    midiToFreq: midiToFreq,
    createEmptyState: createEmptyState,
    createStorage: createStorage,
    browserStorage: browserStorage,
    memoryStorage: memoryStorage,
    normalizeState: normalizeState,
    loadState: loadState,
    saveState: saveState,
    wipeState: wipeState,
    serializeState: serializeState,
    createSheet: createSheet,
    getSheet: getSheet,
    addEvent: addEvent,
    isEditingBlocked: isEditingBlocked,
    enterRound: enterRound,
    recordPlay: recordPlay,
    canAnswerRound: canAnswerRound,
    allResolved: allResolved,
    refreshStatus: refreshStatus,
    recordAnswer: recordAnswer,
    recordSkip: recordSkip,
    undoSkip: undoSkip,
    markPause: markPause,
    markResume: markResume,
    abandonSheet: abandonSheet,
    lockSheet: lockSheet,
    sheetState: sheetState,
    roundCounts: roundCounts,
    scoreOf: scoreOf,
    demoConformance: demoConformance,
    sheetExport: sheetExport,
    listSheets: listSheets
  };
});
