/**
 * 电路求解核心：纯数据、纯函数，不依赖 DOM。
 * 模型：电阻块（可拔插）+ 理想导线（把若干节点并成同一电位）。
 * 求解：节点电压法。统一测试条件 = 在两个测试夹子之间施加 TEST_VOLTS 直流电压。
 */
namespace Circuit {
  /** 统一测试条件：测试电压（伏特）。全站电流读数都以它为准，单位 mA。 */
  export const TEST_VOLTS = 1.5;

  export interface Component {
    id: string;      // 如 "R1"
    label: string;   // 展示名，如 "R1 · 2 Ω"
    ohms: number;    // 阻值，单位 Ω
    a: string;       // 端点节点名
    b: string;
    plugged: boolean; // false = 已拔出（该支路断开）
  }

  export interface Net {
    components: Component[];
    /** 每条导线把它列出的节点名短接成同一电位 */
    joins: string[][];
  }

  export interface BranchReading {
    id: string;
    label: string;
    ohms: number;
    plugged: boolean;
    /** 统一测试条件下的电流，单位 mA，方向 = 从 a 流向 b 为正；null = 本次测量不适用 */
    currentMA: number | null;
  }

  export type MeasureKind = 'ok' | 'open' | 'short';

  export interface Measurement {
    kind: MeasureKind;
    /** 等效电阻 Ω：ok 时为有限值；open 为 Infinity；short 为 0 */
    ohms: number;
    branches: BranchReading[];
    /** 各原始节点名在统一测试条件下的电位（V）；null = 悬空未接入 */
    nodeVolts: Record<string, number | null>;
  }

  class UnionFind {
    private parent: Record<string, string> = {};
    find(x: string): string {
      if (!(x in this.parent)) this.parent[x] = x;
      let r = x;
      while (this.parent[r] !== r) r = this.parent[r];
      while (this.parent[x] !== r) { const n = this.parent[x]; this.parent[x] = r; x = n; }
      return r;
    }
    union(a: string, b: string): void {
      this.parent[this.find(a)] = this.find(b);
    }
  }

  /** 高斯消元（部分主元），解 Ax=b */
  function solveLinear(A: number[][], b: number[]): number[] {
    const n = b.length;
    const M = A.map((row, i) => row.concat(b[i]));
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      }
      if (Math.abs(M[piv][col]) < 1e-12) {
        throw new Error('奇异矩阵：存在悬空子网络');
      }
      if (piv !== col) { const t = M[piv]; M[piv] = M[col]; M[col] = t; }
      for (let r = col + 1; r < n; r++) {
        const f = M[r][col] / M[col][col];
        if (f === 0) continue;
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    const x = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = M[r][n];
      for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
      x[r] = s / M[r][r];
    }
    return x;
  }

  /**
   * 测量 p1、p2 两个节点（原始标号即可，导线并点会自动归并）之间的等效电阻，
   * 并给出统一测试条件（TEST_VOLTS）下每条支路的电流读数。
   */
  export function measure(net: Net, p1: string, p2: string): Measurement {
    const uf = new UnionFind();
    const allNodes = new Set<string>();
    for (const c of net.components) { allNodes.add(c.a); allNodes.add(c.b); }
    for (const j of net.joins) for (const n of j) allNodes.add(n);
    allNodes.add(p1); allNodes.add(p2);
    for (const n of allNodes) uf.find(n);
    for (const j of net.joins) {
      for (let i = 1; i < j.length; i++) uf.union(j[0], j[i]);
    }

    const branches: BranchReading[] = net.components.map(c => ({
      id: c.id, label: c.label, ohms: c.ohms, plugged: c.plugged, currentMA: null,
    }));

    const r1 = uf.find(p1);
    const r2 = uf.find(p2);

    // 两点被导线直接相连：等效 0 Ω，无法施加测试电压
    if (r1 === r2) {
      return { kind: 'short', ohms: 0, branches, nodeVolts: {} };
    }

    const plugged = net.components.filter(c => c.plugged);
    const rootOf = (n: string) => uf.find(n);

    // 连通分量（只含已插入的电阻；被导线短接的电阻两端同电位，直接无电流）
    const adj = new Map<string, string[]>();
    const addAdj = (a: string, b: string) => {
      let l = adj.get(a); if (!l) { l = []; adj.set(a, l); }
      l.push(b);
    };
    for (const c of plugged) {
      const ra = rootOf(c.a), rb = rootOf(c.b);
      if (ra === rb) continue;
      addAdj(ra, rb); addAdj(rb, ra);
    }
    const seen = new Set<string>([r1]);
    const stack = [r1];
    while (stack.length) {
      const n = stack.pop()!;
      for (const m of adj.get(n) ?? []) {
        if (!seen.has(m)) { seen.add(m); stack.push(m); }
      }
    }

    // 开路：两点之间没有通路
    if (!seen.has(r2)) {
      return { kind: 'open', ohms: Infinity, branches, nodeVolts: {} };
    }

    // 只在 p1 所在连通分量上建方程，悬空子网络不参与（其节点电位记 null）
    const keep = [...seen].filter(n => n !== r2);
    const kidx = new Map<string, number>();
    keep.forEach((n, i) => kidx.set(n, i));
    const K = keep.length;
    const G: number[][] = Array.from({ length: K }, () => new Array<number>(K).fill(0));
    const rhs = new Array<number>(K).fill(0);

    for (const c of plugged) {
      const ra = rootOf(c.a), rb = rootOf(c.b);
      if (ra === rb || !seen.has(ra)) continue;
      const g = 1 / c.ohms;
      const ia = kidx.get(ra), ib = kidx.get(rb);
      if (ia !== undefined) G[ia][ia] += g;
      if (ib !== undefined) G[ib][ib] += g;
      if (ia !== undefined && ib !== undefined) { G[ia][ib] -= g; G[ib][ia] -= g; }
    }
    rhs[kidx.get(r1)!] = 1; // 注入 1 A，r2 接地；解出的 V(r1) 数值上就是等效电阻

    const v = solveLinear(G, rhs);
    const volts = new Map<string, number>();
    keep.forEach((n, i) => volts.set(n, v[i]));
    volts.set(r2, 0);

    const rEq = volts.get(r1)!;
    const scale = TEST_VOLTS / rEq; // 归一到统一测试电压

    const nodeVolts: Record<string, number | null> = {};
    for (const n of allNodes) {
      const r = rootOf(n);
      nodeVolts[n] = volts.has(r) ? volts.get(r)! * scale : null;
    }

    for (let i = 0; i < net.components.length; i++) {
      const c = net.components[i];
      if (!c.plugged) continue;
      const va = nodeVolts[c.a], vb = nodeVolts[c.b];
      if (va === null || vb === null || va === undefined || vb === undefined) {
        branches[i].currentMA = 0;
        continue;
      }
      branches[i].currentMA = (va - vb) / c.ohms * 1000;
    }

    return { kind: 'ok', ohms: rEq, branches, nodeVolts };
  }

  /** 便于展示：把测量结果格式化成带单位的字符串（Ω 一律不换算成 kΩ，避免单位混用） */
  export function formatOhms(ohms: number): string {
    if (ohms === Infinity) return '∞（开路）';
    if (ohms === 0) return '0 Ω（导线直连）';
    return ohms.toFixed(2) + ' Ω';
  }
}
