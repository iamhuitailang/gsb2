/*
 * 读数板刻度反推 —— 线性代数核心
 * 模型: 示值 y = c + a*x1 + b*x2
 *   c  : 固定偏移量
 *   a  : 主口倍率
 *   b  : 辅助口倍率
 * 设计为无依赖纯函数, 同时支持浏览器 (RB.math) 与 Node (module.exports)。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else { root.RB = root.RB || {}; root.RB.math = mod; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EPS = 1e-9;
  const PARAM_NAMES = ['c', 'a', 'b'];

  function tolOf(M) {
    let max = 1;
    for (const row of M) for (const v of row) max = Math.max(max, Math.abs(v));
    return EPS * max;
  }

  function zeros(n, m) {
    return Array.from({ length: n }, () => new Array(m || n).fill(0));
  }

  function dot(u, v) {
    let s = 0;
    for (let i = 0; i < u.length; i++) s += u[i] * v[i];
    return s;
  }

  /**
   * 对增广矩阵 [A|b] 做 Gauss-Jordan 消元 (列主元)。
   * 返回行最简形、秩、主元列与一致性。
   */
  function gaussJordanAug(A, b) {
    const m = A.length, n = A[0].length;
    const M = A.map((row, i) => row.concat([b[i]]));
    const tol = tolOf(M);
    let rank = 0;
    const pivots = [];

    for (let col = 0; col < n && rank < m; col++) {
      let sel = rank;
      for (let k = rank + 1; k < m; k++) {
        if (Math.abs(M[k][col]) > Math.abs(M[sel][col])) sel = k;
      }
      if (Math.abs(M[sel][col]) <= tol) continue;
      const tmp = M[rank]; M[rank] = M[sel]; M[sel] = tmp;

      const piv = M[rank][col];
      for (let j = col; j <= n; j++) M[rank][j] /= piv;
      for (let i = 0; i < m; i++) {
        if (i === rank) continue;
        const f = M[i][col];
        if (Math.abs(f) <= tol) continue;
        for (let j = col; j <= n; j++) M[i][j] -= f * M[rank][j];
      }
      pivots.push(col);
      rank++;
    }

    let consistent = true;
    for (let i = rank; i < m; i++) {
      if (Math.abs(M[i][n]) > tol) { consistent = false; break; }
    }
    return { M, rank, pivots, consistent, tol };
  }

  /**
   * 解 A x = b, 兼容欠定 / 矛盾方程组。
   * 返回特解、零空间基、主元/自由变量、已确定的线性关系。
   */
  function solveLinear(A, b, nCols) {
    const n = nCols || (A[0] ? A[0].length : 0);
    if (A.length === 0) {
      return {
        rank: 0, pivots: [], free: Array.from({ length: n }, (_, i) => i),
        particular: new Array(n).fill(0),
        nullspace: Array.from({ length: n }, (_, i) => {
          const v = new Array(n).fill(0); v[i] = 1; return v;
        }),
        consistent: true, relations: [], tol: EPS,
      };
    }

    const { M, rank, pivots, consistent, tol } = gaussJordanAug(A, b);
    const free = [];
    for (let c = 0; c < n; c++) if (!pivots.includes(c)) free.push(c);

    const particular = new Array(n).fill(0);
    pivots.forEach((col, row) => { particular[col] = M[row][n]; });

    const nullspace = free.map((f) => {
      const v = new Array(n).fill(0);
      v[f] = 1;
      pivots.forEach((pCol, row) => { v[pCol] = -M[row][f]; });
      return v;
    });

    // 每个主元行给出一条已确定关系: x_p + Σ M[row][f]*x_f = M[row][n]
    // 满秩时关系退化为 x_p = 常数, 与参数表重复, 只在欠定时保留。
    const relations = free.length ? pivots.map((pCol, row) => {
      const coeffs = new Array(n).fill(0);
      coeffs[pCol] = 1;
      for (const f of free) coeffs[f] = M[row][f];
      return { coeffs, rhs: M[row][n] };
    }) : [];

    return { rank, pivots, free, particular, nullspace, consistent, relations, tol };
  }

  /** 满秩时的最小二乘解 (正规方程); 列秩不足返回 null。 */
  function leastSquares(A, b) {
    const n = A[0].length;
    const AtA = zeros(n), Atb = new Array(n).fill(0);
    for (let k = 0; k < A.length; k++) {
      for (let i = 0; i < n; i++) {
        Atb[i] += A[k][i] * b[k];
        for (let j = 0; j < n; j++) AtA[i][j] += A[k][i] * A[k][j];
      }
    }
    const g = gaussJordanAug(AtA, Atb);
    if (g.rank < n) return null;
    const x = new Array(n).fill(0);
    g.pivots.forEach((col, row) => { x[col] = g.M[row][n]; });
    return x;
  }

  /**
   * 板级分析。
   * @param rows 参与校准的样本 [{id, x1, x2, y}]
   * @param lock null 或 { kind: 'a'|'b', value: number } —— 锁定已刻倍率
   */
  function analyze(rows, lock) {
    const nAll = 3;
    const lockedIdx = lock ? (lock.kind === 'a' ? 1 : 2) : -1;
    const activeCols = [0, 1, 2].filter(j => j !== lockedIdx);

    const A = rows.map(r => {
      const full = [1, r.x1, r.x2];
      return activeCols.map(j => full[j]);
    });
    const b = rows.map(r =>
      lockedIdx >= 0 ? r.y - [1, r.x1, r.x2][lockedIdx] * lock.value : r.y);

    // 无样本: 除锁定项外全部未定, 不伪造任何数值
    if (rows.length === 0) {
      const particular = new Array(nAll).fill(0);
      if (lockedIdx >= 0) particular[lockedIdx] = lock.value;
      const nullspace = activeCols.map(j => {
        const v = new Array(nAll).fill(0); v[j] = 1; return v;
      });
      return {
        rank: 0,
        totalCols: activeCols.length,
        determined: [0, 1, 2].map(j => j === lockedIdx),
        params: [0, 1, 2].map(j => (j === lockedIdx ? lock.value : null)),
        particular,
        nullspace,
        relations: [],
        consistent: true,
        lsUsed: false,
        conflicts: [],
        residuals: [],
        lockedIdx,
      };
    }

    const sol = solveLinear(A, b);

    // 嵌入回三维参数空间 (c, a, b)
    const particular = new Array(nAll).fill(0);
    sol.particular.forEach((v, k) => { particular[activeCols[k]] = v; });
    if (lockedIdx >= 0) particular[lockedIdx] = lock.value;

    const nullspace = sol.nullspace.map(vRed => {
      const v = new Array(nAll).fill(0);
      vRed.forEach((val, k) => { v[activeCols[k]] = val; });
      return v;
    });

    const determined = [0, 1, 2].map(j => {
      if (j === lockedIdx) return true;
      return nullspace.every(v => Math.abs(v[j]) <= sol.tol);
    });
    // 欠定项一律给 null（即使特解里带数值, 那也只是无数解中的一个, 不能当成刻度）
    const params = [0, 1, 2].map(j =>
      (j === lockedIdx || determined[j]) ? particular[j] : null);

    const relations = sol.relations.map(rel => {
      const coeffs = new Array(nAll).fill(0);
      rel.coeffs.forEach((v, k) => { coeffs[activeCols[k]] = v; });
      return { coeffs, rhs: rel.rhs };
    });

    // 矛盾时: 满秩用最小二乘残差, 欠秩用特解残差; 并做留一法一致性检验
    let consistent = sol.consistent;
    let referenceVector = particular.slice();
    let lsUsed = false;
    if (!consistent) {
      const ls = (sol.rank === activeCols.length) ? leastSquares(A, b) : null;
      if (ls) {
        ls.forEach((v, k) => { referenceVector[activeCols[k]] = v; });
        if (lockedIdx >= 0) referenceVector[lockedIdx] = lock.value;
        lsUsed = true;
      }
    }

    const residuals = rows.map((r, i) => {
      const full = [1, r.x1, r.x2];
      const yhat = dot(full, referenceVector);
      return { id: r.id, yhat, residual: yhat - r.y };
    });

    const conflicts = [];
    if (!consistent) {
      // 误录定位: 方阵情形下留一残差会全部相等, 改用"删掉该行后,
      // 其余样本最小二乘残差平方和"作为指标 —— 删掉真误录行时它最小。
      const fullRow = r => [1, r.x1, r.x2];
      rows.forEach((r, i) => {
        const rest = rows.filter((_, k) => k !== i);
        const A2 = rest.map(rr => activeCols.map(j => fullRow(rr)[j]));
        const b2 = rest.map(rr =>
          lockedIdx >= 0 ? rr.y - fullRow(rr)[lockedIdx] * lock.value : rr.y);

        let soloFix = false;
        let looSSE = Infinity;
        if (A2.length === 0) {
          soloFix = true;
          looSSE = 0;
        } else {
          const s2 = solveLinear(A2, b2);
          soloFix = s2.consistent;
          if (s2.consistent) {
            const x = new Array(nAll).fill(0);
            s2.particular.forEach((v, k) => { x[activeCols[k]] = v; });
            if (lockedIdx >= 0) x[lockedIdx] = lock.value;
            looSSE = rest.reduce((sum, rr) => {
              const e = dot(fullRow(rr), x) - rr.y;
              return sum + e * e;
            }, 0);
          } else {
            const ls = leastSquares(A2, b2);
            if (ls) {
              const x = new Array(nAll).fill(0);
              ls.forEach((v, k) => { x[activeCols[k]] = v; });
              if (lockedIdx >= 0) x[lockedIdx] = lock.value;
              looSSE = rest.reduce((sum, rr) => {
                const e = dot(fullRow(rr), x) - rr.y;
                return sum + e * e;
              }, 0);
            }
          }
        }

        // 同读数对却给出不同示值: 课堂误录的最直接证据
        const pairClash = rows.some((rr, k) =>
          k !== i && rr.x1 === r.x1 && rr.x2 === r.x2 && rr.y !== r.y);

        conflicts.push({
          id: r.id,
          residual: residuals[i].residual,
          looSSE,
          soloFix,
          pairClash,
        });
      });
      // 直接同点冲突优先; 然后按"删掉后剩余系统误差"升序 (真误录行排最前)
      conflicts.sort((p, q) => {
        if (p.pairClash !== q.pairClash) return p.pairClash ? -1 : 1;
        if (p.looSSE !== q.looSSE) return p.looSSE - q.looSSE;
        return Math.abs(q.residual) - Math.abs(p.residual);
      });
    }

    return {
      rank: sol.rank,
      totalCols: activeCols.length,
      determined,
      params,
      particular,
      nullspace,
      relations,
      consistent,
      lsUsed,
      conflicts,
      residuals,
      lockedIdx,
    };
  }

  /** 预测单个点; 欠定时返回自由项系数而不是编造一个数。 */
  function predict(an, x1, x2) {
    const r = [1, x1, x2];
    const base = dot(r, an.particular);
    const coeffs = an.nullspace.map(v => dot(r, v));
    const fixed = coeffs.every(c => Math.abs(c) <= (an.nullspace.length ? EPS : 0));
    if (an.determined.every(Boolean) || fixed) {
      const value = an.determined.every(Boolean)
        ? dot(r, an.params.map(p => p == null ? 0 : p))
        : base;
      return { determined: true, value, base, coeffs };
    }
    return { determined: false, value: null, base, coeffs };
  }

  /**
   * 根据当前设计矩阵的秩建议还需补什么样本。
   * 贪心: 枚举小整数读数对, 只选能让设计矩阵秩增加 1 的方向, 直到满秩。
   * @param activeRows 现有样本在当前自由参数下的行向量 (锁定列已剔除)
   * @param existingPairs 已使用的 (x1, x2) 读数对, 避免重复建议
   * @param pairToActiveRow 读数对 -> 当前自由参数下行向量的映射
   */
  function suggestSamples(activeRows, existingPairs, pairToActiveRow) {
    const nCols = activeRows.length ? activeRows[0].length
      : (pairToActiveRow([0, 0]).length);
    let rank = activeRows.length ? gaussJordanAug(activeRows, activeRows.map(r => 0)).rank : 0;
    const used = new Set(existingPairs.map(p => p[0] + ',' + p[1]));
    const candidates = [];
    for (let s = 0; s <= 4; s++) {
      for (let x2 = 0; x2 <= s; x2++) {
        const x1 = s - x2;
        if (!used.has(x1 + ',' + x2)) candidates.push([x1, x2]);
      }
    }
    const rows = activeRows.map(r => r.slice());
    const suggestions = [];
    for (const pair of candidates) {
      if (rank >= nCols) break;
      const trial = rows.concat([pairToActiveRow(pair)]);
      const r2 = gaussJordanAug(trial, trial.map(() => 0)).rank;
      if (r2 > rank) {
        suggestions.push(pair);
        rows.push(pairToActiveRow(pair));
        rank = r2;
      }
    }
    return suggestions;
  }

  /** 把系数关系格式化成 c/a/b 记号的等式, 例如 {coeffs:[1,1,0], rhs:5} -> "c + a = 5"。 */
  function formatRelation(coeffs, rhs, names) {
    names = names || PARAM_NAMES;
    const parts = [];
    coeffs.forEach((c, i) => {
      if (Math.abs(c) <= EPS) return;
      const abs = Math.abs(c);
      const sign = c < 0 ? '-' : '+';
      const term = (abs === 1 ? '' : fmt(abs)) + names[i];
      if (parts.length === 0) parts.push((c < 0 ? '-' : '') + term);
      else parts.push(sign + ' ' + term);
    });
    return (parts.join(' ').replace(/^- /, '-') || '0') + ' = ' + fmt(rhs);
  }

  /** 欠定预测表达式: base + k1*t1 + ... */
  function formatFreedom(base, coeffs) {
    const parts = [fmt(base)];
    coeffs.forEach((k, i) => {
      if (Math.abs(k) <= EPS) return;
      const t = 't' + (i + 1);
      parts.push((k > 0 ? '+ ' : '- ') + (Math.abs(k) === 1 ? '' : fmt(Math.abs(k))) + t);
    });
    return 'ŷ = ' + parts.join(' ');
  }

  function fmt(x) {
    if (Math.abs(x) < 1e-10) return '0';
    return String(parseFloat(x.toFixed(4)));
  }

  return {
    EPS, PARAM_NAMES, gaussJordanAug, solveLinear, leastSquares,
    analyze, predict, suggestSamples, formatRelation, formatFreedom, fmt, dot,
  };
});
