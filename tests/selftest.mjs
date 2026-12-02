// 独立核算自检: 用中值黎曼和等独立实现交叉验证 geometry.js
// 运行: node tests/selftest.mjs
import {
  flatVolume,
  totalVolume,
  levelForVolume,
  tiltedVolume,
  maxLevelTilted,
  maxTiltedCapacity,
  tiltedLevelForVolume,
  radiusAt,
  lowerRimZ,
  validateProfile,
} from "../geometry.js";

let pass = 0, fail = 0;
function check(name, got, want, tol = 1e-6) {
  const ok = Math.abs(got - want) <= tol * Math.max(1, Math.abs(want));
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: got=${got} want=${want}` + (ok ? "" : `  diff=${Math.abs(got - want)}`));
  ok ? pass++ : fail++;
}
function checkTrue(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name} ${detail}`);
  cond ? pass++ : fail++;
}

// 独立实现 1: 平放体积 —— 极细中值黎曼和(圆盘切片)
function riemannFlat(points, level, n = 200000) {
  const z0 = points[0].z, z1 = Math.min(level, points[points.length - 1].z);
  if (z1 <= z0) return 0;
  const dz = (z1 - z0) / n;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const r = radiusAt(points, z0 + (i + 0.5) * dz);
    s += Math.PI * r * r * dz;
  }
  return s;
}
// 独立实现 2: 倾斜体积 —— 局部轴向中值黎曼和 + 独立的圆缺面积公式(与引擎同几何约定)
// 体积只取决于 |倾角|, 负角度先镜像为正角度
function riemannTilt(points, angle, L, n = 200000) {
  const t = Math.abs(angle) * Math.PI / 180;
  const sinT = Math.sin(t), cosT = Math.cos(t);
  const z0 = points[0].z, z1 = points[points.length - 1].z;
  const dz = (z1 - z0) / n;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const z = z0 + (i + 0.5) * dz;
    const r = radiusAt(points, z);
    const a = (z * cosT - L) / sinT; // 液面在该圆截面上的切痕 x = a, 湿区 x >= a
    let area;
    if (a <= -r) area = Math.PI * r * r;
    else if (a >= r) area = 0;
    else area = r * r * Math.acos(a / r) - a * Math.sqrt(r * r - a * a);
    s += area * dz;
  }
  return s;
}
// 独立实现 3: 嵌套中值规则, 完全不用反余弦 —— 在每个圆截面上沿 y 积湿弦长度
function riemannTiltChord(points, angle, L, nz = 6000, ny = 160) {
  const t = Math.abs(angle) * Math.PI / 180;
  const sinT = Math.sin(t), cosT = Math.cos(t);
  const z0 = points[0].z, z1 = points[points.length - 1].z;
  const dz = (z1 - z0) / nz;
  let total = 0;
  for (let i = 0; i < nz; i++) {
    const z = z0 + (i + 0.5) * dz;
    const r = radiusAt(points, z);
    const a = (z * cosT - L) / sinT;
    const dy = (2 * r) / ny;
    let area = 0;
    for (let j = 0; j < ny; j++) {
      const y = -r + (j + 0.5) * dy;
      const xEdge = Math.sqrt(Math.max(0, r * r - y * y));
      const xLo = Math.max(a, -xEdge);
      if (xLo < xEdge) area += (xEdge - xLo) * dy;
    }
    total += area * dz;
  }
  return total;
}

const cylinder = [{ z: 0, r: 2 }, { z: 6, r: 2 }];
const narrowFoot = [
  { z: 0, r: 0.8 },
  { z: 0.6, r: 0.8 }, // 很窄的一段杯脚
  { z: 2.0, r: 1.6 },
  { z: 5.0, r: 2.2 },
  { z: 6.0, r: 2.6 }, // 向外扩的杯口
];

