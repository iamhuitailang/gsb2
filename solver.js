/* 口述史时间轴 —— 区间约束求解器
 *
 * 模型: 每个事件的年份为变量 year[e]
 *   直接记录: year[e] >= min, year[e] <= max   (任一端可未知)
 *   前后关系: year[to] - year[from] >= gap     (to 至少比 from 晚 gap 年, gap 可负)
 *
 * 引入零点 ZERO, 统一成最长路问题:
 *   year[e] >= min   =>  ZERO --min--> e
 *   year[e] <= max   =>  e --(-max)--> ZERO
 *   前后关系         =>  from --gap--> to
 *
 * 存在正权环 <=> 证词互相矛盾。
 * 事件的最紧下界 = ZERO 到它的最长路; 最紧上界 = 它到 ZERO 最长路的相反数。
 * 最长路经过的边即"撑住"该端年份的说法(出处链)。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TimelineSolver = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const ZERO = '__ZERO__';

  function buildGraph(events, relations) {
    const nodes = [ZERO].concat(events.map(e => e.id));
    const edges = [];
    for (const e of events) {
      if (e.min !== null && e.min !== undefined)
        edges.push({ u: ZERO, v: e.id, w: e.min, src: { kind: 'bound', eventId: e.id, end: 'min' } });
      if (e.max !== null && e.max !== undefined)
        edges.push({ u: e.id, v: ZERO, w: -e.max, src: { kind: 'bound', eventId: e.id, end: 'max' } });
    }
    for (const r of relations)
      edges.push({ u: r.from, v: r.to, w: r.gap, src: { kind: 'relation', id: r.id } });
    return { nodes, edges };
  }

  /* 最长路松弛。init(n) 给每个节点初始距离。
   * 若第 |V| 轮仍有松弛, 说明存在正权环, 返回最后被更新的节点。 */
  function relax(nodes, edges, init) {
    const dist = {}, pred = {};
    for (const n of nodes) dist[n] = init(n);
    let last = null;
    for (let i = 0; i < nodes.length; i++) {
      last = null;
      for (const e of edges) {
        if (dist[e.u] === -Infinity) continue;
        if (dist[e.u] + e.w > dist[e.v]) {
          dist[e.v] = dist[e.u] + e.w;
          pred[e.v] = e;
          last = e.v;
        }
      }
      if (last === null) break;
    }
    return { dist, pred, cycleNode: last };
  }

  function extractCycle(pred, cycleNode, n) {
    let x = cycleNode;
    for (let i = 0; i < n; i++) x = pred[x].u;
    const cycle = [];
    let cur = x;
    do {
      const e = pred[cur];
      cycle.push(e);
      cur = e.u;
    } while (cur !== x && cycle.length <= n + 1);
    cycle.reverse();
    return cycle;
  }

  /* 找出所有(依次独立的)矛盾链条: 每找到一条正权环, 暂时拿掉其中一条证词边再找下一条。 */
  function findConflicts(nodes, edges, max) {
    max = max || 8;
    const conflicts = [];
    let pool = edges.slice();
    while (conflicts.length < max) {
      const r = relax(nodes, pool, () => 0);
      if (!r.cycleNode) break;
      const cyc = extractCycle(r.pred, r.cycleNode, nodes.length);
      conflicts.push(cyc);
      const removable = cyc.find(e => e.src.kind === 'relation') || cyc[0];
      pool = pool.filter(e => e !== removable);
    }
    return conflicts;
  }

  /* 从 node 沿前驱边走回 ZERO, 收集出处链(靠 ZERO 的一端在前)。 */
  function chainTo(pred, node) {
    const chain = [];
    const seen = new Set();
    let cur = node;
    while (cur !== ZERO && pred[cur] && !seen.has(cur)) {
      seen.add(cur);
      chain.push(pred[cur]);
      cur = pred[cur].u;
    }
    chain.reverse();
    return chain;
  }

  /* 全源最长路(max-plus Floyd), 用于判断事件对顺序是否被唯一确定。 */
  function allPairs(nodes, edges) {
    const d = {};
    for (const i of nodes) {
      d[i] = {};
      for (const j of nodes) d[i][j] = -Infinity;
      d[i][i] = 0;
    }
    for (const e of edges) d[e.u][e.v] = Math.max(d[e.u][e.v], e.w);
    for (const k of nodes)
      for (const i of nodes) {
        if (d[i][k] === -Infinity) continue;
        for (const j of nodes) {
          if (d[k][j] === -Infinity) continue;
          if (d[i][k] + d[k][j] > d[i][j]) d[i][j] = d[i][k] + d[k][j];
        }
      }
    return d;
  }

  /**
   * @param events    [{id, name, min, max}]  min/max 可为 null(未知)
   * @param relations [{id, from, to, gap, excluded}]  excluded 的证词暂时不参与推算
   * @returns {
   *   feasible, conflicts: [[edge,...]],
   *   derived: {eventId: {lower: {value, chain}|null, upper: {value, chain}|null}},
   *   ambiguousPairs: [[idA, idB]],   // 先后未被唯一确定的事件对(保留歧义)
   *   dist: 全源最长路矩阵            // dist[a][b] = 推算出的 b 至少比 a 晚多少年
   * }
   */
  function solve(events, relations) {
    const active = relations.filter(r => !r.excluded);
    const { nodes, edges } = buildGraph(events, active);
    const conflicts = findConflicts(nodes, edges);
    const result = { feasible: conflicts.length === 0, conflicts, derived: {}, ambiguousPairs: [], dist: null };
    if (!result.feasible) return result;

    // 下界: ZERO 出发的最长路
    const lo = relax(nodes, edges, n => (n === ZERO ? 0 : -Infinity));
    // 上界: 反向图上 ZERO 出发的最长路, 取相反数
    const revEdges = edges.map(e => ({ u: e.v, v: e.u, w: e.w, src: e.src, orig: e }));
    const hi = relax(nodes, revEdges, n => (n === ZERO ? 0 : -Infinity));

    for (const e of events) {
      const lower = lo.dist[e.id] === -Infinity
        ? null
        : { value: lo.dist[e.id], chain: chainTo(lo.pred, e.id) };
      const upper = hi.dist[e.id] === -Infinity
        ? null
        : { value: -hi.dist[e.id], chain: chainTo(hi.pred, e.id).map(re => re.orig) };
      result.derived[e.id] = { lower, upper };
    }

    const d = allPairs(nodes, edges);
    result.dist = d;
    for (let i = 0; i < events.length; i++)
      for (let j = i + 1; j < events.length; j++) {
        const a = events[i].id, b = events[j].id;
        const aBeforeB = d[a][b] > 0;
        const bBeforeA = d[b][a] > 0;
        if (!aBeforeB && !bBeforeA) result.ambiguousPairs.push([a, b]);
      }
    return result;
  }

  return { solve, ZERO };
});
