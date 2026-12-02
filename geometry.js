// geometry.js — 回转体内壁轮廓的容量与倾斜纯计算模块
// 坐标约定: z 为离地高度(向上), x 为径向; 轮廓点按 z 严格递增,
// 相邻高度之间内半径按线性插值(直线连接), 绕 z 轴旋转成杯体内壁。

export function validateProfile(points) {
  if (!Array.isArray(points) || points.length < 2) return "至少需要两个轮廓点";
  for (const p of points) {
    if (!isFinite(p.z) || !isFinite(p.r) || p.r < 0) return "存在非法的高度或半径";
  }
  for (let i = 1; i < points.length; i++) {
    if (!(points[i].z > points[i - 1].z)) return "高度必须严格递增";
  }
  if (points[points.length - 1].r <= 0) return "杯口内半径必须为正";
  return null;
}

export function cloneProfile(points) {
  return points.map((p) => ({ z: p.z, r: p.r }));
}

// 高度 z 处的内半径(分段线性)
export function radiusAt(points, z) {
  const n = points.length;
  if (z <= points[0].z) return points[0].r;
  if (z >= points[n - 1].z) return points[n - 1].r;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (z >= a.z && z <= b.z) {
      const t = (z - a.z) / (b.z - a.z);
      return a.r + (b.r - a.r) * t;
    }
  }
  return points[n - 1].r;
}

// 圆台段(a->b)在液位 level 以下的精确体积, π 已计入
function frustumVolume(r1, r2, dz, level) {
  const h = Math.min(Math.max(level, 0), dz);
  if (h <= 0) return 0;
  // π h/3 (r1² + r1 r(h) + r(h)²)
  const rh = r1 + ((r2 - r1) * h) / dz;
  return ((Math.PI * h) / 3) * (r1 * r1 + r1 * rh + rh * rh);
}

// 平放: 液位 level 以下的体积(对分段圆台精确积分)
export function flatVolume(points, level) {
  const z0 = points[0].z;
  if (level <= z0) return 0;
  let v = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    if (level <= a.z) break;
    v += frustumVolume(a.r, b.r, b.z - a.z, level - a.z);
  }
  return v;
}

export function totalVolume(points) {
  return flatVolume(points, points[points.length - 1].z);
}

// 自适应 Simpson 积分, 断点数组保证分段光滑
function adaptiveSimpson(f, a, b, eps, depth = 30) {
  const whole = (f(a) + 4 * f((a + b) / 2) + f(b)) * ((b - a) / 6);
  function rec(lo, hi, wholeV, epsV, d) {
    const m = (lo + hi) / 2;
    const lm = (lo + m) / 2, rm = (m + hi) / 2;
    const left = (f(lo) + 4 * f(lm) + f(m)) * ((m - lo) / 6);
    const right = (f(m) + 4 * f(rm) + f(hi)) * ((hi - m) / 6);
    const delta = left + right - wholeV;
    if (d <= 0 || Math.abs(delta) <= 15 * epsV) {
      return left + right + delta / 15;
    }
    return (
      rec(lo, m, left, epsV / 2, d - 1) + rec(m, hi, right, epsV / 2, d - 1)
    );
  }
  return rec(a, b, whole, eps, depth);
}

function integrateWithBreaks(f, lo, hi, breaks, eps) {
  const xs = [lo, hi];
  for (const x of breaks) {
    if (x > lo + 1e-12 && x < hi - 1e-12) xs.push(x);
  }
  xs.sort((a, b) => a - b);
  const uniq = [];
  for (const x of xs) {
    if (!uniq.length || Math.abs(x - uniq[uniq.length - 1]) > 1e-10) uniq.push(x);
  }
  let total = 0;
  const span = hi - lo;
  for (let i = 0; i < uniq.length - 1; i++) {
    total += adaptiveSimpson(f, uniq[i], uniq[i + 1], eps * ((uniq[i + 1] - uniq[i]) / span));
  }
  return total;
}

