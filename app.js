"use strict";
/**
 * 电路求解核心：纯数据、纯函数，不依赖 DOM。
 * 模型：电阻块（可拔插）+ 理想导线（把若干节点并成同一电位）。
 * 求解：节点电压法。统一测试条件 = 在两个测试夹子之间施加 TEST_VOLTS 直流电压。
 */
var Circuit;
(function (Circuit) {
    /** 统一测试条件：测试电压（伏特）。全站电流读数都以它为准，单位 mA。 */
    Circuit.TEST_VOLTS = 1.5;
    class UnionFind {
        constructor() {
            this.parent = {};
        }
        find(x) {
            if (!(x in this.parent))
                this.parent[x] = x;
            let r = x;
            while (this.parent[r] !== r)
                r = this.parent[r];
            while (this.parent[x] !== r) {
                const n = this.parent[x];
                this.parent[x] = r;
                x = n;
            }
            return r;
        }
        union(a, b) {
            this.parent[this.find(a)] = this.find(b);
        }
    }
    /** 高斯消元（部分主元），解 Ax=b */
    function solveLinear(A, b) {
        const n = b.length;
        const M = A.map((row, i) => row.concat(b[i]));
        for (let col = 0; col < n; col++) {
            let piv = col;
            for (let r = col + 1; r < n; r++) {
                if (Math.abs(M[r][col]) > Math.abs(M[piv][col]))
                    piv = r;
            }
            if (Math.abs(M[piv][col]) < 1e-12) {
                throw new Error('奇异矩阵：存在悬空子网络');
            }
            if (piv !== col) {
                const t = M[piv];
                M[piv] = M[col];
                M[col] = t;
            }
            for (let r = col + 1; r < n; r++) {
                const f = M[r][col] / M[col][col];
                if (f === 0)
                    continue;
                for (let c = col; c <= n; c++)
                    M[r][c] -= f * M[col][c];
            }
        }
        const x = new Array(n).fill(0);
        for (let r = n - 1; r >= 0; r--) {
            let s = M[r][n];
            for (let c = r + 1; c < n; c++)
                s -= M[r][c] * x[c];
            x[r] = s / M[r][r];
        }
        return x;
    }
    /**
     * 测量 p1、p2 两个节点（原始标号即可，导线并点会自动归并）之间的等效电阻，
     * 并给出统一测试条件（TEST_VOLTS）下每条支路的电流读数。
     */
    function measure(net, p1, p2) {
        var _a;
        const uf = new UnionFind();
        const allNodes = new Set();
        for (const c of net.components) {
            allNodes.add(c.a);
            allNodes.add(c.b);
        }
        for (const j of net.joins)
            for (const n of j)
                allNodes.add(n);
        allNodes.add(p1);
        allNodes.add(p2);
        for (const n of allNodes)
            uf.find(n);
        for (const j of net.joins) {
            for (let i = 1; i < j.length; i++)
                uf.union(j[0], j[i]);
        }
        const branches = net.components.map(c => ({
            id: c.id, label: c.label, ohms: c.ohms, plugged: c.plugged, currentMA: null,
        }));
        const r1 = uf.find(p1);
        const r2 = uf.find(p2);
        // 两点被导线直接相连：等效 0 Ω，无法施加测试电压
        if (r1 === r2) {
            return { kind: 'short', ohms: 0, branches, nodeVolts: {} };
        }
        const plugged = net.components.filter(c => c.plugged);
        const rootOf = (n) => uf.find(n);
        // 连通分量（只含已插入的电阻；被导线短接的电阻两端同电位，直接无电流）
        const adj = new Map();
        const addAdj = (a, b) => {
            let l = adj.get(a);
            if (!l) {
                l = [];
                adj.set(a, l);
            }
            l.push(b);
        };
        for (const c of plugged) {
            const ra = rootOf(c.a), rb = rootOf(c.b);
            if (ra === rb)
                continue;
            addAdj(ra, rb);
            addAdj(rb, ra);
        }
        const seen = new Set([r1]);
        const stack = [r1];
        while (stack.length) {
            const n = stack.pop();
            for (const m of (_a = adj.get(n)) !== null && _a !== void 0 ? _a : []) {
                if (!seen.has(m)) {
                    seen.add(m);
                    stack.push(m);
                }
            }
        }
        // 开路：两点之间没有通路
        if (!seen.has(r2)) {
            return { kind: 'open', ohms: Infinity, branches, nodeVolts: {} };
        }
        // 只在 p1 所在连通分量上建方程，悬空子网络不参与（其节点电位记 null）
        const keep = [...seen].filter(n => n !== r2);
        const kidx = new Map();
        keep.forEach((n, i) => kidx.set(n, i));
        const K = keep.length;
        const G = Array.from({ length: K }, () => new Array(K).fill(0));
        const rhs = new Array(K).fill(0);
        for (const c of plugged) {
            const ra = rootOf(c.a), rb = rootOf(c.b);
            if (ra === rb || !seen.has(ra))
                continue;
            const g = 1 / c.ohms;
            const ia = kidx.get(ra), ib = kidx.get(rb);
            if (ia !== undefined)
                G[ia][ia] += g;
            if (ib !== undefined)
                G[ib][ib] += g;
            if (ia !== undefined && ib !== undefined) {
                G[ia][ib] -= g;
                G[ib][ia] -= g;
            }
        }
        rhs[kidx.get(r1)] = 1; // 注入 1 A，r2 接地；解出的 V(r1) 数值上就是等效电阻
        const v = solveLinear(G, rhs);
        const volts = new Map();
        keep.forEach((n, i) => volts.set(n, v[i]));
        volts.set(r2, 0);
        const rEq = volts.get(r1);
        const scale = Circuit.TEST_VOLTS / rEq; // 归一到统一测试电压
        const nodeVolts = {};
        for (const n of allNodes) {
            const r = rootOf(n);
            nodeVolts[n] = volts.has(r) ? volts.get(r) * scale : null;
        }
        for (let i = 0; i < net.components.length; i++) {
            const c = net.components[i];
            if (!c.plugged)
                continue;
            const va = nodeVolts[c.a], vb = nodeVolts[c.b];
            if (va === null || vb === null || va === undefined || vb === undefined) {
                branches[i].currentMA = 0;
                continue;
            }
            branches[i].currentMA = (va - vb) / c.ohms * 1000;
        }
        return { kind: 'ok', ohms: rEq, branches, nodeVolts };
    }
    Circuit.measure = measure;
    /** 便于展示：把测量结果格式化成带单位的字符串（Ω 一律不换算成 kΩ，避免单位混用） */
    function formatOhms(ohms) {
        if (ohms === Infinity)
            return '∞（开路）';
        if (ohms === 0)
            return '0 Ω（导线直连）';
        return ohms.toFixed(2) + ' Ω';
    }
    Circuit.formatOhms = formatOhms;
})(Circuit || (Circuit = {}));
/**
 * 内置例子：图数据（坐标）+ 电学数据（节点连接）放在一起。
 * 节点用字符串命名；导线 wires 把若干节点并成同一电位（对应要求 3）。
 * 交叉是否连接：dots = 有连接（画实心点），hops = 无连接（画跨桥）。
 */
