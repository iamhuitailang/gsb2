/**
 * 内置试验场景（俯视图，单位 cm）。
 *
 * 布局：
 *  - A 板：横板（长 1200），正面朝下；走线从其板背（上方）出发，
 *    经左端绕到正面，再沿板前行——覆盖"背面不可读 → 拐弯后首次可读"。
 *  - B 板：竖板（长 900），正面朝左，与 A 板可读区在场地中部交叠，
 *    用于检查两块板视野交叠时仍分别判定。
 *  - C 板：小板、字高小，放在右侧，用于距离不达标样例。
 *  - Z1 展台：贴在 A 板正面一侧，恰好遮住 A 板约一半（对固定点 P3 而言）。
 *
 * 固定观察点 P0..P5 的期望结果见 test/scenario.samples.test.ts，
 * 数值均可按文件头规则手算复查。
 */

import { Board, Booth, RouteNode, Vec, v } from './geometry';

export const BOARDS: Board[] = [
  {
    id: 'A',
    label: 'A 板 · 字高 3cm',
    a: v(-600, 0),
    b: v(600, 0),
    normal: v(0, 1),
    letterHeight: 3,
  },
  {
    id: 'B',
    label: 'B 板 · 字高 4cm',
    a: v(1500, -500),
    b: v(1500, 400),
    normal: v(-1, 0),
    letterHeight: 4,
  },
  {
    id: 'C',
    label: 'C 板 · 字高 2cm',
    a: v(-300, 1000),
    b: v(200, 1000),
    normal: v(0, -1),
    letterHeight: 2,
  },
];

export const BOOTHS: Booth[] = [
  {
    // 贴 A 板正面、位于板中段：对 P3 的投影阴影把 A 板切成左/右两段
    id: 'Z1',
    label: '展台 Z1（遮住 A 板中段）',
    center: v(0, 130),
    halfWidth: 85,
    halfDepth: 100,
    angle: 0,
  },
];

/**
 * 走线：从 A 板板背（y=-300）起步，左行到 x=-850，
 * 拐弯绕过 A 板左端进入正面（y=300），再右行经过 B 板正面、
 * 最后折回走向 C 板正面。
 */
export const ROUTE: RouteNode[] = [
  { id: 'r0', pos: v(500, -300) },
  { id: 'r1', pos: v(-850, -300) },
  { id: 'r2', pos: v(-850, 300) },
  { id: 'r3', pos: v(620, 300) },
  { id: 'r4', pos: v(1200, 300) },
  { id: 'r5', pos: v(1200, 700) },
  { id: 'r6', pos: v(-50, 700) },
];

export interface FixedObservationPoint {
  id: string;
  label: string;
  pos: Vec;
  /** 试验页与小样中展示的人工说明 */
  expectation: string;
}

export const FIXED_POINTS: FixedObservationPoint[] = [
  {
    id: 'P0',
    label: 'P0 · A 板正后方',
    pos: v(-150, -250),
    expectation: 'A 在背面 → 不可读；B 距离 850 > 最大 800 → 不可读',
  },
  {
    id: 'P1',
    label: 'P1 · 绕板前的拐角（仍在背面）',
    pos: v(-850, -150),
    expectation: 'A 仍在背面 → 不可读；B 距离 1550 超距',
  },
  {
    id: 'P2',
    label: 'P2 · A 板左端正面',
    pos: v(-850, 300),
    expectation: 'A 正面，左端约 50cm 可读且该段未被展台遮住',
  },
  {
    id: 'P3',
    label: 'P3 · 展台正面（A 中段被遮）',
    pos: v(-150, 450),
    expectation: 'A 被 Z1 切成两段可见区，左段约 330cm 可读，被遮中段不显示',
  },
  {
    id: 'P4',
    label: 'P4 · A/B 视野交叠点',
    pos: v(850, 200),
    expectation: 'A、B 分别判定均为可读，结果互不合并',
  },
  {
    id: 'P5',
    label: 'P5 · C 板正面但超距',
    pos: v(-50, 400),
    expectation: 'C 正面但距离 600 > 最大约 400 → 不可读；A 同时可读',
  },
];

/** 试验页展示的规则说明文案（与 LEGIBILITY_RULES 保持一致） */
export const RULE_NOTES = [
  '世界单位为厘米，俯视图；展板为带朝向法线的线段，法线一侧为正面。',
  '仅正面可读：观察者位于法线指向的半平面，背面一律不显示为可读。',
  '斜视角 θ 为「板上点 → 观察者」方向与板法线的夹角，要求 θ ≤ 60°。',
  '斜看后有效字宽 = 字高 h × cosθ；最大可读距离 D = 200 × h × cosθ。',
  '展台为不透明矩形：视线穿过矩形即遮挡；只挡住一部分展板时，仅隐藏被遮板段。',
  '两块展板的可读区交叠时分别独立检查，不合并、不互相遮挡。',
  '走线按 25cm 步长重采样，首次可读位置再二分细化到 5cm 以内。',
];
