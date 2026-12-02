/*!
 * 年轮对照片 · 核查引擎（纯逻辑，无 DOM 依赖）
 * 浏览器挂到 window.RingEngine；Node 下 module.exports，供 test/ 使用。
 *
 * 模型：
 *  - state.center            样片髓心（圆图 SVG 坐标）
 *  - state.lines[]           穿过中心的量线（angle 为“正向臂”的屏幕角，度，y 向下）
 *  - 每条量线有两个反向臂 side=1 / side=-1；armId = `${lineId}#${side}`
 *  - readings[]              臂上的读数：kind=ring(圈读数) | missing(缺线/缺圈标记) | range(范围)
 *  - links[]                 跨臂配对（人工连线）：status=candidate(未判定/候选) | confirmed(已确认)
 *  - 基准臂 referenceArmId   计数完整的线（示例为甲正向），其圈序即全局第 1..N 圈槽位
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RingEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var RING_COLORS_LIGHT = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#6250d6', '#e87ba4', '#008300', '#e34948'];
  var RING_COLORS_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500', '#9085e9', '#d55181', '#2fae2f', '#e66767'];
  var CONFLICT_COLOR = '#d92d20';
  var CANDIDATE_AMBER = '#b07a1f';
  var UNASSIGNED_GRAY = '#7c766a';
  var ALIGN_GAP_COST = 6; // 序列对齐时“留空/缺圈”的半径代价（mm）

  function uid(prefix) {
    return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function normAngle(deg) {
    deg = Number(deg) || 0;
    deg %= 360;
    if (deg < 0) deg += 360;
    return Math.round(deg * 10) / 10;
  }

  function armId(lineId, side) { return lineId + '#' + side; }

  function parseArmId(id) {
    var parts = String(id).split('#');
    return { lineId: parts[0], side: Number(parts[1]) || 1 };
  }

  /** 屏幕坐标系（y 向下）下角度对应的单位方向 */
  function armDir(angleDeg) {
    var a = normAngle(angleDeg) * Math.PI / 180;
    return { x: Math.cos(a), y: Math.sin(a) };
  }

  function getLine(state, lineId) {
    return state.lines.filter(function (l) { return l.id === lineId; })[0] || null;
  }

  function getReading(state, readingId) {
    return state.readings.filter(function (r) { return r.id === readingId; })[0] || null;
  }

  function getLink(state, linkId) {
    return state.links.filter(function (l) { return l.id === linkId; })[0] || null;
  }

  function getArm(state, armIdStr) {
    var p = parseArmId(armIdStr);
    var line = getLine(state, p.lineId);
    if (!line) return null;
    var angle = normAngle(line.angle + (p.side < 0 ? 180 : 0));
    return { id: armIdStr, lineId: line.id, line: line, side: p.side, angle: angle, dir: armDir(angle) };
  }

  /** 一条量线的两个臂，正向在前 */
  function armsOfLine(state, lineId) {
    return [getArm(state, armId(lineId, 1)), getArm(state, armId(lineId, -1))].filter(Boolean);
  }

  function allArms(state) {
    var out = [];
    state.lines.forEach(function (l) {
      out.push(getArm(state, armId(l.id, 1)));
      out.push(getArm(state, armId(l.id, -1)));
    });
    return out.filter(Boolean);
  }

  function armIdOfReading(r) { return armId(r.lineId, r.side); }

  /** 读数用于排序/比对的内侧半径；范围取内端 */
  function innerR(r) {
    if (!r) return 0;
    if (r.kind === 'range') return Number(r.r0) || 0;
    return Number(r.r) || 0;
  }
  function midR(r) {
    if (!r) return 0;
    if (r.kind === 'range') return ((Number(r.r0) || 0) + (Number(r.r1) || 0)) / 2;
    return Number(r.r) || 0;
  }
  function outerR(r) {
    if (!r) return 0;
    if (r.kind === 'range') return Number(r.r1) || Number(r.r0) || 0;
    return Number(r.r) || 0;
  }

  function compareReadingOrder(a, b) {
    var d = innerR(a) - innerR(b);
    if (d !== 0) return d;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  function readingsOnArm(state, armIdStr) {
    var p = parseArmId(armIdStr);
    return state.readings
      .filter(function (r) { return r.lineId === p.lineId && r.side === p.side; })
      .sort(compareReadingOrder);
  }

  function ringReadingsOnArm(state, armIdStr) {
    return readingsOnArm(state, armIdStr).filter(function (r) { return r.kind !== 'missing'; });
  }

  function referenceArm(state) {
    if (state.referenceArmId && getArm(state, state.referenceArmId)) {
      return getArm(state, state.referenceArmId);
    }
    // 退化为圈读数最多的臂
    var best = null, bestN = -1;
    allArms(state).forEach(function (a) {
      var n = ringReadingsOnArm(state, a.id).length;
      if (n > bestN) { bestN = n; best = a; }
    });
    return best;
  }

  /** 基准臂上的圈槽位：第 k 个圈读数即全局第 k 圈（从中心向外，编号不随缺圈移动） */
  function refSlots(state) {
    var arm = referenceArm(state);
    if (!arm) return [];
    return ringReadingsOnArm(state, arm.id).map(function (r, i) {
      return { ringNo: i + 1, reading: r, armId: arm.id };
    });
  }

  function ringColor(ringNo, theme) {
    var palette = theme === 'dark' ? RING_COLORS_DARK : RING_COLORS_LIGHT;
    if (!ringNo || ringNo < 1) return UNASSIGNED_GRAY;
    return palette[(ringNo - 1) % palette.length];
  }

  /** 读数在圆图/横排图中的像素坐标（圆图 SVG 坐标系） */
  function readingXY(state, r) {
    var arm = getArm(state, armIdOfReading(r));
    var px = midR(r) * state.sample.pxPerMm;
    return {
      x: state.center.x + arm.dir.x * px,
      y: state.center.y + arm.dir.y * px,
      angle: arm.angle,
      rMm: midR(r)
    };
  }

  function radiusXY(state, armIdStr, rMm) {
    var arm = getArm(state, armIdStr);
    var px = rMm * state.sample.pxPerMm;
    return { x: state.center.x + arm.dir.x * px, y: state.center.y + arm.dir.y * px };
  }

  /** 把屏幕（SVG 单位）点投影到某臂射线上，返回沿方向的毫米距离 */
  function projectToArm(state, armIdStr, x, y) {
    var arm = getArm(state, armIdStr);
    var vx = x - state.center.x, vy = y - state.center.y;
    var tPx = vx * arm.dir.x + vy * arm.dir.y;
    return { rMm: clamp(tPx / state.sample.pxPerMm, 0.5, state.sample.radiusMm + 6), tPx: tPx };
  }

  /* ---------------- 样片轮廓（确定性不规则木纹边） ---------------- */

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleOutlinePoints(state, count) {
    count = count || 84;
    var R = state.sample.radiusMm * state.sample.pxPerMm;
    var seed = state.sample.seed || 1;
    var irr = state.sample.irregularity == null ? 0.05 : state.sample.irregularity;
    var rand = mulberry32(seed);
    var p1 = rand() * Math.PI * 2, p2 = rand() * Math.PI * 2;
    var pts = [];
    for (var i = 0; i < count; i++) {
      var ang = (i / count) * Math.PI * 2;
      var noise = Math.sin(ang * 3 + p1) * 0.55 + Math.sin(ang * 7 + p2) * 0.3 + (rand() - 0.5) * 0.5;
      var rr = R * (1 + irr * noise);
      pts.push({ x: state.center.x + Math.cos(ang) * rr, y: state.center.y + Math.sin(ang) * rr });
    }
    return pts;
  }

  /** 闭合平滑路径（二次曲线过中点） */
  function smoothClosedPath(pts) {
    if (!pts.length) return '';
    var n = pts.length;
    var d = 'M ' + ((pts[0].x + pts[n - 1].x) / 2).toFixed(1) + ' ' + ((pts[0].y + pts[n - 1].y) / 2).toFixed(1);
    for (var i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      var mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      d += ' Q ' + p.x.toFixed(1) + ' ' + p.y.toFixed(1) + ' ' + mx.toFixed(1) + ' ' + my.toFixed(1);
    }
    return d + ' Z';
  }

  /**
   * 跨读数的“沿圈弧线”路径：以髓心为极坐标原点，在两角间插值角度、半径线性过渡，
   * 让连线近似沿同一圈生长，而不是穿过中心的直线。
   */
  function ringArcPath(state, r1, r2, segments) {
    var p1 = readingXY(state, r1), p2 = readingXY(state, r2);
    var a1 = Math.atan2(p1.y - state.center.y, p1.x - state.center.x);
    var a2 = Math.atan2(p2.y - state.center.y, p2.x - state.center.x);
    var R1 = Math.hypot(p1.x - state.center.x, p1.y - state.center.y);
    var R2 = Math.hypot(p2.x - state.center.x, p2.y - state.center.y);
    // 取较短角差
    var da = a2 - a1;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    var n = segments || 26;
    var d = '';
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var a = a1 + da * t;
      var rr = R1 + (R2 - R1) * t;
      var x = state.center.x + Math.cos(a) * rr;
      var y = state.center.y + Math.sin(a) * rr;
      d += (i === 0 ? 'M ' : ' L ') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    return d;
  }

  /* ---------------- 人工圈号映射（连线并查集 + 缺线人工编号） ---------------- */

  function unionFind(ids) {
    var parent = {};
    ids.forEach(function (id) { parent[id] = id; });
    function find(x) {
      if (parent[x] == null) { parent[x] = x; return x; }
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    }
    function union(a, b) {
      var ra = find(a), rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    }
    return { parent: parent, find: find, union: union };
  }

  /**
   * 返回 readingId -> { ringNo, basis } 的人工圈号表。
   * 依据：所有人工连线（含候选）的并查集分量；分量含基准臂读数则取其槽位号；
   * missing 读数的 expectRing 为人工“标缺”圈号。未判定读数不在表中（ringNo=null）。
   */
  function computeRingMap(state) {
    var uf = unionFind(state.readings.map(function (r) { return r.id; }));
    state.links.forEach(function (l) {
      if (getReading(state, l.a) && getReading(state, l.b)) uf.union(l.a, l.b);
    });
    var slots = refSlots(state);
    var slotByReading = {};
    slots.forEach(function (s) { slotByReading[s.reading.id] = s.ringNo; });

    var ringMap = {};
    // 按分量归圈
    var compRing = {};
    state.readings.forEach(function (r) {
      var root = uf.find(r.id);
      if (slotByReading[r.id] != null) {
        if (compRing[root] != null && compRing[root] !== slotByReading[r.id]) {
          compRing[root] = { conflict: true, ringNo: slotByReading[r.id] };
        } else {
          compRing[root] = slotByReading[r.id];
        }
      }
    });
    state.readings.forEach(function (r) {
      var root = uf.find(r.id);
      var cr = compRing[root];
      if (typeof cr === 'number') ringMap[r.id] = { ringNo: cr, basis: 'link' };
      else if (cr && cr.conflict) ringMap[r.id] = { ringNo: cr.ringNo, basis: 'link-conflict' };
    });
    // 人工标缺
    state.readings.forEach(function (r) {
      if (r.kind === 'missing' && r.expectRing && ringMap[r.id] == null) {
        ringMap[r.id] = { ringNo: Number(r.expectRing), basis: 'tag' };
      }
    });
    return ringMap;
  }

  function ringNoOf(state, readingId) {
    var m = computeRingMap(state)[readingId];
    return m ? m.ringNo : null;
  }

  /* ---------------- 圈序冲突检测（交叉配对） ---------------- */

  function linkEndpoints(state, l) {
    var a = getReading(state, l.a), b = getReading(state, l.b);
    if (!a || !b) return null;
    return { a: a, b: b, armA: armIdOfReading(a), armB: armIdOfReading(b) };
  }

  /**
   * 直接交叉：两条配对连接同一对臂，但在内-外顺序上相反。
   * 返回 [{linkIds, armIds, readingIds, kind:'crossing', reason}]
   */
  function findCrossingConflicts(state) {
    var out = [];
    var links = state.links.map(function (l) { return { l: l, e: linkEndpoints(state, l) }; }).filter(function (x) { return x.e; });
    for (var i = 0; i < links.length; i++) {
      for (var j = i + 1; j < links.length; j++) {
        var E1 = links[i].e, E2 = links[j].e;
        var l1 = links[i].l, l2 = links[j].l;
        // 找共同的一对臂：每条连线在这两个臂上各有一个端点
        var arms1 = [E1.armA, E1.armB], arms2 = [E2.armA, E2.armB];
        var shared = arms1.filter(function (a) { return arms2.indexOf(a) >= 0; });
        if (shared.length < 2) continue;
        var armX = shared[0], armY = shared[1];
        var e1x = E1.armA === armX ? E1.a : E1.b;
        var e1y = E1.armA === armY ? E1.a : E1.b;
        var e2x = E2.armA === armX ? E2.a : E2.b;
        var e2y = E2.armA === armY ? E2.a : E2.b;
        if (e1x.id === e2x.id || e1y.id === e2y.id) continue; // 共用端点=同一圈，不算交叉
        var ox = Math.sign(midR(e1x) - midR(e2x));
        var oy = Math.sign(midR(e1y) - midR(e2y));
        if (ox !== 0 && oy !== 0 && ox === -oy) {
          out.push({
            kind: 'crossing',
            linkIds: [l1.id, l2.id],
            linkStatus: [l1.status, l2.status],
            armIds: [armX, armY],
            readingIds: [e1x.id, e2x.id, e1y.id, e2y.id],
            reason: '两条配对在 ' + armLabel(state, armX) + ' 与 ' + armLabel(state, armY) +
              ' 上的内-外顺序相反，不可能同时对应同一套圈序'
          });
        }
      }
    }
    return out;
  }

  /**
   * 分量级圈序矛盾：仅用 confirmed 连线做并查集得到圈轨，
   * 若两条圈轨在两条臂上的先后顺序相反，则报告涉及的已确认配对。
   */
  function findTrackContradictions(state) {
    var confirmed = state.links.filter(function (l) { return l.status === 'confirmed'; });
    var uf = unionFind(state.readings.map(function (r) { return r.id; }));
    confirmed.forEach(function (l) {
      if (getReading(state, l.a) && getReading(state, l.b)) uf.union(l.a, l.b);
    });
    var tracks = {}; // root -> {readings:[], linkIds:set}
    state.readings.forEach(function (r) {
      var root = uf.find(r.id);
      if (!tracks[root]) tracks[root] = { readings: [], linkIds: {} };
      tracks[root].readings.push(r);
    });
    confirmed.forEach(function (l) {
      var root = uf.find(l.a);
      if (tracks[root]) tracks[root].linkIds[l.id] = true;
    });
    var roots = Object.keys(tracks);
    var out = [];
    for (var i = 0; i < roots.length; i++) {
      for (var j = i + 1; j < roots.length; j++) {
        var T = tracks[roots[i]], U = tracks[roots[j]];
        // 每条臂上两轨各取一个读数
        var byArmT = {}, byArmU = {};
        T.readings.forEach(function (r) { byArmT[armIdOfReading(r)] = r; });
        U.readings.forEach(function (r) { byArmU[armIdOfReading(r)] = r; });
        var commonArms = Object.keys(byArmT).filter(function (a) { return byArmU[a]; });
        var orderSigns = {};
        commonArms.forEach(function (a) {
          orderSigns[a] = Math.sign(midR(byArmT[a]) - midR(byArmU[a]));
        });
        var arms = Object.keys(orderSigns).filter(function (a) { return orderSigns[a] !== 0; });
        for (var k = 1; k < arms.length; k++) {
          if (orderSigns[arms[0]] === -orderSigns[arms[k]]) {
            var linkIds = {};
            Object.keys(T.linkIds).forEach(function (id) { linkIds[id] = true; });
            Object.keys(U.linkIds).forEach(function (id) { linkIds[id] = true; });
            out.push({
              kind: 'track-order',
              linkIds: Object.keys(linkIds),
              armIds: [arms[0], arms[k]],
              reason: '已确认圈轨在 ' + armLabel(state, arms[0]) + ' 与 ' + armLabel(state, arms[k]) + ' 上的内外次序矛盾'
            });
          }
        }
      }
    }
    return out;
  }

  function allConflicts(state) {
    var direct = findCrossingConflicts(state);
    var track = findTrackContradictions(state);
    return direct.concat(track);
  }

  function isLinkConflicted(state, linkId, conflicts) {
    var cs = conflicts || allConflicts(state);
    return cs.some(function (c) { return c.linkIds.indexOf(linkId) >= 0; });
  }

  /* ---------------- 合理对应推算（需求 3 / 5 的核心） ---------------- */

  /**
   * 给定待判定读数 x 与对照臂 targetArmId：
   *  - 已确认配对作为硬锚点（同两臂之间的 confirmed links 强制保留）
   *  - 顺序约束：x 与每个锚点在两条臂上的相对内外必须一致
   *  - 半径容差：|r_x - r_t| <= tolMm
   * 返回每个目标读数是否“合理对应”，以及合理选项总数。
   */
  function enumerateOptions(state, readingId, targetArmId, tolMm) {
    var x = getReading(state, readingId);
    var targetArm = getArm(state, targetArmId);
    if (!x || !targetArm) return null;
    var xArm = armIdOfReading(x);
    if (tolMm == null) tolMm = state.settings && state.settings.tolMm != null ? state.settings.tolMm : 10;

    var targets = ringReadingsOnArm(state, targetArmId);
    var slotIndex = {};
    refSlots(state).forEach(function (s) {
      if (s.armId === targetArmId) slotIndex[s.reading.id] = s.ringNo;
    });

    // 两臂之间的已确认硬锚点
    var forced = [];
    state.links.forEach(function (l) {
      if (l.status !== 'confirmed') return;
      var e = linkEndpoints(state, l);
      if (!e) return;
      var pair = null;
      if (e.armA === xArm && e.armB === targetArmId) pair = { xSide: e.a, tSide: e.b, linkId: l.id };
      else if (e.armB === xArm && e.armA === targetArmId) pair = { xSide: e.b, tSide: e.a, linkId: l.id };
      if (pair) forced.push(pair);
    });

    var options = targets.map(function (t) {
      var delta = Math.abs(midR(x) - midR(t));
      var radiusOk = delta <= tolMm + 1e-9;
      var orderOk = true;
      var orderReasons = [];
      var forcedToThis = false;
      forced.forEach(function (f) {
        if (f.tSide.id === t.id) forcedToThis = true;
        if (f.xSide.id === x.id) {
          if (t.id !== f.tSide.id) { orderOk = false; orderReasons.push('该读数已由确认配对锁定到另一目标'); }
          return;
        }
        var xBefore = midR(x) < midR(f.xSide);
        var tBefore = midR(t) < midR(f.tSide);
        if (xBefore !== tBefore) {
          orderOk = false;
          orderReasons.push('与已确认锚点 ' + linkLabel(state, f.linkId) + ' 的圈序交叉');
        }
      });
      var existingLinks = state.links.filter(function (l) { return l.a === t.id || l.b === t.id; });
      return {
        target: t,
        ringNo: slotIndex[t.id] != null ? slotIndex[t.id] : ringNoOf(state, t.id),
        delta: Math.round(delta * 10) / 10,
        radiusOk: radiusOk,
        orderOk: orderOk,
        forcedToThis: forcedToThis,
        orderReasons: orderReasons,
        existingLinks: existingLinks,
        feasible: radiusOk && orderOk && !forcedToThis
      };
    });

    return {
      x: x,
      xArm: xArm,
      targetArm: targetArm,
      tolMm: tolMm,
      forced: forced,
      options: options,
      feasible: options.filter(function (o) { return o.feasible; })
    };
  }

  /* ---------------- 最优单调对齐（DP，用于“当前最优排布”与变化签名） ---------------- */

  function dpAlignSegments(A, B, gapCost) {
    var la = A.length, lb = B.length;
    var dp = [], back = [];
    for (var i = 0; i <= la; i++) { dp.push(new Array(lb + 1).fill(0)); back.push(new Array(lb + 1).fill(0)); }
    for (i = la - 1; i >= 0; i--) dp[i][lb] = dp[i + 1][lb] + gapCost;
    for (var j = lb - 1; j >= 0; j--) dp[la][j] = dp[la][j + 1] + gapCost;
    for (i = la - 1; i >= 0; i--) {
      for (j = lb - 1; j >= 0; j--) {
        var matchCost = Math.abs(midR(A[i]) - midR(B[j]));
        var best = dp[i + 1][j + 1] + matchCost;
        var choice = 'match';
        var vGapA = dp[i + 1][j] + gapCost;
        if (vGapA < best) { best = vGapA; choice = 'gapA'; }
        var vGapB = dp[i][j + 1] + gapCost;
        if (vGapB < best) { best = vGapB; choice = 'gapB'; }
        dp[i][j] = best; back[i][j] = choice;
      }
    }
    var matches = [], gapsA = [], gapsB = [];
    i = 0; j = 0;
    while (i < la && j < lb) {
      var c = back[i][j];
      if (c === 'match') { matches.push({ a: A[i], b: B[j], cost: Math.abs(midR(A[i]) - midR(B[j])) }); i++; j++; }
      else if (c === 'gapA') { gapsA.push(A[i]); i++; }
      else { gapsB.push(B[j]); j++; }
    }
    while (i < la) { gapsA.push(A[i++]); }
    while (j < lb) { gapsB.push(B[j++]); }
    return { matches: matches, gapsA: gapsA, gapsB: gapsB, cost: dp[0][0] };
  }

  /**
   * 把 armId 臂的圈读数对齐到基准臂槽位；confirmed 跨臂配对作为强制匹配。
   * 返回 mapping: readingId -> {ringNo, targetId, forced, cost} 与 slotFilled: ringNo->readingId|null
   */
  function bestAlignment(state, armId, refArmId) {
    refArmId = refArmId || (referenceArm(state) && referenceArm(state).id);
    var A = ringReadingsOnArm(state, armId);
    var B = ringReadingsOnArm(state, refArmId);
    var slotNo = {};
    B.forEach(function (r, i) { slotNo[r.id] = i + 1; });

    // 收集两臂间 confirmed 强制对
    var forcedPairs = [];
    state.links.forEach(function (l) {
      if (l.status !== 'confirmed') return;
      var e = linkEndpoints(state, l);
      if (!e) return;
      var pa = null, pb = null;
      if (e.armA === armId && e.armB === refArmId) { pa = e.a; pb = e.b; }
      else if (e.armB === armId && e.armA === refArmId) { pa = e.b; pb = e.a; }
      if (pa && pb) forcedPairs.push({ a: pa, b: pb, linkId: l.id });
    });
    // 强制对应若已交叉则放弃强制（冲突由冲突面板报告）
    forcedPairs.sort(function (p, q) { return innerR(p.a) - innerR(q.a); });
    var cleanForced = [];
    for (var k = 0; k < forcedPairs.length; k++) {
      var p = forcedPairs[k];
      var ok = cleanForced.every(function (q) { return innerR(q.b) <= innerR(p.b); });
      if (ok) cleanForced.push(p);
    }

    var mapping = {};
    var slotFilled = {};
    B.forEach(function (r, i) { slotFilled[i + 1] = null; });

    function runSegment(aSlice, bSlice, baseRingNo) {
      var res = dpAlignSegments(aSlice, bSlice, ALIGN_GAP_COST);
      res.matches.forEach(function (m) {
        var rn = slotNo[m.b.id];
        mapping[m.a.id] = { ringNo: rn, targetId: m.b.id, forced: false, cost: Math.round(m.cost * 10) / 10 };
        slotFilled[rn] = m.a.id;
      });
      res.gapsB.forEach(function (b) { /* 基准槽留空=该线缺圈 */ });
      return res;
    }

    if (!cleanForced.length) {
      runSegment(A, B, 0);
    } else {
      var aIdx = new Map(A.map(function (r, i) { return [r.id, i]; }));
      var bIdx = new Map(B.map(function (r, i) { return [r.id, i]; }));
      var aCursor = 0, bCursor = 0;
      cleanForced.forEach(function (f) {
        var ai = aIdx.get(f.a.id), bi = bIdx.get(f.b.id);
        runSegment(A.slice(aCursor, ai), B.slice(bCursor, bi));
        mapping[f.a.id] = { ringNo: slotNo[f.b.id], targetId: f.b.id, forced: true, cost: 0 };
        slotFilled[slotNo[f.b.id]] = f.a.id;
        aCursor = ai + 1; bCursor = bi + 1;
      });
      runSegment(A.slice(aCursor), B.slice(bCursor));
    }
    return { mapping: mapping, slotFilled: slotFilled, refArmId: refArmId };
  }

  /* ---------------- 变化比对（需求 4） ---------------- */

  /** 生成某时刻的“圈-臂对应签名” */
  function correspondenceSignature(state) {
    var ringMap = computeRingMap(state);
    var slots = refSlots(state);
    var armIds = allArms(state).map(function (a) { return a.id; });
    var rings = {};
    slots.forEach(function (s) {
      var row = { ringNo: s.ringNo, refId: s.reading.id, arms: {} };
      armIds.forEach(function (aid) {
        var assigned = readingsOnArm(state, aid).filter(function (r) { return ringMap[r.id] && ringMap[r.id].ringNo === s.ringNo; });
        row.arms[aid] = assigned.length
          ? assigned.map(function (r) {
              return { id: r.id, kind: r.kind, r: Math.round(midR(r) * 100) / 100, expectRing: r.expectRing || null };
            })
          : null;
      });
      rings[s.ringNo] = row;
    });
    return {
      name: state.name || '',
      rings: rings,
      links: state.links.map(function (l) { return { id: l.id, a: l.a, b: l.b, status: l.status }; }),
      readings: state.readings.map(function (r) {
        return { id: r.id, arm: armIdOfReading(r), kind: r.kind, r: Math.round(midR(r) * 100) / 100, expectRing: r.expectRing || null, note: r.note || '' };
      }),
      lines: state.lines.map(function (l) { return { id: l.id, name: l.name, angle: l.angle }; })
    };
  }

  function diffStates(beforeState, afterState) {
    var b = correspondenceSignature(beforeState);
    var a = correspondenceSignature(afterState);
    var ringChanges = [];
    var ringNos = {};
    Object.keys(b.rings).forEach(function (n) { ringNos[n] = true; });
    Object.keys(a.rings).forEach(function (n) { ringNos[n] = true; });
    Object.keys(ringNos).map(Number).sort(function (x, y) { return x - y; }).forEach(function (n) {
      var rb = b.rings[n], ra = a.rings[n];
      if (!rb) { ringChanges.push({ type: 'ring-added', ringNo: n, after: ra }); return; }
      if (!ra) { ringChanges.push({ type: 'ring-removed', ringNo: n, before: rb }); return; }
      var armChanges = [];
      var armIds = {};
      Object.keys(rb.arms).forEach(function (x) { armIds[x] = true; });
      Object.keys(ra.arms).forEach(function (x) { armIds[x] = true; });
      Object.keys(armIds).forEach(function (aid) {
        var x = JSON.stringify(rb.arms[aid] || null);
        var y = JSON.stringify(ra.arms[aid] || null);
        if (x !== y) armChanges.push({ armId: aid, before: rb.arms[aid], after: ra.arms[aid] });
      });
      if (armChanges.length) ringChanges.push({ type: 'ring-changed', ringNo: n, armChanges: armChanges });
    });

    var linkChanges = [];
    var bLinks = {}; b.links.forEach(function (l) { bLinks[l.id] = l; });
    var aLinks = {}; a.links.forEach(function (l) { aLinks[l.id] = l; });
    a.links.forEach(function (l) {
      if (!bLinks[l.id]) linkChanges.push({ type: 'link-added', link: l });
      else if (bLinks[l.id].status !== l.status) linkChanges.push({ type: 'link-status', id: l.id, before: bLinks[l.id].status, after: l.status });
      else if (bLinks[l.id].a !== l.a || bLinks[l.id].b !== l.b) linkChanges.push({ type: 'link-repoint', id: l.id, before: bLinks[l.id], after: l });
    });
    b.links.forEach(function (l) { if (!aLinks[l.id]) linkChanges.push({ type: 'link-removed', link: l }); });

    var readingChanges = [];
    var bR = {}; b.readings.forEach(function (r) { bR[r.id] = r; });
    var aR = {}; a.readings.forEach(function (r) { aR[r.id] = r; });
    a.readings.forEach(function (r) {
      var oldR = bR[r.id];
      if (!oldR) readingChanges.push({ type: 'reading-added', reading: r });
      else if (oldR.kind !== r.kind || oldR.r !== r.r || oldR.expectRing != r.expectRing) {
        readingChanges.push({ type: 'reading-edited', id: r.id, before: oldR, after: r });
      }
    });
    b.readings.forEach(function (r) { if (!aR[r.id]) readingChanges.push({ type: 'reading-removed', reading: r }); });

    var lineChanges = [];
    var bL = {}; b.lines.forEach(function (l) { bL[l.id] = l; });
    var aL = {}; a.lines.forEach(function (l) { aL[l.id] = l; });
    a.lines.forEach(function (l) { if (!bL[l.id]) lineChanges.push({ type: 'line-added', line: l }); });
    b.lines.forEach(function (l) { if (!aL[l.id]) lineChanges.push({ type: 'line-removed', line: l }); });

    return { ringChanges: ringChanges, linkChanges: linkChanges, readingChanges: readingChanges, lineChanges: lineChanges };
  }

  /* ---------------- 标签文案 ---------------- */

  function armLabel(state, armIdStr) {
    var arm = getArm(state, armIdStr);
    if (!arm) return armIdStr;
    var sideText = arm.side > 0 ? '正向' : '反向';
    var dirHint = arm.side > 0 ? '向外' : '对侧';
    return arm.line.name + '·' + sideText + '(' + Math.round(arm.angle) + '°' + (arm.side < 0 ? '·' + dirHint : '') + ')';
  }

  function readingLabel(state, r) {
    if (!r) return '（已删除读数）';
    var ringNo = ringNoOf(state, r.id);
    var kindText = r.kind === 'missing' ? '缺' : r.kind === 'range' ? '范围' : '笔';
    var dist = r.kind === 'range' ? r.r0 + '–' + r.r1 + 'mm' : r.r + 'mm';
    var ringText = r.kind === 'missing' && r.expectRing ? '缺' + r.expectRing : ringNo ? '第' + ringNo + '圈' : '未判定';
    return armLabel(state, armIdOfReading(r)) + ' · ' + ringText + ' · ' + kindText + ' ' + dist;
  }

  function linkLabel(state, linkId) {
    var l = getLink(state, linkId);
    if (!l) return linkId;
    var a = getReading(state, l.a), b = getReading(state, l.b);
    return readingShort(state, a) + ' ↔ ' + readingShort(state, b);
  }

  function readingShort(state, r) {
    if (!r) return '?';
    var tag;
    if (r.kind === 'missing') {
      var missNo = r.expectRing || ringNoOf(state, r.id);
      tag = '缺' + (missNo || '?');
    } else {
      var no = ringNoOf(state, r.id);
      tag = no ? String(no) : '?';
    }
    return (getLine(state, r.lineId) ? getLine(state, r.lineId).name : '?') + tag;
  }

  /* ---------------- 示例数据（严格对应需求 5） ---------------- */

  function baseSample() {
    return {
      version: 1,
      name: '示例 · 甲乙两线年轮核查',
      createdAt: new Date().toISOString(),
      center: { x: 450, y: 360 },
      canvas: { width: 900, height: 720 },
      sample: { radiusMm: 46, pxPerMm: 6.0, seed: 46866, irregularity: 0.05 },
      referenceArmId: 'L-jia#1',
      settings: { tolMm: 10, theme: 'light' },
      lines: [
        { id: 'L-jia', name: '甲', angle: 270 },
        { id: 'L-yi', name: '乙', angle: 332 },
        { id: 'L-bing', name: '丙', angle: 192 }
      ],
      readings: [
        // 线甲正向（朝上）：完整第 1、2、3 圈
        { id: 'r-j1', lineId: 'L-jia', side: 1, kind: 'ring', r: 12.0, note: '甲线从中心向外数到的第 1 圈' },
        { id: 'r-j2', lineId: 'L-jia', side: 1, kind: 'ring', r: 26.5, note: '甲线第 2 圈' },
        { id: 'r-j3', lineId: 'L-jia', side: 1, kind: 'ring', r: 41.5, note: '甲线第 3 圈' },

        // 线乙正向（右上）：靠里无读数 -> 人工给第 1 圈标缺
        { id: 'r-ym1', lineId: 'L-yi', side: 1, kind: 'missing', r: 13.5, expectRing: 1, note: '靠里没有读到笔画，只给第 1 圈标缺（位置为估计）' },
        // 核查漏量时新加入的中间候选：可能属于 1 或 2
        { id: 'r-yc', lineId: 'L-yi', side: 1, kind: 'ring', r: 19.5, note: '新发现的中间细笔，可能是第 1 圈，也可能对应第 2 圈' },
        // 靠外两笔：肉眼明确是 2 和 3
        { id: 'r-y2', lineId: 'L-yi', side: 1, kind: 'ring', r: 29.0, note: '乙靠外两笔的内笔，肉眼判为第 2 圈' },
        { id: 'r-y3', lineId: 'L-yi', side: 1, kind: 'ring', r: 43.0, note: '乙最外笔，明确为第 3 圈' },

        // 线丙（左上）与反向臂（右下）：展示多线与反向量线的半径对应、范围读数
        { id: 'r-bp1', lineId: 'L-bing', side: 1, kind: 'ring', r: 11.0, note: '丙正向内圈' },
        { id: 'r-bp2', lineId: 'L-bing', side: 1, kind: 'ring', r: 27.0, note: '丙正向中圈' },
        { id: 'r-bp3', lineId: 'L-bing', side: 1, kind: 'range', r0: 38.0, r1: 42.5, note: '丙正向外圈为一段模糊范围' },
        { id: 'r-bm1', lineId: 'L-bing', side: -1, kind: 'ring', r: 14.0, note: '丙反向臂（与正向同一条量线的对侧）内圈' },
        { id: 'r-bm2', lineId: 'L-bing', side: -1, kind: 'ring', r: 30.0, note: '丙反向臂中圈' }
      ],
      links: [
        // 乙外两笔 ↔ 甲 2/3：第 3 圈已确认锁定；第 2 圈仍是人工候选
        { id: 'lk-y2', a: 'r-j2', b: 'r-y2', status: 'candidate', note: '乙靠内外笔 ↔ 甲第2圈（手画判断，待核查确认）' },
        { id: 'lk-y3', a: 'r-j3', b: 'r-y3', status: 'confirmed', note: '乙最外笔 ↔ 甲第3圈：明确且已确认，加入候选后仍保持' },

        // 丙线各圈确认配对（含范围读数与反向臂）
        { id: 'lk-c1', a: 'r-j1', b: 'r-bp1', status: 'confirmed', note: '' },
        { id: 'lk-c2', a: 'r-j2', b: 'r-bp2', status: 'confirmed', note: '' },
        { id: 'lk-c3', a: 'r-j3', b: 'r-bp3', status: 'confirmed', note: '范围读数按中值参与圈序' },
        { id: 'lk-c4', a: 'r-j1', b: 'r-bm1', status: 'confirmed', note: '反向臂半径方向与正向对应' },
        { id: 'lk-c5', a: 'r-j2', b: 'r-bm2', status: 'confirmed', note: '' }
      ],
      baseline: null
    };
  }

  /** 默认打开的完整示例（已含中间候选） */
  function createSample() {
    var s = baseSample();
    s.name = '示例 · 甲/乙/丙 年轮核查（含中间候选）';
    s.baseline = clone(s);
    return s;
  }

  /** 引导演练起点：需求 5 前半状态——还没有中间候选笔 */
  function createDemoStart() {
    var s = baseSample();
    s.name = '演练起点 · 乙线尚未加入中间候选';
    s.readings = s.readings.filter(function (r) { return r.id !== 'r-yc'; });
    s.baseline = clone(s);
    return s;
  }

  /** 导入存档时补全默认字段，保证旧/外部 JSON 可打开 */
  function normalizeState(data) {
    if (!data || typeof data !== 'object') throw new Error('存档不是有效的 JSON 对象');
    if (!Array.isArray(data.lines) || !Array.isArray(data.readings) || !Array.isArray(data.links)) {
      throw new Error('存档缺少 lines / readings / links 字段');
    }
    var s = data;
    s.version = s.version || 1;
    s.center = s.center || { x: 450, y: 360 };
    s.canvas = s.canvas || { width: 900, height: 720 };
    s.sample = Object.assign({ radiusMm: 46, pxPerMm: 6.0, seed: 1, irregularity: 0.05 }, s.sample || {});
    s.settings = Object.assign({ tolMm: 10, theme: 'light' }, s.settings || {});
    s.name = s.name || '导入的年轮核查存档';
    s.lines.forEach(function (l) { l.angle = Number(l.angle) || 0; l.name = l.name || l.id; });
    s.readings.forEach(function (r) {
      r.side = Number(r.side) === -1 ? -1 : 1;
      r.kind = ['ring', 'missing', 'range'].indexOf(r.kind) >= 0 ? r.kind : 'ring';
      if (r.kind === 'range') { r.r0 = Number(r.r0) || 0; r.r1 = Number(r.r1) || r.r0 + 1; }
      else r.r = Number(r.r) || 1;
    });
    s.links.forEach(function (l) { l.status = l.status === 'confirmed' ? 'confirmed' : 'candidate'; });
    if (!s.referenceArmId || !getArm(s, s.referenceArmId)) {
      var ra = referenceArm(s);
      s.referenceArmId = ra ? ra.id : (s.lines[0] ? armId(s.lines[0].id, 1) : null);
    }
    if (s.baseline && (!Array.isArray(s.baseline.lines) || !Array.isArray(s.baseline.readings))) s.baseline = null;
    return s;
  }

  /* ---------------- 验收自检（演示面板 + Node 测试共用） ---------------- */

  function runAcceptanceChecks(state) {
    var checks = [];
    function add(id, label, pass, detail) { checks.push({ id: id, label: label, pass: !!pass, detail: detail || '' }); }

    var jia = getLine(state, 'L-jia'), yi = getLine(state, 'L-yi');
    var jiaRings = readingsOnArm(state, 'L-jia#1').filter(function (r) { return r.kind === 'ring'; });
    var yiArm = readingsOnArm(state, 'L-yi#1');
    var ym1 = getReading(state, 'r-ym1'), yc = getReading(state, 'r-yc');
    var y2 = getReading(state, 'r-y2'), y3 = getReading(state, 'r-y3');
    var lk3 = getLink(state, 'lk-y3'), lk2 = getLink(state, 'lk-y2');

    add('sample-shape',
      '示例含甲 1/2/3 三圈、乙外两笔、缺 1 标记与中间候选',
      jia && yi && jiaRings.length === 3 &&
      jiaRings.map(function (r) { return r.id; }).join(',') === 'r-j1,r-j2,r-j3' &&
      ym1 && ym1.kind === 'missing' && Number(ym1.expectRing) === 1 &&
      y2 && y3 && yc && yc.kind === 'ring',
      '甲三圈半径 ' + jiaRings.map(function (r) { return r.r; }).join('/') + 'mm；乙臂读数序 ' +
        yiArm.map(function (r) { return r.id + '@' + innerR(r); }).join(' < '));

    add('ring3-pinned',
      '加入中间候选后，已确认的第 3 圈配对仍保持锁定',
      lk3 && lk3.status === 'confirmed' && lk3.a === 'r-j3' && lk3.b === 'r-y3' &&
      ringNoOf(state, 'r-j3') === 3 && ringNoOf(state, 'r-y3') === 3,
      'lk-y3 = 甲第3圈(r41.5) ↔ 乙最外笔(r43)，status=confirmed');

    var opts = yc ? enumerateOptions(state, 'r-yc', 'L-jia#1', state.settings.tolMm) : null;
    var feasibleNos = opts ? opts.feasible.map(function (o) { return o.ringNo; }).sort() : [];
    add('candidate-two-options',
      '中间候选对甲线恰有 2 个合理对应：第 1 圈与第 2 圈',
      opts && opts.feasible.length === 2 && feasibleNos.join(',') === '1,2' &&
      opts.forced.some(function (f) { return f.linkId === 'lk-y3'; }),
      opts ? opts.options.map(function (o) {
        return '→第' + o.ringNo + '圈 Δ' + o.delta + 'mm ' + (o.feasible ? '合理' : '排除(' +
          (o.radiusOk ? '顺序' : '半径') + (o.forcedToThis ? '/锚点占用' : '') + ')');
      }).join('；') : '缺少候选读数 r-yc');

    // 合成交叉配对：两条配对同臂对、顺序相反
    var synth = clone(state);
    synth.links.push({ id: 't-x1', a: 'r-yc', b: 'r-j2', status: 'candidate' });
    synth.links.push({ id: 't-x2', a: 'r-y2', b: 'r-j1', status: 'candidate' });
    var conflicts = findCrossingConflicts(synth);
    add('crossing-detected',
      '两条配对因圈序不可能同时正确时能被指出，且人工标记保留',
      conflicts.some(function (c) { return c.linkIds.indexOf('t-x1') >= 0 && c.linkIds.indexOf('t-x2') >= 0; }),
      conflicts.length ? '检出交叉：' + conflicts[0].reason : '未检出合成交叉');

    // 序列化往返（存盘重开）
    var restored = JSON.parse(JSON.stringify(state));
    var candLink = restored.links.filter(function (l) { return l.id === 'lk-y2'; })[0];
    var candReading = restored.readings.filter(function (r) { return r.id === 'r-yc'; })[0];
    add('persistence-roundtrip',
      '存档序列化往返后，未判定候选笔与候选连线仍然可见',
      !!candReading && !!candLink && candLink.status === 'candidate' &&
      restored.links.length === state.links.length && restored.readings.length === state.readings.length,
      'links=' + restored.links.length + '，candidate lk-y2 status=' + (candLink && candLink.status));

    // 修正一条线后的对应变化比对
    var before = createDemoStart();
    var after = clone(before);
    after.readings.push({ id: 'r-yc', lineId: 'L-yi', side: 1, kind: 'ring', r: 19.5, note: '新候选' });
    after.links.push({ id: 'lk-yc1', a: 'r-yc', b: 'r-j1', status: 'confirmed' });
    var d = diffStates(before, after);
    var ring1Changed = d.ringChanges.some(function (c) { return c.ringNo === 1; });
    var ring3Untouched = !d.ringChanges.some(function (c) { return c.ringNo === 3; });
    add('diff-on-correction',
      '修正乙线并补连后，变化比对只报第 1 圈对应改变，第 3 圈不动',
      ring1Changed && ring3Untouched,
      'ringChanges=' + d.ringChanges.map(function (c) { return c.ringNo + (c.type === 'ring-changed' ? '(变)' : '(+)'); }).join(',') || '无');

    // 反向量线半径对应：丙反向臂读数经确认配对落在正确圈号
    add('reverse-ray-mapping',
      '反向量线（丙·反向 12°）的半径方向与正向保持同一圈序对应',
      ringNoOf(state, 'r-bm1') === 1 && ringNoOf(state, 'r-bm2') === 2,
      '丙反向 r14→第1圈(lk-c4)，r30→第2圈(lk-c5)');

    return checks;
  }

  return {
    // 常量
    RING_COLORS_LIGHT: RING_COLORS_LIGHT,
    RING_COLORS_DARK: RING_COLORS_DARK,
    CONFLICT_COLOR: CONFLICT_COLOR,
    CANDIDATE_AMBER: CANDIDATE_AMBER,
    UNASSIGNED_GRAY: UNASSIGNED_GRAY,
    // 工具
    uid: uid, clone: clone, clamp: clamp, normAngle: normAngle,
    armId: armId, parseArmId: parseArmId, armDir: armDir,
    getLine: getLine, getReading: getReading, getLink: getLink, getArm: getArm,
    armsOfLine: armsOfLine, allArms: allArms, armIdOfReading: armIdOfReading,
    innerR: innerR, midR: midR, outerR: outerR,
    readingsOnArm: readingsOnArm, ringReadingsOnArm: ringReadingsOnArm,
    referenceArm: referenceArm, refSlots: refSlots, ringColor: ringColor,
    readingXY: readingXY, radiusXY: radiusXY, projectToArm: projectToArm,
    sampleOutlinePoints: sampleOutlinePoints, smoothClosedPath: smoothClosedPath, ringArcPath: ringArcPath,
    computeRingMap: computeRingMap, ringNoOf: ringNoOf,
    findCrossingConflicts: findCrossingConflicts, findTrackContradictions: findTrackContradictions,
    allConflicts: allConflicts, isLinkConflicted: isLinkConflicted,
    enumerateOptions: enumerateOptions, bestAlignment: bestAlignment,
    correspondenceSignature: correspondenceSignature, diffStates: diffStates,
    armLabel: armLabel, readingLabel: readingLabel, linkLabel: linkLabel, readingShort: readingShort,
    createSample: createSample, createDemoStart: createDemoStart, normalizeState: normalizeState,
    runAcceptanceChecks: runAcceptanceChecks
  };
});
