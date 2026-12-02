/*!
 * 水槽连通小室 —— 简化规则求解器（无依赖）
 *
 * 浏览器中挂到 window.TankSolver；Node 中可 require('./solver.js')。
 *
 * 模型约定（全部取简化值，不做流水动画）：
 *  - 第 i 个小室：宽度 w_i（截面积按 w_i × 单位深度计），最大刻度 hmax_i（格）。
 *    体积 v_i 与水面高度 h_i 的关系为 h_i = v_i / w_i。
 *  - 相邻小室 i 与 i+1 之间是一道隔板 edges[i]：
 *      kind 'hole'     底孔：被底孔连起来的小室属于同一个底连通组件，
 *                      平衡时组件内所有室同一水位，宽度大的室分到更多体积；
 *      kind 'overflow' 溢流隔板：堰顶高度 crest（格）。任一侧水面高于堰线时
 *                      水越过隔板。若两侧总水量足以让公共水位不低于堰线，
 *                      则两侧拉平到同一水位；否则高出堰线的一侧只降到堰线，
 *                      多出的水到另一侧，此时两侧水位可以不同（原室低于堰线后
 *                      不再要求等高）；
 *      kind 'wall'     完全隔开：该隔板两侧不发生任何转移，各自保留水量。
 *  - 小室水面超过自身最大刻度时，多余的水从室顶排出（topLoss，单独记账）。
 *
 * 求解方式：先按底孔把小室收缩成“连通节点”（底孔组件整体一次等高），
 * 再对溢流隔板做确定性的逐边松弛扫描，直到一笔扫描的转移量小于阈值。
 * 最后用物料平衡递推反推每道隔板上的净转移量，形成可核对的转移台账。
 */
