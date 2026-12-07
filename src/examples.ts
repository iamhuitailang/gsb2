/**
 * 内置例子：图数据（坐标）+ 电学数据（节点连接）放在一起。
 * 节点用字符串命名；导线 wires 把若干节点并成同一电位（对应要求 3）。
 * 交叉是否连接：dots = 有连接（画实心点），hops = 无连接（画跨桥）。
 */
namespace Examples {
  export interface ResistorDef {
    id: string;
    ohms: number;      // Ω
    a: string; b: string; // 两端节点名
    x: number; y: number; // 块中心坐标
    vertical?: boolean;
  }
  export interface WireDef {
    nodes: string[];        // 这条导线短接的节点名
    path: [number, number][];
  }
  export interface ClipDef { node: string; label: string; x: number; y: number; }
  export interface Pt { x: number; y: number; }

  export interface ExampleDef {
    id: string;
    title: string;
    note: string;
    width: number;
    height: number;
    resistors: ResistorDef[];
    wires: WireDef[];
    clips: ClipDef[];
    dots: Pt[];   // 交叉/T 型处有连接
    hops: Pt[];   // 交叉处无连接（竖线跨过横线）
  }

  const R = (id: string, ohms: number, a: string, b: string,
             x: number, y: number, vertical = false): ResistorDef =>
    ({ id, ohms, a, b, x, y, vertical });

  export const ALL: ExampleDef[] = [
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
        { x: 40, y: 160 },    // A 处 T 型相连
        { x: 170, y: 160 },   // M 处 T 型相连
        { x: 170, y: 140 },   // 交叉相连（圆点）
      ],
      hops: [
        { x: 320, y: 160 },   // 交叉不相连（跨桥）
      ],
    },
  ];

  export function byId(id: string): ExampleDef {
    const e = ALL.find(x => x.id === id);
    if (!e) throw new Error('未知例子: ' + id);
    return e;
  }

  /** 由图数据生成电学网络（plugged 状态另由调用方维护） */
  export function toNet(def: ExampleDef, plugged: Record<string, boolean>): Circuit.Net {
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

  /* ---------- 预期值（供核对页使用） ---------- */

  export type ExpectOhms = number | 'open' | 'short';

  export interface ExpectEntry {
    example: string;          // ExampleDef.id
    unplug?: string[];        // 先拔出这些电阻块
    p1: string; p2: string;   // 测试点标号（用夹子 label 之外的节点名也行，这里用节点名）
    expect: ExpectOhms;
    comment?: string;
  }

  /** 预期等效电阻表：核对页逐条重算并比对；每条都会自动加测反向端点 */
  export const EXPECTED: ExpectEntry[] = [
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

  /** 预期支路读数：统一测试条件下某支路的电流（mA） */
  export interface ExpectBranch {
    example: string;
    p1: string; p2: string;
    branch: string;
    expectMA: number;
    comment?: string;
  }

  export const EXPECTED_BRANCHES: ExpectBranch[] = [
    { example: 'bridgeBalanced', p1: 'L', p2: 'R', branch: 'R5', expectMA: 0, comment: '平衡：中间支路无读数' },
    { example: 'bridgeUnbalanced', p1: 'L', p2: 'R', branch: 'R5', expectMA: 150 / 13, comment: '失衡：中间支路有读数 ≈ 11.54 mA' },
    { example: 'series23', p1: 'A', p2: 'B', branch: 'R1', expectMA: 300, comment: '1.5 V / 5 Ω = 0.3 A' },
    { example: 'parallel66', p1: 'A', p2: 'B', branch: 'R1', expectMA: 250, comment: '1.5 V / 6 Ω = 0.25 A' },
  ];
}