console.log("== 1. 等宽杯 R=2 H=6 ==");
check("满杯 = 24π", totalVolume(cylinder), 24 * Math.PI, 1e-10);
check("半杯 = 12π", flatVolume(cylinder, 3), 12 * Math.PI, 1e-10);
check("12π 反查刻线高 = 3", levelForVolume(cylinder, 12 * Math.PI), 3, 1e-9);
check("满杯反查 = 6", levelForVolume(cylinder, 24 * Math.PI), 6, 1e-9);
check("超量反查封顶 = 6", levelForVolume(cylinder, 999), 6, 1e-12);
check("零体积 = 0", levelForVolume(cylinder, 0), 0, 1e-12);

console.log("\n== 2. 平放体积与独立黎曼和交叉验证 ==");
check("等宽杯液位 4.2", flatVolume(cylinder, 4.2), riemannFlat(cylinder, 4.2), 1e-5);
check("窄脚杯液位 3.4", flatVolume(narrowFoot, 3.4), riemannFlat(narrowFoot, 3.4), 1e-5);
check("窄脚杯满杯", totalVolume(narrowFoot), riemannFlat(narrowFoot, 6), 1e-5);
check("杯脚段内液位 0.3", flatVolume(narrowFoot, 0.3), riemannFlat(narrowFoot, 0.3), 1e-5);

console.log("\n== 3. 倾斜: 等宽杯 45° 装满后溢出 ==");
// 解析结果: Lmax = 6cos45 - 2sin45 = 2√2;
check("杯口低点高度 = 2√2", maxLevelTilted(cylinder, 45), 2 * Math.SQRT2, 1e-9);
// 弓形积分 V = π[R²L - tanθ(2/3 L³ - R²L)] (L = Lmax)
{
  const R = 2, th = Math.PI / 4, L = 2 * Math.SQRT2;
  // 闭式: A(z)=R²acos(a/R)-a√(R²-a²), a=z cotθ-L cscθ。
  // z0=(L cscθ-R)/cotθ 处 a=-R; z<z0 整圆在液面下, 另计 4π·z0。
  // 定积分端点式核算, 与引擎的自适应积分是完全独立的推导路径。
  const k = 1 / Math.tan(th), c = 1 / Math.sin(th);
  const z0 = (L * c - R) / k, z1 = (L * c + R) / k;
  const antideriv = (z) => {
    const a = z * k - L * c;
    const q = Math.max(-1, Math.min(1, a / R)); // 浮点钳制, 防止端点 acos 越界
    return (
      (R * R / k) * (a * Math.acos(q) - Math.sqrt(Math.max(0, R * R - a * a))) -
      (1 / (3 * k)) * Math.pow(Math.max(0, R * R - a * a), 1.5)
    );
  };
  const analytic = Math.PI * R * R * z0 + (antideriv(z1) - antideriv(z0));
  check("解析留存 = 16π", analytic, 16 * Math.PI, 1e-9);
  const retained = maxTiltedCapacity(cylinder, 45);
  check("45° 留存体积(解析)", retained, analytic, 1e-7);
  check("45° 留存体积(弓形黎曼和)", retained, riemannTilt(cylinder, 45, L), 1e-4);
  check("45° 留存体积(湿弦独立法)", retained, riemannTiltChord(cylinder, 45, L), 1e-2);
  const spilled = totalVolume(cylinder) - retained;
  const righted = levelForVolume(cylinder, retained);
  check("溢掉体积 = 8π", spilled, 8 * Math.PI, 1e-7);
  check("留存+溢掉 = 24π", retained + spilled, 24 * Math.PI, 1e-8);
  check("摆正刻线 = 4", righted, 4, 1e-7);
  console.log(`   核算: 留存=${(retained / Math.PI).toFixed(6)}π 溢掉=${(spilled / Math.PI).toFixed(6)}π 摆正刻线高=${righted.toFixed(6)}`);
}