var Examples;
(function (Examples) {
    const R = (id, ohms, a, b, x, y, vertical = false) => ({ id, ohms, a, b, x, y, vertical });
    Examples.ALL = [
        {
            id: 'series23',
            title: '例 1 · 基本串联：2 Ω + 3 Ω',
            note: '两个电阻块首尾相接。测 A–B 应为 5 Ω；换方向（B–A）读数不变。拔出任意一块，A–B 变为开路。',
            width: 400, height: 160,
            resistors: [
                R('R1', 2, 'A', 'M', 95, 80),
                R('R2', 3, 'M', 'B', 245, 80),
            ],
            wires: [
                { nodes: ['A'], path: [[40, 80], [60, 80]] },
                { nodes: ['M'], path: [[130, 80], [210, 80]] },
                { nodes: ['B'], path: [[280, 80], [320, 80]] },
            ],
            clips: [
                { node: 'A', label: 'A', x: 40, y: 80 },
                { node: 'M', label: 'M', x: 170, y: 80 },
                { node: 'B', label: 'B', x: 320, y: 80 },
            ],
            dots: [],
            hops: [],
        },
        {
            id: 'parallel66',
            title: '例 2 · 基本并联：两个 6 Ω',
            note: '两块 6 Ω 并接在同一对节点之间。测 A–B 应为 3 Ω；拔出一块后变为 6 Ω。',
            width: 400, height: 220,
            resistors: [
                R('R1', 6, 'A', 'B', 200, 60),
                R('R2', 6, 'A', 'B', 200, 160),
            ],
            wires: [
                { nodes: ['A'], path: [[100, 60], [100, 160]] },
                { nodes: ['B'], path: [[300, 60], [300, 160]] },
                { nodes: ['A'], path: [[100, 60], [165, 60]] },
                { nodes: ['B'], path: [[235, 60], [300, 60]] },
                { nodes: ['A'], path: [[100, 160], [165, 160]] },
                { nodes: ['B'], path: [[235, 160], [300, 160]] },
                { nodes: ['A'], path: [[60, 110], [100, 110]] },
                { nodes: ['B'], path: [[300, 110], [340, 110]] },
            ],
            clips: [
                { node: 'A', label: 'A', x: 60, y: 110 },
                { node: 'B', label: 'B', x: 340, y: 110 },
            ],
            dots: [{ x: 100, y: 110 }, { x: 300, y: 110 }],
            hops: [],
        },
        {
            id: 'mix',
            title: '例 3 · 混联：4 Ω 串联（6 Ω ∥ 3 Ω）',
            note: 'R2、R3 并联后再与 R1 串联。A–B 应为 4 + 2 = 6 Ω，A–C 为 4 Ω，C–B 为 2 Ω。',
            width: 420, height: 200,
            resistors: [
                R('R1', 4, 'A', 'C', 95, 100),
                R('R2', 6, 'C', 'B', 215, 60),
                R('R3', 3, 'C', 'B', 215, 140),
            ],
            wires: [
                { nodes: ['A'], path: [[40, 100], [60, 100]] },
                { nodes: ['C'], path: [[130, 100], [160, 100]] },
                { nodes: ['C'], path: [[160, 60], [160, 140]] },
                { nodes: ['C'], path: [[160, 60], [180, 60]] },
                { nodes: ['B'], path: [[250, 60], [280, 60]] },
                { nodes: ['C'], path: [[160, 140], [180, 140]] },
                { nodes: ['B'], path: [[250, 140], [280, 140]] },
                { nodes: ['B'], path: [[280, 60], [280, 140]] },
                { nodes: ['B'], path: [[280, 100], [320, 100]] },
            ],
            clips: [
                { node: 'A', label: 'A', x: 40, y: 100 },
                { node: 'C', label: 'C', x: 145, y: 100 },
                { node: 'B', label: 'B', x: 320, y: 100 },
            ],
            dots: [{ x: 160, y: 100 }, { x: 280, y: 100 }],
            hops: [],
        },
        {
            id: 'bridgeBalanced',
            title: '例 4 · 平衡电桥（四臂都是 10 Ω）',
            note: '四臂相等，C、D 两点等电位，中间支路 R5 无读数（0.00 mA）。A–B 应为 10 Ω。试着拔出任意一臂，平衡被打破，中间支路立刻有读数。',
            width: 400, height: 220,
            resistors: [
                R('R1', 10, 'L', 'T', 125, 50),
                R('R2', 10, 'T', 'R', 275, 50),
                R('R3', 10, 'L', 'D', 125, 170),
                R('R4', 10, 'D', 'R', 275, 170),
                R('R5', 10, 'T', 'D', 200, 112, true),
            ],
            wires: [
                { nodes: ['L'], path: [[60, 50], [60, 170]] },
                { nodes: ['R'], path: [[340, 50], [340, 170]] },
                { nodes: ['L'], path: [[60, 50], [90, 50]] },
                { nodes: ['T'], path: [[160, 50], [240, 50]] },
                { nodes: ['R'], path: [[310, 50], [340, 50]] },
                { nodes: ['L'], path: [[60, 170], [90, 170]] },
                { nodes: ['D'], path: [[160, 170], [240, 170]] },
                { nodes: ['R'], path: [[310, 170], [340, 170]] },
                { nodes: ['T'], path: [[200, 50], [200, 85]] },
                { nodes: ['D'], path: [[200, 140], [200, 170]] },
            ],
            clips: [
                { node: 'L', label: 'A', x: 60, y: 110 },
                { node: 'R', label: 'B', x: 340, y: 110 },
                { node: 'T', label: 'C', x: 200, y: 50 },
                { node: 'D', label: 'D', x: 200, y: 170 },
            ],
            dots: [{ x: 200, y: 50 }, { x: 200, y: 170 }],
            hops: [],
        },
        {
            id: 'bridgeUnbalanced',
            title: '例 5 · 失衡电桥（R4 换成 20 Ω）',
            note: '与例 4 相比只把 R4 换成 20 Ω，C、D 不再等电位，中间支路 R5 由无读数变成有读数。A–B 应为 130/11 ≈ 11.82 Ω。',
            width: 400, height: 220,
            resistors: [
                R('R1', 10, 'L', 'T', 125, 50),
                R('R2', 10, 'T', 'R', 275, 50),
                R('R3', 10, 'L', 'D', 125, 170),
                R('R4', 20, 'D', 'R', 275, 170),
                R('R5', 10, 'T', 'D', 200, 112, true),
            ],
            wires: [
                { nodes: ['L'], path: [[60, 50], [60, 170]] },
                { nodes: ['R'], path: [[340, 50], [340, 170]] },
                { nodes: ['L'], path: [[60, 50], [90, 50]] },
                { nodes: ['T'], path: [[160, 50], [240, 50]] },
                { nodes: ['R'], path: [[310, 50], [340, 50]] },
                { nodes: ['L'], path: [[60, 170], [90, 170]] },
                { nodes: ['D'], path: [[160, 170], [240, 170]] },
                { nodes: ['R'], path: [[310, 170], [340, 170]] },
                { nodes: ['T'], path: [[200, 50], [200, 85]] },
                { nodes: ['D'], path: [[200, 140], [200, 170]] },
            ],
            clips: [
                { node: 'L', label: 'A', x: 60, y: 110 },
                { node: 'R', label: 'B', x: 340, y: 110 },
                { node: 'T', label: 'C', x: 200, y: 50 },
                { node: 'D', label: 'D', x: 200, y: 170 },
            ],
            dots: [{ x: 200, y: 50 }, { x: 200, y: 170 }],
            hops: [],
        },
        {
            id: 'dangling',
            title: '例 6 · 悬空支路 · 导线并点 · 交叉线',
            note: 'R3 一端悬空（Dead-end），不影响 A–B 的 10 Ω。导线把 E 并到 A、把 F/G 并到 M：选哪个标号测都一样（A–E = 0 Ω）。交叉处有圆点 = 相连，有跨桥 = 不相连。拔出 R3 后 D 彻底悬空，D 到任何点都是开路。',
            width: 420, height: 250,
            resistors: [
                R('R1', 5, 'A', 'M', 95, 160),
                R('R2', 5, 'M', 'B', 225, 160),
                R('R3', 8, 'M', 'D', 170, 80, true),
            ],
            wires: [
                { nodes: ['A'], path: [[40, 160], [60, 160]] },
                { nodes: ['M'], path: [[130, 160], [190, 160]] },
                { nodes: ['B'], path: [[260, 160], [340, 160]] },
                // 悬空支路：M 向上经 R3 到 D，D 是自由端
                { nodes: ['M'], path: [[170, 160], [170, 100]] },
                { nodes: ['D'], path: [[170, 60], [170, 40]] },
                // F–G 导线横穿悬空支路的导线，交叉处有圆点 = 相连，F、G 都并到 M
                { nodes: ['M', 'F', 'G'], path: [[100, 140], [240, 140]] },
                // E 导线：从 A 向下、向右、再向上，与主路横线交叉处有跨桥 = 不相连
                { nodes: ['A', 'E'], path: [[40, 160], [40, 210], [320, 210], [320, 120]] },
            ],
            clips: [
                { node: 'A', label: 'A', x: 40, y: 160 },
                { node: 'B', label: 'B', x: 340, y: 160 },
                { node: 'M', label: 'M', x: 148, y: 160 },
                { node: 'D', label: 'D', x: 170, y: 40 },
                { node: 'E', label: 'E', x: 320, y: 120 },
                { node: 'F', label: 'F', x: 100, y: 140 },
                { node: 'G', label: 'G', x: 240, y: 140 },
            ],
            dots: [
                { x: 40, y: 160 }, // A 处 T 型相连
                { x: 170, y: 160 }, // M 处 T 型相连
                { x: 170, y: 140 }, // 交叉相连（圆点）
            ],
            hops: [
                { x: 320, y: 160 }, // 交叉不相连（跨桥）
            ],
        },
    ];
    function byId(id) {
        const e = Examples.ALL.find(x => x.id === id);
        if (!e)
            throw new Error('未知例子: ' + id);
        return e;
    }
    Examples.byId = byId;
    /** 由图数据生成电学网络（plugged 状态另由调用方维护） */
    function toNet(def, plugged) {
        return {
            components: def.resistors.map(r => ({
                id: r.id,
                label: `${r.id} · ${r.ohms} Ω`,
                ohms: r.ohms,
                a: r.a,
                b: r.b,
                plugged: plugged[r.id] !== false,
            })),
            joins: def.wires.filter(w => w.nodes.length > 1).map(w => w.nodes.slice()),
        };
    }
    Examples.toNet = toNet;
    /** 预期等效电阻表：核对页逐条重算并比对；每条都会自动加测反向端点 */
    Examples.EXPECTED = [
        // 例 1：串联 2 + 3
        { example: 'series23', p1: 'A', p2: 'B', expect: 5 },
        { example: 'series23', p1: 'A', p2: 'M', expect: 2 },
        { example: 'series23', p1: 'M', p2: 'B', expect: 3 },
        { example: 'series23', unplug: ['R1'], p1: 'A', p2: 'B', expect: 'open', comment: '拔出 R1 后主路断开' },
        // 例 2：两个 6 Ω 并联
        { example: 'parallel66', p1: 'A', p2: 'B', expect: 3 },
        { example: 'parallel66', unplug: ['R1'], p1: 'A', p2: 'B', expect: 6, comment: '拔出一块后只剩一个 6 Ω' },
        // 例 3：混联
        { example: 'mix', p1: 'A', p2: 'B', expect: 6 },
        { example: 'mix', p1: 'A', p2: 'C', expect: 4 },
        { example: 'mix', p1: 'C', p2: 'B', expect: 2 },
        // 例 4：平衡电桥
        { example: 'bridgeBalanced', p1: 'L', p2: 'R', expect: 10 },
        { example: 'bridgeBalanced', p1: 'T', p2: 'D', expect: 5, comment: '10 ∥ 20 ∥ 20 = 5 Ω' },
        // 例 5：失衡电桥
        { example: 'bridgeUnbalanced', p1: 'L', p2: 'R', expect: 130 / 11, comment: '130/11 ≈ 11.82 Ω' },
        // 例 6：悬空支路 / 并点 / 交叉
        { example: 'dangling', p1: 'A', p2: 'B', expect: 10 },
        { example: 'dangling', p1: 'E', p2: 'B', expect: 10, comment: 'E 与 A 是同一点' },
        { example: 'dangling', p1: 'A', p2: 'E', expect: 'short', comment: '导线直连 = 0 Ω' },
        { example: 'dangling', p1: 'F', p2: 'B', expect: 5, comment: 'F、G 与 M 是同一点' },
        { example: 'dangling', p1: 'G', p2: 'B', expect: 5 },
        { example: 'dangling', p1: 'A', p2: 'M', expect: 5 },
        { example: 'dangling', p1: 'D', p2: 'M', expect: 8 },
        { example: 'dangling', p1: 'D', p2: 'A', expect: 13, comment: '8 + 5' },
        { example: 'dangling', p1: 'D', p2: 'B', expect: 13, comment: '8 + 5' },
        { example: 'dangling', unplug: ['R3'], p1: 'D', p2: 'A', expect: 'open', comment: '拔出 R3 后 D 悬空' },
        { example: 'dangling', unplug: ['R3'], p1: 'A', p2: 'B', expect: 10, comment: '悬空支路不影响主路' },
    ];
    Examples.EXPECTED_BRANCHES = [
        { example: 'bridgeBalanced', p1: 'L', p2: 'R', branch: 'R5', expectMA: 0, comment: '平衡：中间支路无读数' },
        { example: 'bridgeUnbalanced', p1: 'L', p2: 'R', branch: 'R5', expectMA: 150 / 13, comment: '失衡：中间支路有读数 ≈ 11.54 mA' },
        { example: 'series23', p1: 'A', p2: 'B', branch: 'R1', expectMA: 300, comment: '1.5 V / 5 Ω = 0.3 A' },
        { example: 'parallel66', p1: 'A', p2: 'B', branch: 'R1', expectMA: 250, comment: '1.5 V / 6 Ω = 0.25 A' },
    ];
})(Examples || (Examples = {}));
/**
 * 核对逻辑：按预期值表逐条重算并比对。核对页（浏览器）和 Node 自测都用它。
 */
