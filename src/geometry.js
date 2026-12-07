// 影针纸盘模拟 —— 纯几何模块（无 DOM 依赖，可在 Node 中单测）
//
// 房间坐标系：x 向右为正、y 向上为正，单位 = 纸盘上的 1 格。
// 来光方向 d = {x, y} 表示光的“行进方向”（单位向量）。
//   例：太阳在左上方、光线向右下 45° 时 d = (√2/2, -√2/2)。
//
// 盘面配置 cfg：
//   origin     盘根（针根）O 的房间坐标
//   alphaDeg   盘内“右方向”轴 r 的方位角（度）：0 = 水平摆放（r 朝房间右），
//              90 = 挂墙、盘面朝左（r 朝上、法向 n 朝左）
//   betaDeg    影针相对盘面法向 n 的倾角（度）：0 = 针垂直于盘面
//   needleL    针长 L（格）
//   halfW      盘面半宽 h（格），盘边界为 O ± h·r
//
// 约定：n 为盘面正面法向；r 为盘内右方向，n 由 r 逆时针转 90° 得到。

export const EPS = 1e-9;

export function normalize(x, y) {
  const m = Math.hypot(x, y);
  if (m < EPS) return { x: 0, y: 0 };
  return { x: x / m, y: y / m };
}

const deg2rad = (deg) => (deg * Math.PI) / 180;

// 由朝向角求盘的局部标架（r = 盘右，n = 正面法向）
export function plateFrame(alphaDeg) {
  const a = deg2rad(alphaDeg);
  const r = { x: Math.cos(a), y: Math.sin(a) };
  const n = { x: -Math.sin(a), y: Math.cos(a) }; // r 逆时针 90°
  return { r, n };
}

// 影针方向（根 → 头）：相对法向倾 β，β>0 向盘右方向倾
export function needleDirection(alphaDeg, betaDeg) {
  const { r, n } = plateFrame(alphaDeg);
  const b = deg2rad(betaDeg);
  return normalize(n.x * Math.cos(b) + r.x * Math.sin(b),
                   n.y * Math.cos(b) + r.y * Math.sin(b));
}

export function needleTip(cfg) {
  const p = needleDirection(cfg.alphaDeg, cfg.betaDeg);
  return {
    x: cfg.origin.x + cfg.needleL * p.x,
    y: cfg.origin.y + cfg.needleL * p.y,
  };
}

// 盘内有向格位 s → 房间坐标
export function localToRoom(cfg, s) {
  const { r } = plateFrame(cfg.alphaDeg);
  return { x: cfg.origin.x + s * r.x, y: cfg.origin.y + s * r.y };
}

// 边缘的房间坐标（edge: 'right' = +h 端，'left' = -h 端）
export function edgePoint(cfg, edge) {
  return localToRoom(cfg, edge === 'right' ? cfg.halfW : -cfg.halfW);
}

export function edgeLabel(edge) {
  return edge === 'right' ? '右边缘（+s）' : '左边缘（−s）';
}

/**
 * 求针头 T 沿光线 d 在盘所在平面上的影子落点。
 * 返回：
 *   { status: 'parallel' }                  来光与盘面平行，无落点
 *   { status: 'back' }                      光从盘面背面来，正面无落点
 *   { status: 'intersect', t, point, s, inside, edge? }
 *       t       光线参数（T + t·d 到平面）
 *       point   落点房间坐标（即使越出盘面也给出理论落点）
 *       s       落点在盘内的有向格位（根为 0，盘右为正）
 *       inside  落点是否在盘面边界内
 *       edge    越界时越出的是哪条边
 */
export function raycast(cfg, d) {
  const { r, n } = plateFrame(cfg.alphaDeg);
  const O = cfg.origin;
  const T = needleTip(cfg);
  const dn = d.x * n.x + d.y * n.y;

  if (Math.abs(dn) < EPS) return { status: 'parallel' };
  if (dn > 0) return { status: 'back' }; // 光线行进方向与正面法向同向 → 从背面来

  const OT = { x: T.x - O.x, y: T.y - O.y };
  const t = -(OT.x * n.x + OT.y * n.y) / dn; // (T + t d − O)·n = 0
  const point = { x: T.x + t * d.x, y: T.y + t * d.y };
  const s = (point.x - O.x) * r.x + (point.y - O.y) * r.y;
  const inside = Math.abs(s) <= cfg.halfW + EPS;
  const result = { status: 'intersect', t, point, s, inside };
  if (!inside) result.edge = s > cfg.halfW ? 'right' : 'left';
  return result;
}

// ---------------- 来光方向（关键帧 + 中间时刻插值） ----------------

// 教学默认样例：同一模拟时间 0..4 内的 5 个给定来光方向（太阳从房间左上到右上）
export const DEFAULT_KEYFRAMES = [
  { t: 0, x: 0.7071, y: -0.7071 }, // 早晨：左上来光，水平/竖直分量等大（45°）
  { t: 1, x: 0.9659, y: -0.2588 }, // 上午：低位斜射
  { t: 2, x: 0.0, y: -1.0 },       // 正午：顶光
  { t: 3, x: -0.9659, y: -0.2588 },// 下午：从右侧斜射
  { t: 4, x: -0.7071, y: -0.7071 },// 傍晚：右上来光 45°
];

