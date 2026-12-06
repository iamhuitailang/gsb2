// 纯三维数学工具：向量、平面、正交基与二维多边形算法
// 所有向量使用普通数组 [x, y, z]，内部坐标单位固定为 mm

export const EPS = 1e-12;

export function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function length(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize(a) {
  const l = length(a);
  if (l < EPS) return [0, 0, 0];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function lerp(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

// 点到平面的有向距离：plane = { normal(单位向量), point(平面上一点) }
export function planeDistance(plane, p) {
  return dot(plane.normal, sub(p, plane.point));
}

// 由切面法向构造平面内正交基 (u, v)，满足 u × v = normal（右手系）
export function orthoBasis(normal) {
  const n = normalize(normal);
  // 选择与 n 最不平行的坐标轴作参考，避免退化
  const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(ref, n));
  const v = cross(n, u);
  return { u, v, n };
}

// 二维有向面积（Shoelace），逆时针为正
export function polygonArea2D(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

// 射线法点在多边形内判定（pts 为闭合多边形的二维顶点，不含重复闭合点）
export function pointInPolygon2D(pt, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] &&
      pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function bbox2D(pts) {
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  for (const p of pts) {
    min[0] = Math.min(min[0], p[0]);
    min[1] = Math.min(min[1], p[1]);
    max[0] = Math.max(max[0], p[0]);
    max[1] = Math.max(max[1], p[1]);
  }
  return { min, max };
}

// 根据模型包围盒自动选取数值容差：最大尺寸 × 1e-8
export function autoTolerance(positions) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  return Math.max(maxDim * 1e-8, 1e-9);
}