// 平放: 体积反查液位高度(二分)。target 超容量时返回杯口高度
export function levelForVolume(points, target) {
  const z0 = points[0].z, z1 = points[points.length - 1].z;
  const cap = totalVolume(points);
  if (target <= 0) return z0;
  if (target >= cap) return z1;
  let lo = z0, hi = z1;
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    if (flatVolume(points, mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---------------- 倾斜 ----------------
 * 杯子绕杯底中心在 x-z 平面旋转 θ。局部坐标 (x,z) 映射到世界:
 *   X = x cosθ + z sinθ,  Z = -x sinθ + z cosθ
 * 液面为水平面 Z = L。沿杯体自身轴向取局部高度 z 的圆截面(半径 r(z)),
 * 液面在该截面上是直线 x = a(z), 其中
 *   a(z) = (z cosθ - L) / sinθ
 * 液面下侧为 x >= a(z), 弓形面积用经典圆缺公式。
 */

const deg = Math.PI / 180;

// 杯口较低一端的世界高度
export function lowerRimZ(points, angle) {
  const H = points[points.length - 1].z;
  const R = points[points.length - 1].r;
  const t = angle * deg;
  return H * Math.cos(t) - R * Math.abs(Math.sin(t));
}

// 不溢出时液面的最高世界高度(过杯口较低点)
export function maxLevelTilted(points, angle) {
  return lowerRimZ(points, angle);
}

// 半径 r 的圆截面中, 满足 x >= a 的弓形面积
function segmentArea(r, a) {
  if (!(r > 1e-12)) return 0;
  if (a <= -r) return Math.PI * r * r;
  if (a >= r) return 0;
  const c = Math.max(-1, Math.min(1, a / r));
  return r * r * Math.acos(c) - a * Math.sqrt(Math.max(0, r * r - a * a));
}

// 分段内 a(z) = ±r(z) 的切点根, 作为积分断点
function criticalRootsInSegment(seg, L, cotT, cscT) {
  const { za, zb, ra, rb } = seg;
  const dz = zb - za;
  const A = (rb - ra) / dz;
  const B = ra;
  const roots = [];
  for (const s of [1, -1]) {
    // z cotθ - L cscθ = s (A(z-za)+B)
    const den = cotT - s * A;
    const rhs = s * (B - A * za) + L * cscT;
    if (Math.abs(den) < 1e-14) continue;
    const z = rhs / den;
    if (z >= za - 1e-12 && z <= zb + 1e-12) roots.push(z);
  }
  return roots;
}

// 倾斜 + 液面世界高度 L 时杯内留存体积(沿局部 z 积分圆截面弓形)。
// 体积只与倾角绝对值有关(左右镜像对称), 方向信息由渲染层保留。
export function tiltedVolume(points, angle, L, eps = 1e-9) {
  const aa = Math.abs(angle);
  if (aa < 1e-10) return flatVolume(points, L);
  const t = aa * deg;
  const sinT = Math.sin(t), cosT = Math.cos(t);
  const cotT = cosT / sinT, cscT = 1 / sinT;
  const z0 = points[0].z, z1 = points[points.length - 1].z;
  const breaks = points.map((p) => p.z);
  for (let i = 0; i < points.length - 1; i++) {
    const seg = { za: points[i].z, zb: points[i + 1].z, ra: points[i].r, rb: points[i + 1].r };
    for (const rz of criticalRootsInSegment(seg, L, cotT, cscT)) breaks.push(rz);
  }
  const f = (z) => segmentArea(radiusAt(points, z), z * cotT - L * cscT);
  return integrateWithBreaks(f, z0, z1, breaks, eps * Math.max(1, z1 - z0));
}

// 倾斜到 angle 度时, 杯口限制下最多能留存的体积
export function maxTiltedCapacity(points, angle, eps) {
  if (Math.abs(angle) < 1e-10) return totalVolume(points);
  return tiltedVolume(points, angle, maxLevelTilted(points, angle), eps);
}

// 给定目标装液体积, 求倾斜状态下的液面世界高度(二分)。
// 返回 { level, retained, spilled, capped }
// capped=true 表示液面已到杯口较低点, 再多就溢出。
export function tiltedLevelForVolume(points, angle, target, eps = 1e-9) {
  if (Math.abs(angle) < 1e-10) {
    const cap = totalVolume(points);
    const level = levelForVolume(points, Math.min(target, cap));
    return {
      level,
      retained: Math.min(target, cap),
      spilled: Math.max(0, target - cap),
      capped: target > cap,
    };
  }
  const z0 = points[0].z;
  const r0 = points[0].r;
  const t = angle * deg;
  const Lmax = maxLevelTilted(points, angle);
  const capT = tiltedVolume(points, angle, Lmax, eps);
  if (target >= capT) {
    return { level: Lmax, retained: capT, spilled: target - capT, capped: true };
  }
  // 低于杯底最低点时体积必为 0
  const lo0 = z0 * Math.cos(t) - (r0 + 1) * Math.abs(Math.sin(t));
  let lo = lo0, hi = Lmax;
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    if (tiltedVolume(points, angle, mid, eps) < target) lo = mid;
    else hi = mid;
  }
  const level = (lo + hi) / 2;
  return { level, retained: target, spilled: 0, capped: false };
}

// 数值显示精度: 由给定误差容限推导小数位
export function decimalsFromTol(tol) {
  if (!(tol > 0)) return 4;
  return Math.max(0, Math.min(8, Math.ceil(-Math.log10(tol))));
}

export function roundToTol(x, tol) {
  const d = decimalsFromTol(tol);
  return Number(x.toFixed(d));
}