var Verify;
(function (Verify) {
    function kindOf(m) {
        return m.kind === 'ok' ? m.ohms : m.kind;
    }
    function match(actual, expect) {
        if (expect === 'open')
            return actual === 'open';
        if (expect === 'short')
            return actual === 'short';
        if (typeof actual !== 'number')
            return false;
        const tol = Math.max(0.005, Math.abs(expect) * 0.005);
        return Math.abs(actual - expect) <= tol;
    }
    function netFor(entry) {
        var _a;
        const def = Examples.byId(entry.example);
        const plugged = {};
        for (const id of (_a = entry.unplug) !== null && _a !== void 0 ? _a : [])
            plugged[id] = false;
        return { def, net: Examples.toNet(def, plugged) };
    }
    function runOhms(entry) {
        const { net } = netFor(entry);
        const fwd = Circuit.measure(net, entry.p1, entry.p2);
        const rev = Circuit.measure(net, entry.p2, entry.p1);
        const actual = kindOf(fwd);
        const revActual = kindOf(rev);
        let reversePass;
        if (typeof actual === 'number' && typeof revActual === 'number') {
            reversePass = Math.abs(actual - revActual) < 1e-9;
        }
        else {
            reversePass = actual === revActual;
        }
        return { entry, actual, pass: match(actual, entry.expect), reversePass };
    }
    Verify.runOhms = runOhms;
    function runBranch(entry) {
        const def = Examples.byId(entry.example);
        const m = Circuit.measure(Examples.toNet(def, {}), entry.p1, entry.p2);
        const b = m.branches.find(x => x.id === entry.branch);
        const actualMA = b && b.currentMA !== null ? Math.abs(b.currentMA) : null;
        const tol = Math.max(0.01, Math.abs(entry.expectMA) * 0.005);
        const pass = actualMA !== null && Math.abs(actualMA - entry.expectMA) <= tol;
        return { entry, actualMA, pass };
    }
    Verify.runBranch = runBranch;
    function fmtActual(a) {
        if (a === 'open')
            return '∞（开路）';
        if (a === 'short')
            return '0 Ω（导线直连）';
        return a.toFixed(2) + ' Ω';
    }
    Verify.fmtActual = fmtActual;
    function fmtExpect(e) {
        if (e === 'open')
            return '∞（开路）';
        if (e === 'short')
            return '0 Ω（导线直连）';
        return e.toFixed(2) + ' Ω';
    }
    Verify.fmtExpect = fmtExpect;
})(Verify || (Verify = {}));
/** 核对页渲染 */
var ExpectedPage;
(function (ExpectedPage) {
    function boot() {
        var _a, _b, _c;
        const root = document.getElementById('expected');
        if (!root)
            return;
        const h = document.createElement('h2');
        h.textContent = '一、等效电阻预期值（每条同时校验端点换方向读数不变）';
        root.appendChild(h);
        const table = document.createElement('table');
        table.className = 'expected';
        table.innerHTML =
            '<tr><th>例子</th><th>操作</th><th>测试点</th><th>预期</th>' +
                '<th>实测</th><th>反向实测</th><th>结论</th><th>备注</th></tr>';
        let allPass = true;
        for (const entry of Examples.EXPECTED) {
            const r = Verify.runOhms(entry);
            const def = Examples.byId(entry.example);
            const plugged = {};
            for (const id of (_a = entry.unplug) !== null && _a !== void 0 ? _a : [])
                plugged[id] = false;
            const rev = Circuit.measure(Examples.toNet(def, plugged), entry.p2, entry.p1);
            const ok = r.pass && r.reversePass;
            allPass = allPass && ok;
            const tr = document.createElement('tr');
            tr.className = ok ? 'pass' : 'fail';
            const label = (n) => { var _a, _b; return (_b = (_a = def.clips.find(c => c.node === n)) === null || _a === void 0 ? void 0 : _a.label) !== null && _b !== void 0 ? _b : n; };
            tr.innerHTML =
                `<td>${def.title}</td>` +
                    `<td>${entry.unplug ? '拔出 ' + entry.unplug.join('、') : '全部插入'}</td>` +
                    `<td>${label(entry.p1)} ↔ ${label(entry.p2)}</td>` +
                    `<td>${Verify.fmtExpect(entry.expect)}</td>` +
                    `<td>${Verify.fmtActual(r.actual)}</td>` +
                    `<td>${Verify.fmtActual(rev.kind === 'ok' ? rev.ohms : rev.kind)}</td>` +
                    `<td>${ok ? '✓ 一致' : '✗ 不符'}</td>` +
                    `<td>${(_b = entry.comment) !== null && _b !== void 0 ? _b : ''}</td>`;
            table.appendChild(tr);
        }
        root.appendChild(table);
        const h2 = document.createElement('h2');
        h2.textContent = `二、支路读数预期值（统一测试条件：${Circuit.TEST_VOLTS} V，单位 mA）`;
        root.appendChild(h2);
        const table2 = document.createElement('table');
        table2.className = 'expected';
        table2.innerHTML =
            '<tr><th>例子</th><th>测试点</th><th>支路</th><th>预期读数</th><th>实测读数</th><th>结论</th><th>备注</th></tr>';
        for (const entry of Examples.EXPECTED_BRANCHES) {
            const r = Verify.runBranch(entry);
            const def = Examples.byId(entry.example);
            allPass = allPass && r.pass;
            const label = (n) => { var _a, _b; return (_b = (_a = def.clips.find(c => c.node === n)) === null || _a === void 0 ? void 0 : _a.label) !== null && _b !== void 0 ? _b : n; };
            const tr = document.createElement('tr');
            tr.className = r.pass ? 'pass' : 'fail';
            tr.innerHTML =
                `<td>${def.title}</td>` +
                    `<td>${label(entry.p1)} ↔ ${label(entry.p2)}</td>` +
                    `<td>${entry.branch}</td>` +
                    `<td>${entry.expectMA.toFixed(2)} mA</td>` +
                    `<td>${r.actualMA === null ? '—' : r.actualMA.toFixed(2) + ' mA'}</td>` +
                    `<td>${r.pass ? '✓ 一致' : '✗ 不符'}</td>` +
                    `<td>${(_c = entry.comment) !== null && _c !== void 0 ? _c : ''}</td>`;
            table2.appendChild(tr);
        }
        root.appendChild(table2);
        const summary = document.createElement('p');
        summary.className = allPass ? 'summary pass' : 'summary fail';
        summary.textContent = allPass ? '全部预期值核对通过 ✓' : '存在不一致项，请检查 ✗';
        root.insertBefore(summary, root.firstChild);
    }
    ExpectedPage.boot = boot;
})(ExpectedPage || (ExpectedPage = {}));
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => ExpectedPage.boot());
    }
    else {
        ExpectedPage.boot();
    }
}
/**
 * 主页面：把每个内置例子渲染成一张可交互的图（SVG）+ 读数面板。
 * 交互：点电阻块 = 拔/插；点夹子 = 选两个测试点。
 */
