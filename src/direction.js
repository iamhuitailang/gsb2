// 朝向角度是圆周量：0° 与 360° 是同一个方向，普通算术均值会把
// 358°、359°、1°、2° 报成 180°（偏南）。这里用单位向量合成求圆周均值。
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
// 合成向量长度低于该值视为各方向相互抵消，没有唯一代表方向。
const UNIQUE_EPSILON = 1e-12;

export function summarizeDirection(values) {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) continue; // 缺测、null、非法值不计入
    const angle = value * DEG2RAD;
    sumX += Math.cos(angle);
    sumY += Math.sin(angle);
    count += 1;
  }
  if (count === 0) return { direction: null, count: 0, unique: false };
  const resultant = Math.hypot(sumX, sumY);
  if (resultant <= UNIQUE_EPSILON * count) {
    // 成对完全相反的样品相互抵消，代表方向不唯一。
    return { direction: null, count, unique: false };
  }
  let direction = Math.atan2(sumY, sumX) * RAD2DEG;
  direction = ((direction % 360) + 360) % 360; // 归一到 [0, 360)，360 与 0 同向
  return { direction, count, unique: true };
}
