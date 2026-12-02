/*!
 * 试卡抽样实验室 —— 精确推断引擎（无依赖，可在浏览器与 Node 中运行）
 *
 * 核心思想：
 *  - 每张物理卡都是互不相同的等可能原子（重复外观的卡也是两张物理卡）。
 *  - 放回(wr)：K 次抽取是 deck 下标的 K 元组，共 n^K 个等可能有序序列。
 *  - 不放回(without)：K 次抽取是从 n 张中选 K 张的有序排列，共 P(n,K) 个。
 *  - 所有观察都是对序列的谓词（单抽属性 / 跨步存在 / 跨步计数）。
 *  - 条件概率 = 同时满足观察与目标事件的序列数 / 满足观察的序列数。
 *  - 蒙特卡洛只做核对，不参与准确结果。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CardLab = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------- 领域字典：颜色 / 形状 ---------------- */

  // 颜色是试卡的领域语义色（同时在 UI 上始终配有中文文字标签，不只靠颜色）。
  var COLORS = [
    { key: 'red',    name: '红',   word: '红色', hex: '#e34948', hexDark: '#e66767' },
    { key: 'blue',   name: '蓝',   word: '蓝色', hex: '#2a78d6', hexDark: '#3987e5' },
    { key: 'green',  name: '绿',   word: '绿色', hex: '#008300', hexDark: '#2fa82f' },
    { key: 'yellow', name: '黄',   word: '黄色', hex: '#eda100', hexDark: '#c98500' },
    { key: 'violet', name: '紫',   word: '紫色', hex: '#6250d6', hexDark: '#9085e9' },
    { key: 'orange', name: '橙',   word: '橙色', hex: '#eb6834', hexDark: '#d95926' }
  ];

  var SHAPES = [
    { key: 'circle',   name: '圆',   word: '圆形' },
    { key: 'triangle', name: '三角', word: '三角形' },
    { key: 'square',   name: '方',   word: '方形' },
    { key: 'diamond',  name: '菱形', word: '菱形' },
    { key: 'star',     name: '星',   word: '星形' },
    { key: 'heart',    name: '心',   word: '心形' }
  ];

  var COLOR_MAP = {};
  var SHAPE_MAP = {};
  COLORS.forEach(function (c) { COLOR_MAP[c.key] = c; });
  SHAPES.forEach(function (s) { SHAPE_MAP[s.key] = s; });

  function colorOf(key) { return COLOR_MAP[key] || null; }
  function shapeOf(key) { return SHAPE_MAP[key] || null; }

  function typeKeyOf(card) { return card.color + '|' + card.shape; }

  function typePhrase(f) {
    // 把 {color, shape} 拼成「红色三角形」一类短语；维度为 null 表示不限。
    if (!f) return '任意卡';
    var parts = [];
    if (f.color && COLOR_MAP[f.color]) parts.push(COLOR_MAP[f.color].word);
    if (f.shape && SHAPE_MAP[f.shape]) parts.push(SHAPE_MAP[f.shape].word);
    return parts.length ? parts.join('') : '任意卡';
  }

  function filterPhrase(f) {
    if (!f) return '任意';
    var parts = [];
    if (f.color && COLOR_MAP[f.color]) parts.push('颜色为' + COLOR_MAP[f.color].word);
    if (f.shape && SHAPE_MAP[f.shape]) parts.push('形状为' + SHAPE_MAP[f.shape].word);
    return parts.length ? parts.join('，') : '任意';
  }

  /* ---------------- 条件（观察记录） ----------------
   * pos  : { id, kind:'pos', pos:1-based, color:key|null, shape:key|null }
   * span : { id, kind:'span', from, to (均 1-based 含端点),
   *          match:{color,shape}, mode:'exists'|'count',
   *          op:'='|'>='|'<=', value:number }
   * target 与 pos 条件同构（{pos,color,shape}）。
   */

  function matchesFilter(card, f) {
    if (!card || !f) return true;
    if (f.color && card.color !== f.color) return false;
    if (f.shape && card.shape !== f.shape) return false;
    return true;
  }

  function spanCount(cond, seq) {
    var from = Math.max(0, cond.from - 1);
    var to = Math.min(seq.length, cond.to); // cond.to 为 1-based 含端点 => slice 右端点即 cond.to
    var n = 0;
    for (var i = from; i < to; i++) {
      if (matchesFilter(seq[i], cond.match)) n++;
    }
    return n;
  }

  function condHolds(cond, seq) {
    if (!cond) return true;
    if (cond.kind === 'pos') {
      if (!cond.pos || cond.pos < 1 || cond.pos > seq.length) return false;
      return matchesFilter(seq[cond.pos - 1], cond);
    }
    if (cond.kind === 'span') {
      var c = spanCount(cond, seq);
      if (cond.mode === 'exists') return c >= 1;
      var v = cond.value | 0;
      if (cond.op === '>=') return c >= v;
      if (cond.op === '<=') return c <= v;
      return c === v; // '='
    }
    return true;
  }

  function condLabel(cond) {
    if (cond.kind === 'pos') {
      return '第 ' + cond.pos + ' 抽：' + filterPhrase(cond);
    }
    var range = cond.from === cond.to
      ? '第 ' + cond.from + ' 抽'
      : '第 ' + cond.from + '–' + cond.to + ' 抽';
    var what = typePhrase(cond.match);
    if (cond.mode === 'exists') return range + '中至少一次抽到' + what;
    var opWord = cond.op === '>=' ? '至少 ' : cond.op === '<=' ? '至多 ' : '恰好 ';
    return range + '中' + what + '出现总数' + opWord + (cond.value | 0) + ' 次';
  }

  function condSemanticKey(cond) {
    // 用于去重：同一语义的记录不重复添加。
    if (cond.kind === 'pos') {
      return ['pos', cond.pos, cond.color || '', cond.shape || ''].join(':');
    }
    return ['span', cond.from, cond.to, cond.mode, cond.op || '', cond.value | 0,
      (cond.match && cond.match.color) || '', (cond.match && cond.match.shape) || ''].join(':');
  }

  /* ---------------- 组合计数工具 ---------------- */

  function gcd(a, b) {
    a = Math.abs(a); b = Math.abs(b);
    while (b) { var t = a % b; a = b; b = t; }
    return a || 1;
  }

  function reduceFrac(n, d) {
    if (!d) return null;
    var g = gcd(n, d);
    return { n: n / g, d: d / g };
  }

  function fracText(n, d) {
    var f = reduceFrac(n, d);
    return f ? f.n + '/' + f.d : '—';
  }

  function pctText(n, d) {
    if (!d) return '—';
    var x = 100 * n / d;
    if (Math.abs(x - Math.round(x)) < 1e-9) return String(Math.round(x)) + '%';
    return x.toFixed(1) + '%';
  }

  function perm(n, k) {
    var r = 1;
    for (var i = 0; i < k; i++) r *= (n - i);
    return r;
  }

  function combinationsOf(arr, k) {
    var out = [];
    (function rec(start, cur) {
      if (cur.length === k) { out.push(cur.slice()); return; }
      for (var i = start; i <= arr.length - (k - cur.length); i++) {
        cur.push(arr[i]); rec(i + 1, cur); cur.pop();
      }
    })(0, []);
    return out;
  }

  /* ---------------- 精确枚举求解 ---------------- */

  var GROUP_CAP = 240; // 可见情况分组的示例上限（计数始终精确）

  /**
   * 枚举全部等可能有序序列并统计。
   * 返回：
   *  total         全部原子抽法数
   *  feasible      满足全部观察的序列数（= 仍符合观察的组合数）
   *  targetHits    其中还满足预测目标的序列数
   *  targetDist    预测位置上各卡类型的加权分布（在 feasible 序列中）
   *  groupCount    不同「可见样子序列」的种数
   *  groups        权重最高的若干可见情况 {parts, weight, example}
   *  otherWeight  超出分组示例上限的其余序列权重
   *  setupInvalid  不放回但 K > 牌库张数
   *  emptyDeck     牌库为空
   */
  function solve(deck, K, mode, conds, target) {
    conds = conds || [];
    var n = deck.length;
    var out = {
      mode: mode, K: K, total: 0, feasible: 0, targetHits: 0,
      target: target ? { pos: target.pos, color: target.color || null, shape: target.shape || null } : null,
      setupInvalid: false, emptyDeck: n === 0,
      targetDist: [], groupCount: 0, groups: [], otherWeight: 0
    };
    if (n === 0) return out;
    if (mode === 'without' && K > n) { out.setupInvalid = true; return out; }

    out.total = mode === 'with' ? Math.pow(n, K) : perm(n, K);

    var seq = new Array(K);
    var distMap = new Map();
    var groupMap = new Map();
    var groupCount = 0;
    var otherWeight = 0;

    // 增量剪枝：某一位置一旦选定，立即检查落在该位置的单抽观察。
    function posChainOk(p, card) {
      for (var i = 0; i < conds.length; i++) {
        var c = conds[i];
        if (c.kind === 'pos' && c.pos === p && !matchesFilter(card, c)) return false;
      }
      return true;
    }

    function acceptLeaf() {
      for (var i = 0; i < conds.length; i++) {
        if (!condHolds(conds[i], seq)) return;
      }
      out.feasible++;

      if (target && target.pos >= 1 && target.pos <= K) {
        var tc = seq[target.pos - 1];
        if (matchesFilter(tc, target)) out.targetHits++;
        var tk = typeKeyOf(tc);
        distMap.set(tk, (distMap.get(tk) || 0) + 1);
      }

      var parts = new Array(K);
      var sigParts = '';
      for (var j = 0; j < K; j++) {
        parts[j] = { color: seq[j].color, shape: seq[j].shape };
        sigParts += (j ? '>' : '') + parts[j].color + '|' + parts[j].shape;
      }
      var g = groupMap.get(sigParts);
      if (!g) {
        groupCount++;
        if (groupMap.size < GROUP_CAP) {
          g = { parts: parts, weight: 0, example: seq.slice() };
          groupMap.set(sigParts, g);
        } else {
          otherWeight++;
          return;
        }
      }
      g.weight++;
    }

    if (mode === 'with') {
      (function rec(d) {
        if (d === K) { acceptLeaf(); return; }
        var p = d + 1;
        for (var i = 0; i < n; i++) {
          var card = deck[i];
          if (!posChainOk(p, card)) continue;
          seq[d] = card;
          rec(d + 1);
        }
      })(0);
    } else {
      var used = new Array(n).fill(false);
      (function rec(d) {
        if (d === K) { acceptLeaf(); return; }
        var p = d + 1;
        for (var i = 0; i < n; i++) {
          if (used[i]) continue;
          var card = deck[i];
          if (!posChainOk(p, card)) continue;
          used[i] = true;
          seq[d] = card;
          rec(d + 1);
          used[i] = false;
        }
      })(0);
    }

    out.targetDist = Array.from(distMap.entries()).map(function (e) {
      var pair = e[0].split('|');
      return { color: pair[0], shape: pair[1], weight: e[1] };
    }).sort(function (a, b) { return b.weight - a.weight; });

    out.groups = Array.from(groupMap.values())
      .sort(function (a, b) { return b.weight - a.weight; })
      .slice(0, 12);
    out.groupCount = groupCount;
    out.otherWeight = otherWeight;
    return out;
  }

  /** 只判断是否存在至少一个满足全部条件的序列（冲突检索用，尽早返回）。 */
  function anySequence(deck, K, mode, conds) {
    var n = deck.length;
    if (n === 0) return false;
    if (mode === 'without' && K > n) return false;
    conds = conds || [];
    var seq = new Array(K);

    function posChainOk(p, card) {
      for (var i = 0; i < conds.length; i++) {
        var c = conds[i];
        if (c.kind === 'pos' && c.pos === p && !matchesFilter(card, c)) return false;
      }
      return true;
    }
    function leafOk() {
      for (var i = 0; i < conds.length; i++) if (!condHolds(conds[i], seq)) return false;
      return true;
    }

    if (mode === 'with') {
      return (function rec(d) {
        if (d === K) return leafOk();
        var p = d + 1;
        for (var i = 0; i < n; i++) {
          var card = deck[i];
          if (!posChainOk(p, card)) continue;
          seq[d] = card;
          if (rec(d + 1)) return true;
        }
        return false;
      })(0);
    }

    var used = new Array(n).fill(false);
    return (function rec(d) {
      if (d === K) return leafOk();
      var p = d + 1;
      for (var i = 0; i < n; i++) {
        if (used[i]) continue;
        var card = deck[i];
        if (!posChainOk(p, card)) continue;
        used[i] = true;
        seq[d] = card;
        if (rec(d + 1)) return true;
        used[i] = false;
      }
      return false;
    })(0);
  }

  /**
   * 条件矛盾诊断：当整组观察无解时，按规模从小到大找「极小冲突组」
   * （组内每条记录都不可少），返回这些记录组供 UI 指出是哪几笔记录没有共同结果。
   */
  function findConflicts(deck, K, mode, conds) {
    conds = conds || [];
    if (conds.length === 0) return [];
    var full = solve(deck, K, mode, conds, null);
    if (full.setupInvalid || full.emptyDeck) return []; // 配置问题由 UI 另行提示
    if (full.feasible > 0) return [];

    var m = conds.length;
    for (var s = 1; s <= m; s++) {
      var combos = combinationsOf(conds, s);
      var hits = [];
      for (var i = 0; i < combos.length; i++) {
        var combo = combos[i];
        if (!anySequence(deck, K, mode, combo)) {
          hits.push(combo.map(function (c) { return c.id; }));
        }
      }
      if (hits.length) {
        var byId = new Map(conds.map(function (c) { return [c.id, c]; }));
        return hits.slice(0, 4).map(function (ids) {
          return { condIds: ids, conds: ids.map(function (id) { return byId.get(id); }).filter(Boolean) };
        });
      }
    }
    return [];
  }

  /**
   * 固定种子蒙特卡洛核对（仅核对，不影响准确结果）。
   * 同一 seed + 同一配置下结果可复现；增加 trials 只会改变样本量与估计精度。
   */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function runTrials(deck, K, mode, conds, target, opts) {
    opts = opts || {};
    var trials = opts.trials | 0;
    if (!(trials > 0)) trials = 1000;
    var seed = (opts.seed == null ? 20261203 : opts.seed) >>> 0;
    var logLimit = opts.logLimit == null ? 12 : opts.logLimit;
    var n = deck.length;
    if (n === 0) return { invalid: true, reason: 'empty-deck', trials: trials, seed: seed, survivors: 0, hits: 0, log: [] };
    if (mode === 'without' && K > n) {
      return { invalid: true, reason: 'K-gt-n', trials: trials, seed: seed, survivors: 0, hits: 0, log: [] };
    }

    var rng = mulberry32(seed);
    var survivors = 0, hits = 0;
    var log = [];

    for (var t = 0; t < trials; t++) {
      var seq = new Array(K);
      if (mode === 'with') {
        for (var d = 0; d < K; d++) seq[d] = deck[Math.floor(rng() * n)];
      } else {
        // 部分 Fisher–Yates：等价于不放回地均匀抽 K 张。
        var pool = deck.slice();
        for (var p = 0; p < K; p++) {
          var j = p + Math.floor(rng() * (n - p));
          var tmp = pool[p]; pool[p] = pool[j]; pool[j] = tmp;
          seq[p] = pool[p];
        }
      }

      var ok = true;
      for (var i = 0; i < conds.length; i++) {
        if (!condHolds(conds[i], seq)) { ok = false; break; }
      }
      var targetHit = false;
      if (target && target.pos >= 1 && target.pos <= K) {
        targetHit = matchesFilter(seq[target.pos - 1], target);
      }
      if (ok) {
        survivors++;
        if (targetHit) hits++;
      }
      if (log.length < logLimit) {
        log.push({ n: t + 1, seq: seq, ok: ok, targetHit: targetHit });
      }
    }
    return { invalid: false, trials: trials, seed: seed, survivors: survivors, hits: hits, log: log };
  }

  /* ---------------- 预置牌组 ---------------- */

  var PRESETS = {
    sample: {
      label: '课堂样例：2 张红圆 + 1 张蓝三角',
      cards: [
        { color: 'red', shape: 'circle' },
        { color: 'red', shape: 'circle' },
        { color: 'blue', shape: 'triangle' }
      ]
    },
    mix: {
      label: '多彩多形牌组：6 张',
      cards: [
        { color: 'red', shape: 'circle' },
        { color: 'red', shape: 'square' },
        { color: 'blue', shape: 'triangle' },
        { color: 'blue', shape: 'diamond' },
        { color: 'green', shape: 'star' },
        { color: 'yellow', shape: 'heart' }
      ]
    },
    rainbow: {
      label: '六色六形牌组：12 张',
      cards: [
        { color: 'red', shape: 'circle' },
        { color: 'red', shape: 'triangle' },
        { color: 'blue', shape: 'circle' },
        { color: 'blue', shape: 'triangle' },
        { color: 'green', shape: 'square' },
        { color: 'green', shape: 'star' },
        { color: 'yellow', shape: 'square' },
        { color: 'yellow', shape: 'heart' },
        { color: 'violet', shape: 'diamond' },
        { color: 'violet', shape: 'star' },
        { color: 'orange', shape: 'diamond' },
        { color: 'orange', shape: 'heart' }
      ]
    }
  };

  return {
    COLORS: COLORS,
    SHAPES: SHAPES,
    PRESETS: PRESETS,
    colorOf: colorOf,
    shapeOf: shapeOf,
    typeKeyOf: typeKeyOf,
    typePhrase: typePhrase,
    filterPhrase: filterPhrase,
    matchesFilter: matchesFilter,
    condHolds: condHolds,
    condLabel: condLabel,
    condSemanticKey: condSemanticKey,
    gcd: gcd,
    reduceFrac: reduceFrac,
    fracText: fracText,
    pctText: pctText,
    perm: perm,
    solve: solve,
    anySequence: anySequence,
    findConflicts: findConflicts,
    runTrials: runTrials,
    mulberry32: mulberry32
  };
});