var Main;
(function (Main) {
    const SVGNS = 'http://www.w3.org/2000/svg';
    function el(tag, attrs) {
        const e = document.createElementNS(SVGNS, tag);
        for (const k in attrs)
            e.setAttribute(k, String(attrs[k]));
        return e;
    }
    const BLOCK_W = 70, BLOCK_H = 26;
    function renderExample(state) {
        const { def } = state;
        const svg = state.svg;
        while (svg.firstChild)
            svg.removeChild(svg.firstChild);
        svg.setAttribute('viewBox', `0 0 ${def.width} ${def.height}`);
        // 导线
        for (const w of def.wires) {
            const pts = w.path.map(p => p.join(',')).join(' ');
            svg.appendChild(el('polyline', {
                points: pts, fill: 'none', stroke: '#444', 'stroke-width': 2,
                'stroke-linejoin': 'round', 'stroke-linecap': 'round',
            }));
        }
        // 交叉不相连：跨桥（先擦掉竖线一小段，再画拱）
        for (const h of def.hops) {
            svg.appendChild(el('line', {
                x1: h.x, y1: h.y - 9, x2: h.x, y2: h.y + 9,
                stroke: '#fff', 'stroke-width': 5,
            }));
            svg.appendChild(el('path', {
                d: `M ${h.x} ${h.y - 8} A 8 8 0 0 1 ${h.x} ${h.y + 8}`,
                fill: 'none', stroke: '#444', 'stroke-width': 2,
            }));
        }
        // 交叉/T 型相连：实心点
        for (const d of def.dots) {
            svg.appendChild(el('circle', { cx: d.x, cy: d.y, r: 4, fill: '#444' }));
        }
        // 电阻块（可拔插）
        for (const r of def.resistors) {
            const on = state.plugged[r.id] !== false;
            const g = el('g', { cursor: 'pointer' });
            g.appendChild(el('title', {}));
            g.firstChild.textContent = on ? '点击拔出' : '点击插回';
            const w = r.vertical ? BLOCK_H : BLOCK_W;
            const h = r.vertical ? BLOCK_W : BLOCK_H;
            const x0 = r.x - w / 2, y0 = r.y - h / 2;
            if (!on) {
                // 插座虚线框（原位）
                g.appendChild(el('rect', {
                    x: x0, y: y0, width: w, height: h, rx: 4,
                    fill: 'none', stroke: '#bbb', 'stroke-dasharray': '4 3',
                }));
            }
            const lift = on ? 0 : -14;
            const block = el('g', { transform: `translate(0 ${lift})` });
            block.appendChild(el('rect', {
                x: x0, y: y0, width: w, height: h, rx: 4,
                fill: on ? '#fff4d6' : '#f5f5f5',
                stroke: on ? '#8a6d1a' : '#aaa',
                'stroke-width': 1.5,
                'stroke-dasharray': on ? 'none' : '5 3',
                opacity: on ? 1 : 0.75,
            }));
            const t1 = el('text', {
                x: r.x, y: r.y - 1, 'text-anchor': 'middle',
                'font-size': 11, fill: on ? '#333' : '#999',
            });
            t1.textContent = r.id;
            const t2 = el('text', {
                x: r.x, y: r.y + 11, 'text-anchor': 'middle',
                'font-size': 11, 'font-weight': 'bold', fill: on ? '#333' : '#999',
            });
            t2.textContent = `${r.ohms} Ω`;
            block.appendChild(t1);
            block.appendChild(t2);
            g.appendChild(block);
            g.addEventListener('click', () => {
                state.plugged[r.id] = !on;
                update(state);
            });
            svg.appendChild(g);
        }
        // 测试夹子
        for (const c of def.clips) {
            const selIdx = state.selected.indexOf(c.node);
            const g = el('g', { cursor: 'pointer' });
            const fill = selIdx === 0 ? '#d32f2f' : selIdx === 1 ? '#1a1a1a' : '#fff';
            g.appendChild(el('circle', {
                cx: c.x, cy: c.y, r: 8,
                fill, stroke: '#333', 'stroke-width': 1.5,
            }));
            if (selIdx >= 0) {
                const tag = el('text', {
                    x: c.x, y: c.y + 3.5, 'text-anchor': 'middle',
                    'font-size': 9, fill: '#fff', 'font-weight': 'bold',
                });
                tag.textContent = selIdx === 0 ? '红' : '黑';
                g.appendChild(tag);
            }
            const label = el('text', {
                x: c.x + 12, y: c.y - 8, 'font-size': 13,
                'font-weight': 'bold', fill: '#1565c0',
            });
            label.textContent = c.label;
            g.appendChild(label);
            g.addEventListener('click', () => {
                const i = state.selected.indexOf(c.node);
                if (i >= 0)
                    state.selected.splice(i, 1);
                else {
                    state.selected.push(c.node);
                    if (state.selected.length > 2)
                        state.selected.shift();
                }
                update(state);
            });
            svg.appendChild(g);
        }
    }
    function clipLabel(def, node) {
        const c = def.clips.find(k => k.node === node);
        return c ? c.label : node;
    }
    function renderPanel(state) {
        var _a, _b;
        const { def } = state;
        const panel = state.panel;
        panel.innerHTML = '';
        const cond = document.createElement('div');
        cond.className = 'cond';
        cond.textContent = `统一测试条件：${Circuit.TEST_VOLTS} V 直流 · 电流单位 mA · 电阻单位 Ω`;
        panel.appendChild(cond);
        const selLine = document.createElement('div');
        selLine.className = 'sel-line';
        if (state.selected.length < 2) {
            selLine.textContent = state.selected.length === 0
                ? '请依次点击两个夹子作为测试点（红表笔、黑表笔）'
                : `红表笔已接 ${clipLabel(def, state.selected[0])}，请再选一个夹子`;
            panel.appendChild(selLine);
            return;
        }
        const [p1, p2] = state.selected;
        selLine.textContent = `测试点：${clipLabel(def, p1)} ↔ ${clipLabel(def, p2)}（换方向读数不变）`;
        panel.appendChild(selLine);
        const m = Circuit.measure(Examples.toNet(def, state.plugged), p1, p2);
        const res = document.createElement('div');
        res.className = 'result ' + m.kind;
        if (m.kind === 'ok') {
            res.textContent = `等效电阻 R = ${m.ohms.toFixed(2)} Ω`;
        }
        else if (m.kind === 'open') {
            res.textContent = '等效电阻 R = ∞（开路：两点间没有通路）';
        }
        else {
            res.textContent = '等效电阻 R = 0 Ω（两点被导线直接相连，无法施加测试电压）';
        }
        panel.appendChild(res);
        // 支路读数表
        const table = document.createElement('table');
        table.className = 'branches';
        table.innerHTML = '<tr><th>支路</th><th>阻值</th><th>状态</th><th>电流读数</th></tr>';
        for (const b of m.branches) {
            const tr = document.createElement('tr');
            const cur = !b.plugged ? '—'
                : m.kind !== 'ok' ? '—'
                    : ((_a = b.currentMA) !== null && _a !== void 0 ? _a : 0).toFixed(2) + ' mA';
            const status = b.plugged ? '已插入' : '已拔出';
            tr.innerHTML =
                `<td>${b.label}</td><td>${b.ohms} Ω</td>` +
                    `<td class="${b.plugged ? 'on' : 'off'}">${status}</td><td class="cur">${cur}</td>`;
            if (b.plugged && m.kind === 'ok' && Math.abs((_b = b.currentMA) !== null && _b !== void 0 ? _b : 0) < 0.005) {
                tr.className = 'zero';
                tr.title = '该支路无读数';
            }
            table.appendChild(tr);
        }
        panel.appendChild(table);
    }
    function update(state) {
        renderExample(state);
        renderPanel(state);
    }
    function boot() {
        const root = document.getElementById('app');
        if (!root)
            return;
        for (const def of Examples.ALL) {
            const section = document.createElement('section');
            section.className = 'example';
            const h = document.createElement('h2');
            h.textContent = def.title;
            section.appendChild(h);
            const note = document.createElement('p');
            note.className = 'note';
            note.textContent = def.note;
            section.appendChild(note);
            const body = document.createElement('div');
            body.className = 'body';
            const svg = document.createElementNS(SVGNS, 'svg');
            svg.setAttribute('width', String(def.width));
            svg.setAttribute('height', String(def.height));
            body.appendChild(svg);
            const side = document.createElement('div');
            side.className = 'side';
            const panel = document.createElement('div');
            panel.className = 'panel';
            side.appendChild(panel);
            const reset = document.createElement('button');
            reset.textContent = '全部插回 / 重选测试点';
            reset.addEventListener('click', () => {
                state.plugged = {};
                state.selected = [];
                update(state);
            });
            side.appendChild(reset);
            body.appendChild(side);
            section.appendChild(body);
            root.appendChild(section);
            const state = { def, plugged: {}, selected: [], svg, panel };
            update(state);
        }
    }
    Main.boot = boot;
})(Main || (Main = {}));
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => Main.boot());
    }
    else {
        Main.boot();
    }
}
/**
 * Node 自测：编译进 app.js，但只在无 DOM 的环境（node app.js）下运行。
 * 浏览器里这段不会执行。
 */