(function (global, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.TankSolver = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var TOL = 1e-9;          // 水位/判定容差
  var MOVE_EPS = 1e-11;    // 收敛阈值（体积单位）
  var FLOW_EPS = 1e-7;     // 台账净转移显示阈值
  var MAX_SWEEPS = 2000;

  var KIND_LABELS = {
    hole: '底孔',
    overflow: '溢流',
    wall: '完全隔开'
  };

  function isFiniteNum(x) {
    return typeof x === 'number' && isFinite(x);
  }

  function fmt(x, digits) {
    if (digits === undefined) digits = 2;
    if (!isFiniteNum(x)) return '—';
    var r = Math.round(x * Math.pow(10, digits)) / Math.pow(10, digits);
    // 去掉浮点尾差，整数不显示 .00
    var s = r.toFixed(digits);
    if (digits > 0) {
      s = s.replace(/\.?0+$/, '');
      if (s === '-0') s = '0';
    }
    return s;
  }

  function cloneConfig(cfg) {
    return JSON.parse(JSON.stringify(cfg));
  }

  function defaultConfig() {
    // 默认教具：3 个小室；1↔2 之间底孔，2↔3 之间溢流（堰线 3 格）。
    return {
      chambers: [
        { w: 1, hmax: 6 },
        { w: 2, hmax: 6 },
        { w: 1, hmax: 8 }
      ],
      edges: [
        { kind: 'hole' },
        { kind: 'overflow', crest: 3 }
      ]
    };
  }

  // 题目第 5 条的验收装置：宽 1 与宽 2 的两室，底孔相通，最高 10 格。
  function acceptanceConfig() {
    return {
      chambers: [
        { w: 1, hmax: 10 },
        { w: 2, hmax: 10 }
      ],
      edges: [
        { kind: 'hole' }
      ]
    };
  }

  function emptyVolumes(cfg) {
    return cfg.chambers.map(function () { return 0; });
  }

  function totalVolume(vol) {
    return vol.reduce(function (a, b) { return a + (isFiniteNum(b) ? b : 0); }, 0);
  }

  function levelsOf(cfg, vol) {
    return cfg.chambers.map(function (c, i) {
      var w = isFiniteNum(c.w) && c.w > 0 ? c.w : 1;
      return (vol[i] || 0) / w;
    });
  }

  function edgeKind(edge) {
    return edge && (edge.kind === 'hole' || edge.kind === 'overflow' || edge.kind === 'wall')
      ? edge.kind
      : 'wall';
  }

  function edgeCrest(edge, cfg, e) {
    var c = edge && isFiniteNum(edge.crest) ? edge.crest : 3;
    var hi = Math.max(cfg.chambers[e] ? cfg.chambers[e].hmax : 10,
                      cfg.chambers[e + 1] ? cfg.chambers[e + 1].hmax : 10);
    if (!isFiniteNum(c) || c <= 0) c = 3;
    return Math.min(Math.max(c, 0.25), Math.max(hi, 1));
  }

  /**
   * 核心求解：从 startVol 出发求平衡。
   * 返回 { vol, topLoss[], weirEvents[], sweeps, converged, groups }
   */
  function solve(cfg, startVol) {
    var n = cfg.chambers.length;
    var w = cfg.chambers.map(function (c) {
      return isFiniteNum(c.w) && c.w > 0 ? c.w : 1;
    });
    var hmax = cfg.chambers.map(function (c) {
      return isFiniteNum(c.hmax) && c.hmax > 0 ? c.hmax : 10;
    });
    var v = new Array(n);
    for (var i = 0; i < n; i++) {
      var x = isFiniteNum(startVol[i]) ? startVol[i] : 0;
      v[i] = Math.max(0, x);
    }
    var topLoss = new Array(n).fill(0);
    var weirEvents = [];

    // 1) 按底孔把相邻小室收缩成组件节点；overflow/wall 都是组件边界。
    var groupOf = new Array(n);
    var groups = [];
    var cur = [0];
    groupOf[0] = 0;
    for (var e = 0; e < n - 1; e++) {
      if (edgeKind(cfg.edges[e]) === 'hole') {
        cur.push(e + 1);
        groupOf[e + 1] = groups.length; // 仍属于当前组（groups 尚未 push）
      } else {
        groups.push(makeGroup(cur, v, w, hmax, groups.length));
        cur = [e + 1];
        groupOf[e + 1] = groups.length;
      }
    }
    groups.push(makeGroup(cur, v, w, hmax, groups.length));
    // 修正 groupOf：makeGroup 用的序号与最终下标一致（按顺序 push）。
    groups.forEach(function (g, gi) {
      g.chambers.forEach(function (idx) { groupOf[idx] = gi; });
    });

    function makeGroup(chambers, vols, widths, maxs, gi) {
      var W = 0, V = 0, capH = Infinity, bind = chambers[0];
      chambers.forEach(function (idx) {
        W += widths[idx];
        V += vols[idx];
        if (maxs[idx] < capH) { capH = maxs[idx]; bind = idx; }
      });
      return { chambers: chambers.slice(), W: W, V: V, capH: capH, bind: bind };
    }

    // 2) 收集溢流隔板对应的节点间连接（wall 直接不建连）。
    var links = [];
    for (var ee = 0; ee < n - 1; ee++) {
      var kind = edgeKind(cfg.edges[ee]);
      if (kind === 'overflow') {
        links.push({
          edge: ee,
          c: edgeCrest(cfg.edges[ee], cfg, ee),
          a: groupOf[ee],
          b: groupOf[ee + 1]
        });
      }
    }

    // 3) 逐扫松弛。
    var moved = Infinity;
    var sweeps = 0;
    while (moved > MOVE_EPS && sweeps < MAX_SWEEPS) {
      moved = 0;
      sweeps++;

      for (var li = 0; li < links.length; li++) {
        var link = links[li];
        var A = groups[link.a];
        var B = groups[link.b];
        var ha = A.V / A.W;
        var hb = B.V / B.W;
        var c = link.c;

        if (ha <= c + TOL && hb <= c + TOL) {
          continue; // 两侧都在堰线以下，溢流口不工作，水位无需相等
        }

        var hbar = (A.V + B.V) / (A.W + B.W);
        if (hbar >= c - TOL) {
          // 总水量足够：堰口没过，两侧拉平到公共水位。
          var t = A.V - A.W * hbar; // A -> B 为正
          if (Math.abs(t) > 1e-13) {
            A.V -= t;
            B.V += t;
            moved += Math.abs(t);
            weirEvents.push({ edge: link.edge, amount: Math.abs(t), dir: t >= 0 ? 1 : -1, mode: 'equal' });
          }
        } else if (ha > c + TOL) {
          // A 侧高于堰线：只把 A 降到堰线，多出的水过堰到 B。
          var exA = A.V - A.W * c;
          A.V -= exA;
          B.V += exA;
          moved += exA;
          weirEvents.push({ edge: link.edge, amount: exA, dir: 1, mode: 'crest' });
        } else if (hb > c + TOL) {
          var exB = B.V - B.W * c;
          B.V -= exB;
          A.V += exB;
          moved += exB;
          weirEvents.push({ edge: link.edge, amount: exB, dir: -1, mode: 'crest' });
        }
      }

      // 4) 超过各室最大刻度的水从室顶排出（节点共用底孔水位，按最矮刻度记账）。
      for (var gi2 = 0; gi2 < groups.length; gi2++) {
        var g = groups[gi2];
        var hg = g.V / g.W;
        if (hg > g.capH + TOL) {
          var exTop = g.V - g.W * g.capH;
          g.V = g.W * g.capH;
          topLoss[g.bind] += exTop;
          moved += exTop;
        }
      }
    }

    // 5) 组件水量按宽度写回各室（底孔组件内严格同水位）。
    var vol = new Array(n);
    groups.forEach(function (g) {
      var h = g.V / g.W;
      g.chambers.forEach(function (idx) {
        vol[idx] = w[idx] * h;
      });
    });
    // 清掉浮点负零。
    for (var k = 0; k < n; k++) {
      if (Math.abs(vol[k]) < 1e-12) vol[k] = 0;
    }

    return {
      vol: vol,
      topLoss: topLoss,
      weirEvents: weirEvents,
      sweeps: sweeps,
      converged: sweeps < MAX_SWEEPS,
      groups: groups.map(function (g) {
        return { chambers: g.chambers.slice(), W: g.W, V: g.V, capH: g.capH };
      })
    };
  }

  /**
   * 对一笔操作做完整评估。
   * @param cfg     当前隔板/小室配置（操作后的新配置；纯加水时与之前相同）
   * @param before  操作前各室体积
   * @param source  本笔外部进出水量（各室，加水为正、取水为负；已按实际取水量截断）
   * 返回平衡结果 + 由物料平衡递推得到的每道隔板净转移台账 + 核对数据。
   */
  function evaluate(cfg, before, source) {
    var n = cfg.chambers.length;
    var start = new Array(n);
    for (var i = 0; i < n; i++) {
      start[i] = Math.max(0, (before[i] || 0) + (source[i] || 0));
    }
    var res = solve(cfg, start);
    var after = res.vol;

    // 物料平衡：after[i] = before[i] + source[i] + f[i-1] - f[i] - topLoss[i]
    // f[e] 为隔板 e 上从第 e+1 室流向第 e+2 室的净体积（向右为正）。
    var flows = [];
    var fPrev = 0;
    for (var e = 0; e < n - 1; e++) {
      var f = (before[e] || 0) + (source[e] || 0) + fPrev - after[e] - (res.topLoss[e] || 0);
      fPrev = f;
      if (Math.abs(f) > FLOW_EPS) {
        flows.push({ edge: e, signed: f, amount: Math.abs(f), dir: f > 0 ? 1 : -1 });
      }
    }
    var last = n - 1;
    var balanceResidual = (before[last] || 0) + (source[last] || 0) + fPrev - after[last] - (res.topLoss[last] || 0);

    var overflowByEdge = {};
    var overflowTotal = 0;
    res.weirEvents.forEach(function (ev) {
      overflowByEdge[ev.edge] = (overflowByEdge[ev.edge] || 0) + ev.amount;
      overflowTotal += ev.amount;
    });
    var topTotal = res.topLoss.reduce(function (a, b) { return a + b; }, 0);
    var beforeTotal = totalVolume(before);
    var sourceTotal = source.reduce(function (a, b) { return a + (b || 0); }, 0);
    var afterTotal = totalVolume(after);
    var conservationError = beforeTotal + sourceTotal - topTotal - afterTotal;

    return {
      vol: after,
      flows: flows,
      topLoss: res.topLoss,
      topTotal: topTotal,
      weirEvents: res.weirEvents,
      overflowByEdge: overflowByEdge,
      overflowTotal: overflowTotal,
      beforeTotal: beforeTotal,
      sourceTotal: sourceTotal,
      afterTotal: afterTotal,
      balanceResidual: balanceResidual,
      conservationError: conservationError,
      conserved: Math.abs(conservationError) < 1e-6 && Math.abs(balanceResidual) < 1e-6,
      converged: res.converged,
      sweeps: res.sweeps
    };
  }

  // ---- 高层操作（供 UI 与验收脚本共用同一条代码路径）----

  function addWater(cfg, vol, i, amount) {
    var before = vol.slice();
    var source = cfg.chambers.map(function () { return 0; });
    var a = isFiniteNum(amount) ? Math.max(0, amount) : 0;
    source[i] = a;
    var report = evaluate(cfg, before, source);
    return { vol: report.vol, report: report, added: a };
  }

  function removeWater(cfg, vol, i, amount) {
    var before = vol.slice();
    var requested = isFiniteNum(amount) ? Math.max(0, amount) : 0;
    var taken = Math.min(requested, before[i] || 0); // 只能从所选室取走当时有的水
    var source = cfg.chambers.map(function () { return 0; });
    source[i] = -taken;
    var report = evaluate(cfg, before, source);
    return { vol: report.vol, report: report, requested: requested, taken: taken };
  }

  function reconfigure(cfg, vol, nextCfg) {
    var before = vol.slice();
    var source = cfg.chambers.map(function () { return 0; });
    var report = evaluate(nextCfg, before, source);
    return { vol: report.vol, report: report };
  }

  function approx(a, b, eps) {
    return isFiniteNum(a) && isFiniteNum(b) && Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps);
  }

  function check(name, ok, detail) {
    return { name: name, ok: !!ok, detail: detail || '' };
  }

  // 题目第 5 条的完整验收序列（纯逻辑重放，UI 的“验收”按钮也走同一组操作）。
  function acceptanceCheck() {
    var cfg = acceptanceConfig();
    var vol = emptyVolumes(cfg);
    var checks = [];
    var trace = [];

    var r1 = addWater(cfg, vol, 0, 9);
    vol = r1.vol;
    var lv1 = levelsOf(cfg, vol);
    checks.push(check('底孔相通、共加 9：窄室（宽1）水面 = 3 格', approx(lv1[0], 3),
      '实测 ' + fmt(lv1[0], 3) + ' 格，体积 ' + fmt(vol[0]) + ' / 总宽 3'));
    checks.push(check('宽室（宽2）水面同样 = 3 格', approx(lv1[1], 3),
      '实测 ' + fmt(lv1[1], 3) + ' 格，体积 ' + fmt(vol[1]) + '（= 2×3）'));
    checks.push(check('加水中转移发生在 隔板①底孔（1室→2室，净 6 单位）',
      r1.report.flows.some(function (f) { return f.edge === 0 && f.dir === 1 && approx(f.amount, 6, 1e-6); }),
      r1.report.flows.map(flowText).join('；') || '无转移'));
    trace.push({ step: '向 1 室加水 9', vol: vol.slice(), levels: lv1.slice(), report: r1.report });

    var cfg2 = cloneConfig(cfg);
    cfg2.edges[0].kind = 'wall'; // 关闭底孔 = 切成完全隔开
    var r2 = reconfigure(cfg2, vol, cfg2);
    vol = r2.vol;
    checks.push(check('关闭底孔后两室保留各自水量 3 / 6',
      approx(vol[0], 3) && approx(vol[1], 6),
      '实测体积 ' + fmt(vol[0]) + ' / ' + fmt(vol[1])));
    trace.push({ step: '关闭隔板①底孔', vol: vol.slice(), levels: levelsOf(cfg2, vol).slice(), report: r2.report });

    var r3 = removeWater(cfg2, vol, 0, 1);
    vol = r3.vol;
    var lv3 = levelsOf(cfg2, vol);
    checks.push(check('从窄室取 1 后：窄室水面 = 2 格（体积 2）', approx(lv3[0], 2) && approx(vol[0], 2),
      '实测 ' + fmt(lv3[0], 3) + ' 格 / 体积 ' + fmt(vol[0])));
    checks.push(check('宽室不受影响，水面仍是 3 格（体积 6）', approx(lv3[1], 3) && approx(vol[1], 6),
      '实测 ' + fmt(lv3[1], 3) + ' 格 / 体积 ' + fmt(vol[1])));
    trace.push({ step: '从窄室（1室）取水 1', vol: vol.slice(), levels: lv3.slice(), report: r3.report });

    // 追加验证需求 3：重新打开底孔，用两边留下的 2 与 6 一起求平衡 → 8/3。
    var cfg3 = cloneConfig(cfg2);
    cfg3.edges[0].kind = 'hole';
    var r4 = reconfigure(cfg3, vol, cfg3);
    vol = r4.vol;
    var lv4 = levelsOf(cfg3, vol);
    checks.push(check('重新打开底孔：按留存水量 2+6=8 重新等高到 8/3 ≈ 2.67 格',
      approx(lv4[0], 8 / 3, 1e-6) && approx(lv4[1], 8 / 3, 1e-6),
      '实测水面 ' + fmt(lv4[0], 3) + ' / ' + fmt(lv4[1], 3) + ' 格；宽→窄净转移 ' +
      fmt((r4.report.flows[0] || {}).amount || 0) + ' 单位'));

    return {
      name: '题 5 验收序列',
      passed: checks.every(function (c) { return c.ok; }),
      checks: checks,
      trace: trace.concat([{ step: '重新打开底孔（追加）', vol: vol.slice(), levels: lv4.slice(), report: r4.report }])
    };
  }

  function flowText(f) {
    return '隔板' + (f.edge + 1) + ' 净转移 ' + fmt(f.amount) +
      (f.dir > 0 ? '（' + (f.edge + 1) + '室→' + (f.edge + 2) + '室）' : '（' + (f.edge + 2) + '室→' + (f.edge + 1) + '室）');
  }

  // 内置规则自检：固定场景 + 确定性随机模糊（与 test/solver.test.js 同源断言）。
  function selfCheck() {
    var groups = [];
    var acc = acceptanceCheck();
    groups.push(acc);

    var extra = [];

    // 底连通组件等高、宽室多分：宽 [1,2,1]，从最右室加 12 → 全高 3。
    (function () {
      var cfg = { chambers: [{ w: 1, hmax: 10 }, { w: 2, hmax: 10 }, { w: 1, hmax: 10 }],
        edges: [{ kind: 'hole' }, { kind: 'hole' }] };
      var r = addWater(cfg, emptyVolumes(cfg), 2, 12);
      var lv = levelsOf(cfg, r.vol);
      extra.push(check('三室底孔相连加 12：水面均为 3 格（体积 3/6/3）',
        approx(lv[0], 3) && approx(lv[1], 3) && approx(lv[2], 3) &&
        approx(r.vol[0], 3) && approx(r.vol[1], 6) && approx(r.vol[2], 3),
        '水位 ' + lv.map(function (x) { return fmt(x); }).join('/') + '，体积 ' + r.vol.map(function (x) { return fmt(x); }).join('/')));
    })();

    // 溢流“降到堰线即停”：[1,2]，溢流 c=2，向窄室加 3 → 窄室 2 格、宽室 0.5 格，溢流 1。
    (function () {
      var cfg = { chambers: [{ w: 1, hmax: 10 }, { w: 2, hmax: 10 }],
        edges: [{ kind: 'overflow', crest: 2 }] };
      var r = addWater(cfg, emptyVolumes(cfg), 0, 3);
      var lv = levelsOf(cfg, r.vol);
      extra.push(check('溢流 c=2 加 3：原室停在 2 格，邻室 0.5 格，溢出 1',
        approx(lv[0], 2) && approx(lv[1], 0.5) && approx(r.report.overflowTotal, 1, 1e-6),
        '水位 ' + fmt(lv[0]) + '/' + fmt(lv[1]) + '，溢流合计 ' + fmt(r.report.overflowTotal)));
    })();

    // 溢流后总量足够时两侧等高越过堰线：[1,1] c=2 加 5 → 均 2.5。
    (function () {
      var cfg = { chambers: [{ w: 1, hmax: 10 }, { w: 1, hmax: 10 }],
        edges: [{ kind: 'overflow', crest: 2 }] };
      var r = addWater(cfg, emptyVolumes(cfg), 0, 5);
      var lv = levelsOf(cfg, r.vol);
      extra.push(check('溢流 c=2 加 5（总量过堰）：两侧等高 2.5 格',
        approx(lv[0], 2.5) && approx(lv[1], 2.5),
        '水位 ' + fmt(lv[0]) + '/' + fmt(lv[1])));
    })();

    // 切隔板保留水量、重开再平衡（需求 3）。
    (function () {
      var cfg = acceptanceConfig();
      var r1 = addWater(cfg, emptyVolumes(cfg), 0, 9);
      var cfgW = cloneConfig(cfg); cfgW.edges[0].kind = 'wall';
      var r2 = reconfigure(cfgW, r1.vol, cfgW);
      var r3 = removeWater(cfgW, r2.vol, 0, 1);
      var cfgH = cloneConfig(cfgW); cfgH.edges[0].kind = 'hole';
      var r4 = reconfigure(cfgH, r3.vol, cfgH);
      var lv = levelsOf(cfgH, r4.vol);
      extra.push(check('关孔留存 2/6、重开后按 8 总量等高 8/3',
        approx(r3.vol[0], 2) && approx(r3.vol[1], 6) &&
        approx(lv[0], 8 / 3) && approx(lv[1], 8 / 3) && r4.report.conserved,
        '重开后体积 ' + r4.vol.map(function (x) { return fmt(x, 3); }).join('/')));
    })();

    // 取水后底连通重新平衡。
    (function () {
      var cfg = acceptanceConfig();
      var r1 = addWater(cfg, emptyVolumes(cfg), 0, 9); // [3,6] h=3
      var r2 = removeWater(cfg, r1.vol, 0, 1);         // 从窄室取 1 后整体重平衡
      var lv = levelsOf(cfg, r2.vol);
      extra.push(check('底孔开着从窄室取 1：总量 8，两室等高 8/3',
        approx(r2.report.sourceTotal, -1) && approx(lv[0], 8 / 3) && approx(lv[1], 8 / 3) &&
        r2.report.conserved,
        '水位 ' + fmt(lv[0], 3) + '/' + fmt(lv[1], 3) + '，守恒核对 ' + (r2.report.conserved ? '通过' : '失败')));
    })();

    // 超最大刻度从室顶排出并记账。
    (function () {
      var cfg = { chambers: [{ w: 1, hmax: 2 }, { w: 1, hmax: 10 }],
        edges: [{ kind: 'wall' }] };
      var r = addWater(cfg, emptyVolumes(cfg), 0, 5);
      extra.push(check('超过最大刻度：1 室停在 2 格、顶部排出 3',
        approx(r.vol[0], 2) && approx(r.report.topTotal, 3) && r.report.conserved,
        '1 室体积 ' + fmt(r.vol[0]) + '，顶部排出 ' + fmt(r.report.topTotal)));
    })();

    groups.push({ name: '边界与守恒场景', passed: extra.every(function (c) { return c.ok; }), checks: extra });

    // 确定性随机模糊：随机装置 + 随机操作序列，始终满足守恒与连通等高不变量。
    var fuzz = fuzzChecks();
    groups.push(fuzz);

    var allChecks = groups.reduce(function (arr, g) { return arr.concat(g.checks); }, []);
    return {
      groups: groups,
      passed: allChecks.every(function (c) { return c.ok; }),
      total: allChecks.length,
      passedCount: allChecks.filter(function (c) { return c.ok; }).length
    };
  }

  // 可复现的伪随机数（mulberry32）。
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fuzzChecks() {
    var rand = rng(20261203);
    var checks = [];
    var failures = [];
    var ops = 0;
    for (var trial = 0; trial < 120; trial++) {
      var n = 2 + Math.floor(rand() * 4); // 2..5 室
      var cfg = { chambers: [], edges: [] };
      for (var i = 0; i < n; i++) {
        cfg.chambers.push({ w: 1 + Math.floor(rand() * 4), hmax: 6 + Math.floor(rand() * 8) });
      }
      for (var e = 0; e < n - 1; e++) {
        var roll = rand();
        if (roll < 0.4) cfg.edges.push({ kind: 'hole' });
        else if (roll < 0.75) cfg.edges.push({ kind: 'overflow', crest: 1 + Math.floor(rand() * 6) });
        else cfg.edges.push({ kind: 'wall' });
      }
      var vol = cfg.chambers.map(function (c) { return rand() * c.w * c.hmax * 0.8; });

      for (var step = 0; step < 24; step++) {
        ops++;
        var action = Math.floor(rand() * 4);
        if (action === 0) {
          var ai = Math.floor(rand() * n);
          var ar = addWater(cfg, vol, ai, 0.5 + rand() * 8);
          vol = ar.vol;
          if (!ar.report.conserved) failures.push('trial' + trial + ' step' + step + ' 加水不守恒 err=' + ar.report.conservationError);
        } else if (action === 1) {
          var ri = Math.floor(rand() * n);
          var rr = removeWater(cfg, vol, ri, rand() * 5);
          vol = rr.vol;
          if (!rr.report.conserved) failures.push('trial' + trial + ' step' + step + ' 取水不守恒 err=' + rr.report.conservationError);
        } else if (action === 2) {
          var ee = Math.floor(rand() * (n - 1));
          var kinds = ['hole', 'overflow', 'wall'];
          cfg.edges[ee] = { kind: kinds[Math.floor(rand() * 3)], crest: 1 + Math.floor(rand() * 6) };
          var rc = reconfigure(cfg, vol, cfg);
          vol = rc.vol;
          if (!rc.report.conserved) failures.push('trial' + trial + ' step' + step + ' 换隔板不守恒 err=' + rc.report.conservationError);
        } else {
          // 直接求解当前状态，检查不变量。
          var rs = solve(cfg, vol);
          vol = rs.vol;
          if (!rs.converged) failures.push('trial' + trial + ' step' + step + ' 未收敛');
          for (var ci = 0; ci < n; ci++) {
            if (vol[ci] < -1e-8) failures.push('负体积');
            if (vol[ci] / cfg.chambers[ci].w > cfg.chambers[ci].hmax + 1e-5) {
              failures.push('超最大刻度: 室' + ci + ' h=' + (vol[ci] / cfg.chambers[ci].w));
            }
          }
          // 底孔组件内水位一致（未触发室顶排出时）。
          for (var he = 0; he < n - 1; he++) {
            if (cfg.edges[he].kind === 'hole') {
              var hl = vol[he] / cfg.chambers[he].w;
              var hr = vol[he + 1] / cfg.chambers[he + 1].w;
              if (Math.abs(hl - hr) > 1e-5) failures.push('底孔两侧不等高 e=' + he + ' ' + hl + '/' + hr);
            }
          }
        }
      }
    }
    checks.push(check('随机模糊：120 套装置 × 24 步操作（共 ' + ops + ' 步）守恒/等高/上限不变量全部成立',
      failures.length === 0,
      failures.length ? failures.slice(0, 3).join('；') : '无失败'));
    return { name: '随机模糊测试', passed: failures.length === 0, checks: checks };
  }

  return {
    KIND_LABELS: KIND_LABELS,
    fmt: fmt,
    cloneConfig: cloneConfig,
    defaultConfig: defaultConfig,
    acceptanceConfig: acceptanceConfig,
    emptyVolumes: emptyVolumes,
    totalVolume: totalVolume,
    levelsOf: levelsOf,
    solve: solve,
    evaluate: evaluate,
    addWater: addWater,
    removeWater: removeWater,
    reconfigure: reconfigure,
    acceptanceCheck: acceptanceCheck,
    selfCheck: selfCheck
  };
});
