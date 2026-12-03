/*
 * 接力圈数核对引擎（纯逻辑，无 DOM 依赖）
 * 浏览器: window.RelayEngine ; Node: require('./engine.js')
 *
 * 核心概念:
 *  - record   甲点(A)/乙点(B) 的一笔过线记录, pos 为该队该点按原始时间排定的过线序位
 *  - handover 交接时间, 过线时刻 >= 最近一次交接时间 时, 接棒人(toRunner) 为生效跑者
 *  - edge     A/B 两笔记录的候选配对: 同队 + 位置序差 <= 1 + |dt| <= 容差
 *  - decision 人工决定(locked 锁定 / confirmed 确认); 决定失效时原样保留并进入复核池
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayEngine = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DEFAULT_TOLERANCE = 0.25;
  const MAX_SCHEMES = 500;

  // ---------- 基础工具 ----------

  function round2(x) {
    return Math.round((x + Number.EPSILON) * 100) / 100;
  }

  function pairKey(aId, bId) {
    return [aId, bId].sort().join('|');
  }

  function splitKey(key) {
    return key.split('|');
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function pushHistory(state, kind, message, details) {
    state.history.unshift({ at: nowIso(), kind, message, details: details || null });
  }

  // ---------- 模拟数据 ----------

  function rec(teamId, point, idx, time) {
    return {
      id: 'rec-' + teamId + '-' + point + '-' + idx,
      teamId,
      point, // 'A' 甲点, 'B' 乙点
      pos: 0, // 由 computePositions 按原始时间排定
      time,
      originalTime: time,
      correction: null, // { from, to, reason, at }
    };
  }

  function computePositions(records) {
    const groups = new Map();
    for (const r of records) {
      const k = r.teamId + ':' + r.point;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const list of groups.values()) {
      list.sort((x, y) => x.originalTime - y.originalTime || x.id.localeCompare(y.id));
      list.forEach((r, i) => { r.pos = i + 1; });
    }
  }

  function createInitialState() {
    const teams = [
      {
        id: 'demo',
        name: '样例队（固定演示数据）',
        runners: [
          { id: 'demo-r1', name: '样-甲' },
          { id: 'demo-r2', name: '样-乙' },
        ],
        handovers: [
          { id: 'demo-h1', time: 15.0, fromRunnerId: 'demo-r1', toRunnerId: 'demo-r2', correction: null },
        ],
      },
      {
        id: 'red',
        name: '红队',
        runners: [
          { id: 'red-r1', name: '红-甲' },
          { id: 'red-r2', name: '红-乙' },
          { id: 'red-r3', name: '红-丙' },
        ],
        handovers: [
          { id: 'red-h1', time: 30.0, fromRunnerId: 'red-r1', toRunnerId: 'red-r2', correction: null },
          { id: 'red-h2', time: 62.0, fromRunnerId: 'red-r2', toRunnerId: 'red-r3', correction: null },
        ],
      },
      {
        id: 'blue',
        name: '蓝队',
        runners: [
          { id: 'blue-r1', name: '蓝-丁' },
          { id: 'blue-r2', name: '蓝-戊' },
        ],
        handovers: [
          { id: 'blue-h1', time: 40.0, fromRunnerId: 'blue-r1', toRunnerId: 'blue-r2', correction: null },
        ],
      },
    ];

    const records = [];
    const add = (teamId, point, times) =>
      times.forEach((t, i) => records.push(rec(teamId, point, i + 1, t)));

    // 第 5 条固定样例: 甲点 12.0 / 12.4, 乙点 12.2 / 12.5, 容差 0.25
    add('demo', 'A', [12.0, 12.4]);
    add('demo', 'B', [12.2, 12.5]);

    // 红队: 常规 7 次过线 + 一笔乙点多记(90.3 无甲点对应), 用于展示缺笔/未配对
    add('red', 'A', [10.0, 20.1, 32.0, 44.2, 55.0, 68.1, 80.0]);
    add('red', 'B', [10.1, 20.0, 32.2, 44.0, 55.2, 68.0, 80.1, 90.3]);

    // 蓝队: 14 秒附近构造与样例同形的四点全连通多方案区域, 后面接常规过线
    add('blue', 'A', [14.0, 14.2, 30.0, 50.0]);
    add('blue', 'B', [14.1, 14.25, 30.2, 50.1]);

    computePositions(records);

    return {
      version: 1,
      tolerance: DEFAULT_TOLERANCE,
      teams,
      records,
      decisions: {}, // key -> { locked, confirmed, at, reviewNote? }
      confirmedSnapshot: null,
      history: [],
    };
  }

  // ---------- 配对合法性 ----------

  function validatePair(a, b, tolerance) {
    if (!a || !b) return { ok: false, reason: 'missing', detail: '配对一侧的记录已不存在' };
    if (a.teamId !== b.teamId) return { ok: false, reason: 'team', detail: '非同队记录不能配对' };
    if (a.point === b.point) return { ok: false, reason: 'point', detail: '同一计圈点的两笔记录不能配对' };
    const pa = a.point === 'A' ? a : b;
    const pb = b.point === 'B' ? b : a;
    // 位置序位: 各自在本计圈点的过线次序, 允许相邻次序错配(差 1), 不允许跨序
    if (Math.abs(pa.pos - pb.pos) > 1) {
      return {
        ok: false,
        reason: 'position',
        detail: '过线次序相差 ' + Math.abs(pa.pos - pb.pos) + ' 位（甲点第' + pa.pos + '次 / 乙点第' + pb.pos + '次）',
      };
    }
    const dt = round2(Math.abs(pa.time - pb.time));
    if (dt > tolerance) {
      return { ok: false, reason: 'tolerance', detail: '时间差 ' + dt.toFixed(2) + 's 超过容差 ' + tolerance.toFixed(2) + 's' };
    }
    return { ok: true, dt, aId: pa.id, bId: pb.id };
  }

  function buildEdges(freeRecords, tolerance) {
    const edges = [];
    const aList = freeRecords.filter((r) => r.point === 'A');
    const bList = freeRecords.filter((r) => r.point === 'B');
    for (const a of aList) {
      for (const b of bList) {
        if (a.teamId !== b.teamId) continue;
        const v = validatePair(a, b, tolerance);
        if (v.ok) {
          edges.push({
            key: pairKey(a.id, b.id),
            teamId: a.teamId,
            aId: a.id,
            bId: b.id,
            aPos: a.pos,
            bPos: b.pos,
            dt: v.dt,
          });
        }
      }
    }
    edges.sort((x, y) => x.key.localeCompare(y.key));
    return edges;
  }

  // 枚举一张二部图上的全部匹配（含空匹配）, DFS 按固定顺序遍历, 结果天然去重
  function enumerateMatchings(edges) {
    const schemes = [];
    let truncated = false;
    function dfs(i, used, picked) {
      if (schemes.length >= MAX_SCHEMES) { truncated = true; return; }
      if (i === edges.length) {
        schemes.push(picked.slice());
        return;
      }
      const e = edges[i];
      dfs(i + 1, used, picked); // 不选这条边
      if (!used.has(e.aId) && !used.has(e.bId)) {
        used.add(e.aId);
        used.add(e.bId);
        picked.push(e.key);
        dfs(i + 1, used, picked);
        picked.pop();
        used.delete(e.aId);
        used.delete(e.bId);
      }
    }
    dfs(0, new Set(), []);
    return { schemes, truncated };
  }

  function scoreScheme(edgeKeys, edgeMap, freeTeamRecords) {
    const covered = new Set();
    let totalDt = 0;
    for (const k of edgeKeys) {
      const e = edgeMap.get(k);
      covered.add(e.aId);
      covered.add(e.bId);
      totalDt = round2(totalDt + e.dt);
    }
    const unmatchedIds = freeTeamRecords.filter((r) => !covered.has(r.id)).map((r) => r.id);
    return {
      edgeKeys: edgeKeys.slice().sort(),
      signature: edgeKeys.slice().sort().join('||'),
      cardinality: edgeKeys.length,
      totalDt,
      unmatchedIds,
    };
  }

  function compareSchemes(x, y) {
    if (y.cardinality !== x.cardinality) return y.cardinality - x.cardinality; // 配对数多者优先
    if (x.totalDt !== y.totalDt) return x.totalDt - y.totalDt; // 总时间差小者优先
    return x.signature.localeCompare(y.signature); // 确定性兜底
  }

  // ---------- 核心: 重新计算全部配对状态 ----------

  function recompute(state) {
    const recMap = new Map(state.records.map((r) => [r.id, r]));
    const bindingPairs = []; // 决定仍然成立
    const reviewPairs = [];  // 决定已不成立: 原样保留, 冻结双方记录
    const consumed = new Set();

    for (const [key, decision] of Object.entries(state.decisions)) {
      if (!decision.locked && !decision.confirmed) continue;
      const [id1, id2] = splitKey(key);
      const a = recMap.get(id1);
      const b = recMap.get(id2);
      const v = validatePair(a, b, state.tolerance);
      if (v.ok) {
        bindingPairs.push({
          key,
          teamId: (a || b).teamId,
          aId: v.aId,
          bId: v.bId,
          dt: v.dt,
          decision,
        });
        consumed.add(id1);
        consumed.add(id2);
      } else {
        reviewPairs.push({
          key,
          teamId: a ? a.teamId : (b ? b.teamId : null),
          aId: id1,
          bId: id2,
          reason: v.reason,
          detail: v.detail,
          decision,
        });
        // 关键: 复核中的记录同样退出自由配对池, 防止被换个对象悄悄改配
        consumed.add(id1);
        consumed.add(id2);
      }
    }

    const freeRecords = state.records.filter((r) => !consumed.has(r.id));
    const edges = buildEdges(freeRecords, state.tolerance);
    const edgeMap = new Map(edges.map((e) => [e.key, e]));

    const schemesByTeam = {};
    const defaultPairs = [];
    const unmatched = [];

    for (const team of state.teams) {
      const teamEdges = edges.filter((e) => e.teamId === team.id);
      const teamFree = freeRecords.filter((r) => r.teamId === team.id);
      const { schemes: raw, truncated } = enumerateMatchings(teamEdges);
      const scored = raw
        .map((keys) => scoreScheme(keys, edgeMap, teamFree))
        .sort(compareSchemes);
      schemesByTeam[team.id] = { list: scored, truncated };

      const best = scored[0];
      if (best) {
        for (const k of best.edgeKeys) defaultPairs.push(edgeMap.get(k));
        for (const rid of best.unmatchedIds) unmatched.push(recMap.get(rid));
      }
    }

    const effectivePairs = bindingPairs
      .concat(defaultPairs)
      .sort((x, y) => x.teamId.localeCompare(y.teamId) || x.aId.localeCompare(y.aId));

    return {
      at: nowIso(),
      tolerance: state.tolerance,
      bindingPairs,
      reviewPairs,
      consumed: Array.from(consumed),
      freeEdges: edges,
      schemes: schemesByTeam,
      defaultPairs,
      effectivePairs,
      unmatched: unmatched.filter(Boolean),
    };
  }

  // ---------- 跑者归属 ----------

  function getTeam(state, teamId) {
    return state.teams.find((t) => t.id === teamId);
  }

  function runnerAt(state, teamId, time) {
    const team = getTeam(state, teamId);
    if (!team || team.runners.length === 0) return null;
    const hs = team.handovers.slice().sort((x, y) => x.time - y.time);
    let owner = team.runners[0];
    for (const h of hs) {
      if (time + 1e-9 >= h.time) {
        const runner = team.runners.find((r) => r.id === h.toRunnerId);
        if (runner) owner = runner;
      }
    }
    return owner;
  }

  // ---------- 圈数 ----------

  function computeLaps(state, analysis) {
    const recMap = new Map(state.records.map((r) => [r.id, r]));
    const rows = [];

    for (const p of analysis.effectivePairs) {
      const a = recMap.get(p.aId);
      const b = recMap.get(p.bId);
      if (!a || !b) continue;
      const crossingTime = round2((a.time + b.time) / 2);
      const runner = runnerAt(state, p.teamId, crossingTime);
      rows.push({
        teamId: p.teamId,
        status: 'ok',
        key: p.key,
        crossingTime,
        dt: p.dt,
        runnerId: runner ? runner.id : null,
        runnerName: runner ? runner.name : '（未知）',
        a: { recId: a.id, point: 'A', time: a.time, pos: a.pos, correction: a.correction },
        b: { recId: b.id, point: 'B', time: b.time, pos: b.pos, correction: b.correction },
        decision: p.decision || null,
      });
    }

    // 复核中的原配对仍按圈列出, 但显式标记, 不会被新配对顶替
    for (const rv of analysis.reviewPairs) {
      const a = recMap.get(rv.aId);
      const b = recMap.get(rv.bId);
      const crossingTime = a && b ? round2((a.time + b.time) / 2) : (a ? a.time : b ? b.time : null);
      const runner = crossingTime != null ? runnerAt(state, rv.teamId, crossingTime) : null;
      rows.push({
        teamId: rv.teamId,
        status: 'review',
        key: rv.key,
        crossingTime,
        dt: a && b ? round2(Math.abs(a.time - b.time)) : null,
        runnerId: runner ? runner.id : null,
        runnerName: runner ? runner.name : '（未知）',
        a: a ? { recId: a.id, point: 'A', time: a.time, pos: a.pos, correction: a.correction } : null,
        b: b ? { recId: b.id, point: 'B', time: b.time, pos: b.pos, correction: b.correction } : null,
        reviewReason: rv.reason,
        reviewDetail: rv.detail,
        decision: rv.decision,
      });
    }

    rows.sort((x, y) => x.teamId.localeCompare(y.teamId) ||
      (x.crossingTime === null ? 1 : 0) - (y.crossingTime === null ? 1 : 0) ||
      (x.crossingTime || 0) - (y.crossingTime || 0));

    const counters = new Map();
    for (const row of rows) {
      const n = (counters.get(row.teamId) || 0) + 1;
      counters.set(row.teamId, n);
      row.lapNo = n;
    }
    return rows;
  }

  // ---------- 更正与影响分析 ----------

  function correctRecord(state, recId, newTime, reason) {
    const r = state.records.find((x) => x.id === recId);
    if (!r) throw new Error('记录不存在: ' + recId);
    const to = round2(Number(newTime));
    if (!Number.isFinite(to)) throw new Error('时间必须是数字');
    const from = r.time;
    if (to === from) return { changed: false };
    r.time = to;
    r.correction = { from, to, reason: reason || '', at: nowIso() };
    pushHistory(state, 'record-correction',
      '过线记录 ' + recId + ' 更正 ' + from.toFixed(2) + 's → ' + to.toFixed(2) + 's',
      { recId, from, to, reason });
    return { changed: true };
  }

  function undoRecordCorrection(state, recId) {
    const r = state.records.find((x) => x.id === recId);
    if (!r || !r.correction) return { changed: false };
    const from = r.time;
    r.time = r.correction.from;
    const c = r.correction;
    r.correction = null;
    pushHistory(state, 'record-correction-undo',
      '过线记录 ' + recId + ' 撤销更正 ' + from.toFixed(2) + 's → ' + r.time.toFixed(2) + 's',
      { recId, restoredTo: r.time, hadCorrection: c });
    return { changed: true };
  }

  function correctHandover(state, handoverId, newTime, reason) {
    let target = null;
    for (const t of state.teams) {
      const h = t.handovers.find((x) => x.id === handoverId);
      if (h) { target = h; break; }
    }
    if (!target) throw new Error('交接记录不存在: ' + handoverId);
    const to = round2(Number(newTime));
    if (!Number.isFinite(to)) throw new Error('时间必须是数字');
    const from = target.time;
    if (to === from) return { changed: false };
    target.time = to;
    target.correction = { from, to, reason: reason || '', at: nowIso() };
    pushHistory(state, 'handover-correction',
      '交接 ' + handoverId + ' 更正 ' + from.toFixed(2) + 's → ' + to.toFixed(2) + 's',
      { handoverId, from, to, reason });
    return { changed: true };
  }

  function undoHandoverCorrection(state, handoverId) {
    let target = null;
    for (const t of state.teams) {
      const h = t.handovers.find((x) => x.id === handoverId);
      if (h) { target = h; break; }
    }
    if (!target || !target.correction) return { changed: false };
    const from = target.time;
    target.time = target.correction.from;
    const c = target.correction;
    target.correction = null;
    pushHistory(state, 'handover-correction-undo',
      '交接 ' + handoverId + ' 撤销更正 ' + from.toFixed(2) + 's → ' + target.time.toFixed(2) + 's',
      { handoverId, restoredTo: target.time, hadCorrection: c });
    return { changed: true };
  }

  function setTolerance(state, tolerance, reason) {
    const to = round2(Number(tolerance));
    if (!Number.isFinite(to) || to < 0) throw new Error('容差必须是非负数');
    const from = state.tolerance;
    if (to === from) return { changed: false };
    state.tolerance = to;
    pushHistory(state, 'tolerance-change', '配对容差 ' + from.toFixed(2) + 's → ' + to.toFixed(2) + 's',
      { from, to, reason: reason || '' });
    return { changed: true };
  }

  // 基于当前全部更正, 计算受影响的圈与跑者（不依赖上一帧状态, 可重复计算）
  function impactOfChanges(state, analysis) {
    const laps = computeLaps(state, analysis);
    const recMap = new Map(state.records.map((r) => [r.id, r]));
    const affectedLaps = [];
    const affectedRunners = [];

    // 1) 过线时间更正: 命中包含该记录的圈
    for (const r of state.records) {
      if (!r.correction) continue;
      const lap = laps.find((l) => l.a && l.a.recId === r.id || l.b && l.b.recId === r.id);
      affectedLaps.push({
        source: 'record',
        recId: r.id,
        teamId: r.teamId,
        lapNo: lap ? lap.lapNo : null,
        from: r.correction.from,
        to: r.correction.to,
        reason: r.correction.reason,
        status: lap ? lap.status : 'unmatched',
      });
    }

    // 2) 交接时间更正: 重算落在新旧交接时刻之间的圈的跑者归属
    for (const team of state.teams) {
      for (const h of team.handovers) {
        if (!h.correction) continue;
        const lo = Math.min(h.correction.from, h.correction.to);
        const hi = Math.max(h.correction.from, h.correction.to);
        for (const lap of laps.filter((l) => l.teamId === team.id && l.crossingTime != null)) {
          if (lap.crossingTime + 1e-9 < lo || lap.crossingTime - 1e-9 > hi) continue;
          const before = runnerAtWithOverride(state, team.id, lap.crossingTime, h.id, h.correction.from);
          const after = runnerAt(state, team.id, lap.crossingTime);
          if (before && after && before.id !== after.id) {
            affectedRunners.push({
              source: 'handover',
              handoverId: h.id,
              teamId: team.id,
              lapNo: lap.lapNo,
              crossingTime: lap.crossingTime,
              fromRunner: before.name,
              toRunner: after.name,
            });
          }
        }
      }
    }

    // 3) 失效的人工决定与未配对记录始终属于需关注项
    const review = analysis.reviewPairs.map((rv) => ({
      key: rv.key,
      teamId: rv.teamId,
      reason: rv.reason,
      detail: rv.detail,
      decision: rv.decision,
    }));
    const unmatched = analysis.unmatched.map((r) => ({
      recId: r.id, teamId: r.teamId, point: r.point, time: r.time,
    }));

    return { affectedLaps, affectedRunners, review, unmatched, laps };
  }

  function runnerAtWithOverride(state, teamId, time, overrideHandoverId, overrideTime) {
    const team = getTeam(state, teamId);
    if (!team) return null;
    const hs = team.handovers
      .map((h) => (h.id === overrideHandoverId ? { ...h, time: overrideTime } : h))
      .sort((x, y) => x.time - y.time);
    let owner = team.runners[0];
    for (const h of hs) {
      if (time + 1e-9 >= h.time) {
        const runner = team.runners.find((r) => r.id === h.toRunnerId);
        if (runner) owner = runner;
      }
    }
    return owner;
  }

  // ---------- 人工决定: 锁定 / 确认 / 复核处理 ----------

  function ensureDecision(state, key) {
    if (!state.decisions[key]) {
      state.decisions[key] = { locked: false, confirmed: false, at: nowIso() };
    }
    return state.decisions[key];
  }

  function lockPair(state, aId, bId, note) {
    const key = pairKey(aId, bId);
    const recMap = new Map(state.records.map((r) => [r.id, r]));
    const v = validatePair(recMap.get(aId), recMap.get(bId), state.tolerance);
    if (!v.ok) throw new Error('当前不能锁定: ' + v.detail);
    const d = ensureDecision(state, key);
    d.locked = true;
    d.at = nowIso();
    pushHistory(state, 'lock', '人工锁定配对 ' + key + '（dt=' + v.dt.toFixed(2) + 's）', { key, note: note || '' });
  }

  function unlockPair(state, key) {
    const d = state.decisions[key];
    if (!d) return;
    if (d.confirmed) throw new Error('已确认的配对不能直接解锁, 请先撤销确认');
    delete state.decisions[key];
    pushHistory(state, 'unlock', '解除锁定配对 ' + key, { key });
  }

  function confirmPair(state, key) {
    const analysis = recompute(state);
    const found = analysis.effectivePairs.find((p) => p.key === key);
    if (!found) throw new Error('该配对当前不成立, 无法确认');
    const d = ensureDecision(state, key);
    d.locked = true;
    d.confirmed = true;
    d.at = nowIso();
    pushHistory(state, 'confirm', '确认配对 ' + key, { key });
  }

  function unconfirmPair(state, key) {
    const d = state.decisions[key];
    if (!d || !d.confirmed) return;
    d.confirmed = false;
    pushHistory(state, 'unconfirm', '撤销确认配对 ' + key + '（保留为编辑中状态）', { key });
  }

  // 采用某个替代方案: 锁其边, 释放同队冲突的、仅锁定未确认的旧决定
  function adoptScheme(state, teamId, signature) {
    const analysis = recompute(state);
    const scheme = analysis.schemes[teamId].list.find((s) => s.signature === signature);
    if (!scheme) throw new Error('方案不存在或已失效');
    const wanted = new Set(scheme.edgeKeys);

    for (const key of Object.keys(state.decisions)) {
      const d = state.decisions[key];
      if (d.confirmed) continue; // 确认过的决定永不动
      const [id1, id2] = splitKey(key);
      const r1 = state.records.find((r) => r.id === id1);
      if (r1 && r1.teamId === teamId) {
        delete state.decisions[key];
        pushHistory(state, 'unlock', '采用替代方案, 解除原锁定 ' + key, { key });
      }
    }
    for (const k of wanted) {
      const [id1, id2] = splitKey(k);
      const d = ensureDecision(state, k);
      d.locked = true;
    }
    pushHistory(state, 'adopt-scheme', '采用 ' + teamId + ' 的替代配对方案', { teamId, signature });
  }

  // 复核处理: reaffirm 保留原决定并登记复核意见; release 解除决定让记录回到自由池
  function resolveReview(state, key, action, note) {
    const d = state.decisions[key];
    if (!d) throw new Error('决定不存在: ' + key);
    if (action === 'reaffirm') {
      d.reviewNote = { at: nowIso(), note: note || '人工复核后保留原决定', kept: true };
      pushHistory(state, 'review-reaffirm', '复核后保留原配对 ' + key, { key, note });
    } else if (action === 'release') {
      delete state.decisions[key];
      pushHistory(state, 'review-release', '复核后解除原配对 ' + key + '，记录回到自由配对池', { key, note: note || '' });
    } else {
      throw new Error('未知复核动作: ' + action);
    }
  }

  // ---------- 确认版快照 ----------

  function buildSnapshot(state, note) {
    const analysis = recompute(state);
    const laps = computeLaps(state, analysis);
    const snapshot = {
      type: 'relay-confirm-snapshot',
      version: 1,
      at: nowIso(),
      tolerance: state.tolerance,
      note: note || '',
      teams: state.teams.map((t) => ({
        id: t.id,
        name: t.name,
        runners: t.runners.map((r) => ({ ...r })),
        handovers: t.handovers.map((h) => ({ ...h, correction: h.correction ? { ...h.correction } : null })),
      })),
      records: state.records.map((r) => ({ ...r, correction: r.correction ? { ...r.correction } : null })),
      laps: laps.map((l) => ({ ...l, a: l.a ? { ...l.a } : null, b: l.b ? { ...l.b } : null })),
      review: analysis.reviewPairs.map((rv) => ({ ...rv })),
      unmatched: analysis.unmatched.map((r) => ({ id: r.id, teamId: r.teamId, point: r.point, time: r.time })),
    };
    state.confirmedSnapshot = snapshot;
    pushHistory(state, 'snapshot', '生成确认版（' + laps.length + ' 圈, 复核项 ' + analysis.reviewPairs.length + ' 条）',
      { at: snapshot.at, note: note || '' });
    return snapshot;
  }

  function clearSnapshot(state) {
    if (!state.confirmedSnapshot) return;
    pushHistory(state, 'snapshot-clear', '清除确认版快照（草稿数据不受影响）', {});
    state.confirmedSnapshot = null;
  }

  function validateSnapshot(obj) {
    if (!obj || obj.type !== 'relay-confirm-snapshot' || !Array.isArray(obj.laps) || !Array.isArray(obj.records)) {
      throw new Error('文件不是有效的确认版快照');
    }
    return obj;
  }

  return {
    DEFAULT_TOLERANCE,
    MAX_SCHEMES,
    createInitialState,
    computePositions,
    validatePair,
    buildEdges,
    enumerateMatchings,
    recompute,
    runnerAt,
    computeLaps,
    correctRecord,
    undoRecordCorrection,
    correctHandover,
    undoHandoverCorrection,
    setTolerance,
    impactOfChanges,
    lockPair,
    unlockPair,
    confirmPair,
    unconfirmPair,
    adoptScheme,
    resolveReview,
    buildSnapshot,
    clearSnapshot,
    validateSnapshot,
    pairKey,
    round2,
  };
});