var SelfTest;
(function (SelfTest) {
    function run() {
        let allPass = true;
        for (const entry of Examples.EXPECTED) {
            const r = Verify.runOhms(entry);
            const ok = r.pass && r.reversePass;
            if (!ok)
                allPass = false;
            console.log((ok ? 'PASS' : 'FAIL') +
                ` [${entry.example}] ${entry.p1}-${entry.p2}` +
                (entry.unplug ? ` (unplug ${entry.unplug.join(',')})` : '') +
                ` expect=${Verify.fmtExpect(entry.expect)} actual=${Verify.fmtActual(r.actual)}` +
                (r.reversePass ? '' : ' [反向不一致!]'));
        }
        for (const entry of Examples.EXPECTED_BRANCHES) {
            const r = Verify.runBranch(entry);
            if (!r.pass)
                allPass = false;
            console.log((r.pass ? 'PASS' : 'FAIL') +
                ` [${entry.example}] ${entry.p1}-${entry.p2} ${entry.branch}` +
                ` expect=${entry.expectMA.toFixed(2)}mA actual=` +
                (r.actualMA === null ? '—' : r.actualMA.toFixed(2) + 'mA'));
        }
        console.log(allPass ? 'ALL PASS' : 'SOME FAILED');
        return allPass;
    }
    SelfTest.run = run;
})(SelfTest || (SelfTest = {}));
if (typeof document === 'undefined') {
    const ok = SelfTest.run();
    if (!ok)
        throw new Error('self test failed');
}