// 题 5 自带试样：固定 45° 来光（所有关键帧同方向，任意时刻结果一致）
export const SAMPLE_KEYFRAMES = [0, 1, 2, 3, 4].map((t) => ({
  t, x: Math.SQRT1_2, y: -Math.SQRT1_2,
}));

// 相邻关键帧之间线性插值后再归一化（中间时刻的来光方向）
export function lightAt(keyframes, t) {
  if (t <= keyframes[0].t) return normalize(keyframes[0].x, keyframes[0].y);
  const last = keyframes[keyframes.length - 1];
  if (t >= last.t) return normalize(last.x, last.y);
  let i = 0;
  while (i < keyframes.length - 1 && keyframes[i + 1].t < t) i++;
  const a = keyframes[i];
  const b = keyframes[i + 1];
  const u = (t - a.t) / (b.t - a.t);
  return normalize(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u);
}

// 在两个时刻之间求 f(t)=0 的数值解（用于精确定位越界时刻）
function bisect(f, t0, t1, iterations = 40) {
  let lo = t0;
  let hi = t1;
  let fLo = f(lo);
  for (let k = 0; k < iterations; k++) {
    const mid = (lo + hi) / 2;
    const fMid = f(mid);
    if (fMid * fLo <= 0) {
      hi = mid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * 对整套模拟时间构造影迹采样。
 * dt：采样步长（默认把每个单位时间切成 20 份，便于查看中间时刻）。
 * 返回：
 *   samples    全部时刻的测量（含无落点/越界时刻，该时刻仍可测量）
 *   segments   盘内可见影迹段：连续 inside 采样组成，重入后另起一段
 *   gaps       无落点区间（越界 / 平行 / 背面），与可见段分开记录
 *   crossings  进出盘面的精确越界事件（含边缘、时刻、边缘上的点）
 */
export function buildTrack(cfg, keyframes, dt = 0.05) {
  const tEnd = keyframes[keyframes.length - 1].t;
  const samples = [];
  for (let t = keyframes[0].t; t < tEnd - EPS; t += dt) {
    samples.push(measureAt(cfg, keyframes, t));
  }
  samples.push(measureAt(cfg, keyframes, tEnd));

  const segments = [];
  const gaps = [];
  let run = null;
  let gap = null;
  for (const smp of samples) {
    const visible = smp.result.status === 'intersect' && smp.result.inside;
    if (visible) {
      if (!run) run = { start: smp.t, end: smp.t, points: [] };
      run.points.push(smp);
      run.end = smp.t;
      if (gap) { gaps.push(gap); gap = null; }
    } else {
      if (run) { segments.push(run); run = null; }
      const reason = gapReason(smp.result);
      if (!gap || gap.reason !== reason) {
        if (gap) gaps.push(gap);
        gap = { start: smp.t, end: smp.t, reason };
      } else {
        gap.end = smp.t;
      }
    }
  }
  if (run) segments.push(run);
  if (gap) gaps.push(gap);

  const crossings = [];
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (a.result.status !== 'intersect' || b.result.status !== 'intersect') continue;
    if (a.result.inside === b.result.inside) continue;
    // 两侧都有平面交点但 inside 翻转 → 精确求越界时刻与边缘
    const tc = bisect((t) => {
      const r = raycast(cfg, lightAt(keyframes, t));
      const bound = r.edge === 'left' || (r.s < 0) ? -cfg.halfW : cfg.halfW;
      return r.status === 'intersect' ? r.s - bound : 0;
    }, a.t, b.t);
    const rc = raycast(cfg, lightAt(keyframes, tc));
    const edge = rc.s > 0 ? 'right' : 'left';
    crossings.push({
      t: tc,
      edge,
      direction: a.result.inside ? 'exit' : 'enter',
      point: edgePoint(cfg, edge),
      s: edge === 'right' ? cfg.halfW : -cfg.halfW,
    });
  }

  return { samples, segments, gaps, crossings };
}

// 某个时刻的完整测量（盘面配置 + 房间系来光方向，与盘朝向无关地各自计算）
export function measureAt(cfg, keyframes, t) {
  const d = lightAt(keyframes, t);
  return { t, d, result: raycast(cfg, d) };
}

export function gapReason(result) {
  if (result.status === 'parallel') return 'parallel';
  if (result.status === 'back') return 'back';
  if (result.status === 'intersect' && !result.inside) {
    return result.edge === 'right' ? 'outside-right' : 'outside-left';
  }
  return 'none';
}

export const GAP_REASON_TEXT = {
  parallel: '光线与盘面平行，无落点',
  back: '光从盘面背面来，正面无落点',
  'outside-right': '影子从右边缘越出盘面',
  'outside-left': '影子从左边缘越出盘面',
};

// 向量方位角（度，0 = 房间右，逆时针为正），用于读数展示
export function angleDeg(v) {
  return (Math.atan2(v.y, v.x) * 180) / Math.PI;
}
