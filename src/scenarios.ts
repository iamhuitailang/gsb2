// 内置场地、话筒与走位场景。坐标单位米，原点在场地左下角，y 向上。

import { Mic, Polyline, Vec2, v } from './lib/geometry';
import { TimeWindow } from './lib/coverage';

export interface Room {
  width: number;
  height: number;
  /** 固定障碍物（仅作背景示意，不参与几何计算）。 */
  blocks: { x: number; y: number; w: number; h: number; label: string }[];
}

export interface Scenario {
  id: string;
  label: string;
  room: Room;
  path: Polyline;
  mics: Mic[];
  windows: Record<string, TimeWindow[]>;
  speed: number;
}

const MIC_COLORS = ['#2f6fed', '#e0711f'];

function makeMics(m1: Omit<Mic, 'id' | 'name' | 'color'>, m2: Omit<Mic, 'id' | 'name' | 'color'>): Mic[] {
  return [
    { id: 'm1', name: '话筒 A', color: MIC_COLORS[0], ...m1 },
    { id: 'm2', name: '话筒 B', color: MIC_COLORS[1], ...m2 },
  ];
}

/** 默认场景：折线路径、跨 0° 扇区、默认带排班窗口。 */
export function defaultScenario(): Scenario {
  const room: Room = {
    width: 16,
    height: 10,
    blocks: [{ x: 6.2, y: 7.6, w: 3.2, h: 1.6, label: '固定布景' }],
  };
  const path: Polyline = {
    points: [
      v(1, 1.2),
      v(6, 1.2),
      v(6, 5),
      v(12.5, 5),
      v(12.5, 8.4),
      v(3.5, 8.4),
    ],
  };
  const mics = makeMics(
    // A：朝东偏北，覆盖走位开头两段（底部横边 + 竖边），并伸进中段形成双覆盖
    { pos: v(2.4, 1.2), heading: 35, halfAngle: 48, range: 8.2 },
    // B：heading 345° 跨 0°（等效 285°–45°），放在场地北侧罩中段，
    // 与 A 在约 12.1–12.5m 处交叠；默认只在 6–14s 工作，改速度后实际覆盖段随之移动
    { pos: v(8.2, 9.0), heading: 345, halfAngle: 60, range: 11 },
  );
  return {
    id: 'default',
    label: '默认折线走位（B 为跨 0° 扇区）',
    room,
    path,
    mics,
    speed: 1,
    windows: {
      m1: [{ on: 0, off: 999 }],
      // B 只在部分时段工作，制造随速度变化的实际覆盖（几何位置不受速度影响）
      m2: [{ on: 6, off: 14 }],
    },
  };
}

/**
 * 专用场景：两只话筒的固定距离圆弧边缘都经过路径拐点 K，
 * K 同时落在各自的角度边界射线上。A 的圆内只含水平边、B 的圆内只含竖直边，
 * 两扇区只在 K 这一个零长度点接触——验证拐点处不会短暂冒出正长度的重叠。
 */
export function arcVertexScenario(): Scenario {
  const room: Room = {
    width: 14,
    height: 11,
    blocks: [],
  };
  // L 形折线：水平边到拐点 K=(8,4)，再竖直向上到 (8,9)
  const path: Polyline = {
    points: [v(1, 4), v(8, 4), v(8, 9)],
  };
  const mics = makeMics(
    // A 在水平边南侧：K 的方位角 48.814° 正好是扇区下边界，半径 |A->K|=√28.25，
    // 圆弧过 K；水平边整段在圆内/圆上，竖直边一出 K 即超出半径
    { pos: v(4.5, 0), heading: 93.814, halfAngle: 45, range: 5.315072906367325 },
    // B 在竖直边东侧：K 的方位角 239.036° 正好是扇区上边界，半径 |B->K|=√34，
    // 圆弧过 K；竖直边整段在圆内/圆上，水平边一出 K 即超出半径
    { pos: v(11, 9), heading: 194.036, halfAngle: 45, range: 5.830951894845301 },
  );
  return {
    id: 'arc-vertex',
    label: '圆弧边缘过拐点（虚假重叠验证）',
    room,
    path,
    mics,
    speed: 1,
    windows: {
      m1: [{ on: 0, off: 999 }],
      m2: [{ on: 0, off: 999 }],
    },
  };
}

export function totalTime(scenario: Scenario): number {
  let s = 0;
  const pts = scenario.path.points;
  for (let i = 0; i < pts.length - 1; i++) {
    s += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
  }
  return s / Math.max(scenario.speed, 1e-6);
}

export function cloneScenario(s: Scenario): Scenario {
  return JSON.parse(JSON.stringify(s)) as Scenario;
}

export type { Vec2 };