console.log("\n== 4. 倾斜通用一致性 ==");
check("0° 倾斜等于平放", tiltedVolume(narrowFoot, 0, 3.7), flatVolume(narrowFoot, 3.7), 1e-9);
for (const ang of [10, 30, 45, 60]) {
  const L = maxLevelTilted(cylinder, ang);
  check(`等宽杯 ${ang}° vs 弓形黎曼和`, tiltedVolume(cylinder, ang, L), riemannTilt(cylinder, ang, L), 1e-4);
  check(`等宽杯 ${ang}° vs 湿弦独立法`, tiltedVolume(cylinder, ang, L), riemannTiltChord(cylinder, ang, L), 2e-2);
}
for (const ang of [15, 35, 50]) {
  const L = maxLevelTilted(narrowFoot, ang);
  check(`窄脚杯 ${ang}° 满限 vs 黎曼和`, tiltedVolume(narrowFoot, ang, L), riemannTilt(narrowFoot, ang, L), 1e-4);
  check(`窄脚杯 ${ang}° 半限 vs 黎曼和`, tiltedVolume(narrowFoot, ang, L / 2), riemannTilt(narrowFoot, ang, L / 2), 1e-4);
}
// 几何关于杯轴对称, 倾角取负(向左倾)与同角度向右倾留存体积一致
{
  const L = maxLevelTilted(cylinder, 30);
  check("±30° 体积一致", tiltedVolume(cylinder, 30, L), tiltedVolume(cylinder, -30, L), 1e-10);
  check("30° 满限 vs 湿弦独立法", tiltedVolume(cylinder, 30, L), riemannTiltChord(cylinder, 30, L), 2e-2);
}

console.log("\n== 5. 目标体积 -> 倾斜液面反解 ==");
{
  const r = tiltedLevelForVolume(cylinder, 45, 10);
  check("反解体积回算", tiltedVolume(cylinder, 45, r.level), 10, 1e-6);
  checkTrue("未超限时 spilled=0", r.spilled === 0 && !r.capped);
  const over = tiltedLevelForVolume(cylinder, 45, 24 * Math.PI);
  check("45° 满杯目标封顶留存 = 16π", over.retained, 16 * Math.PI, 1e-7);
  check("45° 溢掉 = 8π", over.spilled, 8 * Math.PI, 1e-7);
  checkTrue("超限时封顶且有溢出", over.capped && over.spilled > 0);
  check("留存+溢出=目标", over.retained + over.spilled, 24 * Math.PI, 1e-8);
  // 摆正: 按 16π 找回平放刻线
  check("摆正刻线高 = 4", levelForVolume(cylinder, over.retained), 4, 1e-7);
  const flat = tiltedLevelForVolume(cylinder, 0, 12 * Math.PI);
  check("0° 反解刻线 = 3", flat.level, 3, 1e-8);
}

console.log("\n== 6. 窄脚杯: 体积-液位互逆单调性 ==");
{
  const cap = totalVolume(narrowFoot);
  let mono = true;
  let prev = -1;
  for (const lv of [0.3, 0.6, 0.61, 1, 2, 3.4, 5, 6]) {
    const v = flatVolume(narrowFoot, lv);
    if (v < prev - 1e-12) mono = false;
    prev = v;
    if (lv < 6) check(`液位 ${lv} 互逆`, levelForVolume(narrowFoot, v), lv, 1e-7);
  }
  checkTrue("体积随液位单调", mono);
  check("满杯反查 = 6", levelForVolume(narrowFoot, cap), 6, 1e-8);
}

console.log("\n== 7. 轮廓校验 ==");
checkTrue("拒绝非递增高度", !!validateProfile([{ z: 1, r: 1 }, { z: 1, r: 2 }]));
checkTrue("拒绝负半径", !!validateProfile([{ z: 0, r: -1 }, { z: 1, r: 2 }]));
checkTrue("接受正常轮廓", !validateProfile(narrowFoot));

console.log(`\n结果: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
