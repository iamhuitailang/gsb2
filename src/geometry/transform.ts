// 二维相似变换（平移 + 旋转 + 等比缩放）与最小二乘配准。
// 纯函数、零依赖，可直接被 node --test 单测（保持 type-stripping 兼容：不使用 enum/namespace）。

export interface Vec2 {
  x: number;
  y: number;
}

/** 相似变换：u = a*x - b*y + tx, v = b*x + a*y + ty（局部坐标 -> 目标局部坐标） */
export interface Similarity {
  a: number;
  b: number;
  tx: number;
  ty: number;
}

/** 一张底稿相对于原纸世界坐标的位姿（用户可调的平移/转向/等比缩放） */
export interface Pose {
  tx: number;
  ty: number;
  angleDeg: number;
  scale: number;
}

export const IDENTITY_POSE: Pose = { tx: 0, ty: 0, angleDeg: 0, scale: 1 };

export function vec(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(p: Vec2, q: Vec2): Vec2 {
  return { x: p.x + q.x, y: p.y + q.y };
}

export function sub(p: Vec2, q: Vec2): Vec2 {
  return { x: p.x - q.x, y: p.y - q.y };
}

export function scale(p: Vec2, k: number): Vec2 {
  return { x: p.x * k, y: p.y * k };
}

export function dist(p: Vec2, q: Vec2): number {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

export function poseToSim(pose: Pose): Similarity {
  const rad = (pose.angleDeg * Math.PI) / 180;
  const c = Math.cos(rad) * pose.scale;
  const s = Math.sin(rad) * pose.scale;
  return { a: c, b: s, tx: pose.tx, ty: pose.ty };
}

export function applySim(t: Similarity, p: Vec2): Vec2 {
  return {
    x: t.a * p.x - t.b * p.y + t.tx,
    y: t.b * p.x + t.a * p.y + t.ty,
  };
}

export function invertSim(t: Similarity): Similarity {
  const det = t.a * t.a + t.b * t.b;
  if (det < 1e-18) throw new Error('相似变换退化（缩放为 0），无法求逆');
  const ia = t.a / det;
  const ib = -t.b / det;
  return {
    a: ia,
    b: ib,
    tx: -(ia * t.tx - ib * t.ty),
    ty: -(ib * t.tx + ia * t.ty),
  };
}

/** 先应用 t1 再应用 t2 的复合变换 */
export function composeSim(t2: Similarity, t1: Similarity): Similarity {
  return {
    a: t2.a * t1.a - t2.b * t1.b,
    b: t2.a * t1.b + t2.b * t1.a,
    tx: t2.a * t1.tx - t2.b * t1.ty + t2.tx,
    ty: t2.b * t1.tx + t2.a * t1.ty + t2.ty,
  };
}

export function simScale(t: Similarity): number {
  return Math.hypot(t.a, t.b);
}

export function simAngleDeg(t: Similarity): number {
  return (Math.atan2(t.b, t.a) * 180) / Math.PI;
}

export function normalizeAngleDeg(deg: number): number {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

export interface FitPointPair {
  id: string;
  source: Vec2;
  target: Vec2;
  enabled: boolean;
}

export type FitStatus = 'none' | 'translation-only' | 'ill-conditioned' | 'exact' | 'ok';

export interface FitWarning {
  code:
    | 'NO_POINTS'
    | 'SINGLE_POINT'
    | 'COINCIDENT_SOURCE'
    | 'COINCIDENT_TARGET'
    | 'NEAR_COINCIDENT'
    | 'ILL_CONDITIONED'
    | 'NO_REDUNDANCY'
    | 'SHORT_BASELINE'
    | 'OUTLIER'
    | 'SWAP_SUSPECT';
  message: string;
  pointIds: string[];
}

export interface FitResult {
  status: FitStatus;
  sim: Similarity | null;
  /** 参与求解的点数 */
  n: number;
  rms: number;
  maxAbsResidual: number;
  /** 每个点（含被禁用点）相对当前变换的残差长度 */
  residuals: Map<string, number>;
  /** 目标点与变换后源点的残差向量 */
  residualVectors: Map<string, Vec2>;
  /** 归一化坐标系下的条件数（越大越病态） */
  conditionNumber: number | null;
  /** 启用点之间的最小间距（源/目标取较小者） */
  minPairSpread: number | null;
  warnings: FitWarning[];
  /** 残差异常的点 id */
  outlierIds: string[];
  /** RANSAC 共识集（与某个三点模型自洽的点）id */
  consensusIds: string[];
  /** 仅用共识集拟合的干净参考变换；不足 2 点时为 null */
  consensusSim: Similarity | null;
  consensusRms: number;
  ransacThreshold: number;
  fittedScale: number | null;
  fittedAngleDeg: number | null;
}

const EPS = 1e-12;

/**
 * 复数最小二乘相似变换（闭式解）。
 * 目标 u+iv = (a+ib)(x+iy) + (tx+ity)。
 * 内部做 Hartley 归一化以获得与坐标尺度无关的条件数。
 */
export function fitSimilarity(allPairs: FitPointPair[], internal: { skipDiagnosis?: boolean } = {}): FitResult {
  const skipDiagnosis = internal.skipDiagnosis === true;
  const residuals = new Map<string, number>();
  const residualVectors = new Map<string, Vec2>();
  const warnings: FitWarning[] = [];
  const outlierIds: string[] = [];
  const pairs = allPairs.filter((p) => p.enabled);
  const n = pairs.length;

  const empty = (status: FitStatus, extra: FitWarning[]): FitResult => ({
    status,
    sim: null,
    n,
    rms: 0,
    maxAbsResidual: 0,
    residuals,
    residualVectors,
    conditionNumber: null,
    minPairSpread: null,
    warnings: extra,
    outlierIds,
    consensusIds: pairs.map((p) => p.id),
    consensusSim: null,
    consensusRms: 0,
    ransacThreshold: 0,
    fittedScale: null,
    fittedAngleDeg: null,
  });

  if (n === 0) {
    return empty('none', [
      {
        code: 'NO_POINTS',
        message: '没有启用的对位点：无法求出任何变换，叠图保持原位。',
        pointIds: [],
      },
    ]);
  }

  // 一点：只能定平移，旋转/缩放完全不可观测。
  if (n === 1) {
    const p = pairs[0];
    const sim: Similarity = {
      a: 1,
      b: 0,
      tx: p.target.x - p.source.x,
      ty: p.target.y - p.source.y,
    };
    warnings.push({
      code: 'SINGLE_POINT',
      message:
        '只有一个对位点：仅平移被约束，旋转与等比缩放完全不可观测。任何转向/缩放都能“看起来对上”这一点，请勿据此判断配准质量。',
      pointIds: [p.id],
    });
    const res = fillResiduals(sim, allPairs, residuals, residualVectors);
    return {
      status: 'translation-only',
      sim,
      n,
      rms: res.rms,
      maxAbsResidual: res.maxAbs,
      residuals,
      residualVectors,
      conditionNumber: Infinity,
      minPairSpread: 0,
      warnings,
      outlierIds,
      consensusIds: pairs.map((p) => p.id),
      consensusSim: null,
      consensusRms: 0,
      ransacThreshold: 0,
      fittedScale: 1,
      fittedAngleDeg: 0,
    };
  }

  // ---- 点间距诊断（两点几乎重合时不能给出看似没问题的变换）----
  const minSrc = minPairDistance(pairs.map((p) => p.source));
  const minTgt = minPairDistance(pairs.map((p) => p.target));
  const minPairSpread = Math.min(minSrc, minTgt);
  const srcSpread = rmsSpread(pairs.map((p) => p.source));
  const tgtSpread = rmsSpread(pairs.map((p) => p.target));
  const srcCoincident = minSrc <= EPS * Math.max(1, srcSpread);
  const tgtCoincident = minTgt <= EPS * Math.max(1, tgtSpread);
  if (srcCoincident || tgtCoincident) {
    const code = srcCoincident ? 'COINCIDENT_SOURCE' : 'COINCIDENT_TARGET';
    warnings.push({
      code,
      message:
        (srcCoincident ? '源图' : '目标图') +
        '存在完全重合的对位点：这些点不提供独立约束，已无法稳定求解旋转与缩放。请改用分布开的特征或临时禁用重复点。',
      pointIds: pairs.map((p) => p.id),
    });
    return empty('ill-conditioned', warnings);
  }
  const nearRatio = minPairSpread / Math.max(srcSpread, tgtSpread, EPS);
  if (nearRatio < 0.05) {
    warnings.push({
      code: 'NEAR_COINCIDENT',
      message: `对位点几乎挤在一起（最小间距仅为整体散布的 ${(nearRatio * 100).toFixed(1)}%）：旋转/缩放的误差会被放大，条件数很差。请拉开点距或禁用多余点。`,
      pointIds: pairs.map((p) => p.id),
    });
  }

  // ---- Hartley 归一化 ----
  const srcC = centroid(pairs.map((p) => p.source));
  const tgtC = centroid(pairs.map((p) => p.target));
  const sNorm = Math.SQRT2 / Math.max(srcSpread, EPS);
  const tNorm = Math.SQRT2 / Math.max(tgtSpread, EPS);
  const normSrc: Similarity = { a: sNorm, b: 0, tx: -sNorm * srcC.x, ty: -sNorm * srcC.y };
  const normTgt: Similarity = { a: tNorm, b: 0, tx: -tNorm * tgtC.x, ty: -tNorm * tgtC.y };

  // 归一化空间中的 4x4 法方程（结构见 README）：
  // 对角元为 D, D, n, n；平移块与线性块因取重心而解耦。
  let D = 0;
  let numA = 0;
  let numB = 0;
  for (const p of pairs) {
    const x = applySim(normSrc, p.source);
    const u = applySim(normTgt, p.target);
    D += x.x * x.x + x.y * x.y;
    numA += x.x * u.x + x.y * u.y;
    numB += x.x * u.y - x.y * u.x;
  }
  const eig = [D, D, n, n];
  const conditionNumber = Math.max(...eig) / Math.max(Math.min(...eig), EPS);
  if (conditionNumber > 1e6) {
    warnings.push({
      code: 'ILL_CONDITIONED',
      message: `法方程条件数 κ=${conditionNumber.toExponential(1)}，变换病态：对位点的微小误差会导致旋转/缩放剧烈变化。`,
      pointIds: pairs.map((p) => p.id),
    });
    return empty('ill-conditioned', warnings);
  }

  const an = numA / D;
  const bn = numB / D;
  const simNorm: Similarity = { a: an, b: bn, tx: 0, ty: 0 };
  // 还原到原坐标：T = normTgt^{-1} ∘ simNorm ∘ normSrc
  const sim = composeSim(invertSim(normTgt), composeSim(simNorm, normSrc));

  const res = fillResiduals(sim, allPairs, residuals, residualVectors);

  // ---- 坏点/错配诊断 ----
  // n=3 时不存在冗余子集，直接按残差阈值判；n>=4 用 RANSAC 三点投票，
  // 避免一个坏点把全点 LS 带偏后残差互相掩盖。内部重拟合（共识集）跳过。
  let ransac: RansacResult;
  if (skipDiagnosis) {
    ransac = {
      inlierIds: pairs.map((p) => p.id),
      outlierIds: [],
      consensusSim: sim,
      consensusRms: res.rms,
      threshold: 0,
    };
  } else if (n >= 4) {
    ransac = ransacDiagnose(pairs);
  } else {
    const threshold = Math.max(0.03 * tgtSpread, 0.5);
    const bad = pairs.filter((p) => (residuals.get(p.id) ?? 0) > threshold).map((p) => p.id);
    ransac = {
      inlierIds: pairs.filter((p) => !bad.includes(p.id)).map((p) => p.id),
      outlierIds: bad,
      consensusSim: bad.length === 0 ? sim : null,
      consensusRms: bad.length === 0 ? res.rms : 0,
      threshold,
    };
  }
  outlierIds.push(...ransac.outlierIds);
  if (outlierIds.length > 0) {
    if (outlierIds.length >= 2 || ransac.inlierIds.length < n - 1) {
      warnings.push({
        code: 'SWAP_SUSPECT',
        message: `有 ${outlierIds.length} 个点不被任何三点模型接受（${outlierIds.join('、')}）：疑似特征点错/互换。当前显示的是被错点带偏的全点最小二乘结果，不要直接采信；可对照“共识集参考”或临时禁用这些点。`,
        pointIds: [...outlierIds],
      });
    } else {
      warnings.push({
        code: 'OUTLIER',
        message: `点 ${outlierIds[0]} 残差异常（超过 RANSAC 阈值 ${ransac.threshold.toFixed(1)} 个局部单位）：可能点错位置，也可临时禁用该点观察其余点的配准结果。`,
        pointIds: [...outlierIds],
      });
    }
  }

  if (n === 2) {
    const baseline = dist(pairs[0].source, pairs[1].source);
    warnings.push({
      code: 'NO_REDUNDANCY',
      message:
        '只有两个对位点：相似变换被唯一确定、残差恒为 0，没有任何冗余可以发现点错。两点式配准无法自检，建议至少使用 3 个分布开的点。',
      pointIds: pairs.map((p) => p.id),
    });
    const diag = Math.hypot(srcSpread * 2, tgtSpread * 2);
    if (baseline < 0.15 * diag) {
      warnings.push({
        code: 'SHORT_BASELINE',
        message: '两点间距相对图幅过短，小的点击误差会被放大为明显的角度/尺度误差。',
        pointIds: pairs.map((p) => p.id),
      });
    }
  }

  const status: FitStatus =
    warnings.some((w) => w.code === 'NEAR_COINCIDENT')
      ? 'ill-conditioned'
      : res.maxAbs <= EPS * Math.max(1, tgtSpread)
        ? 'exact'
        : 'ok';

  return {
    status,
    sim,
    n,
    rms: res.rms,
    maxAbsResidual: res.maxAbs,
    residuals,
    residualVectors,
    conditionNumber,
    minPairSpread,
    warnings,
    outlierIds,
    consensusIds: ransac.inlierIds,
    consensusSim: ransac.consensusSim,
    consensusRms: ransac.consensusRms,
    ransacThreshold: ransac.threshold,
    fittedScale: simScale(sim),
    fittedAngleDeg: normalizeAngleDeg(simAngleDeg(sim)),
  };
}

function fillResiduals(
  sim: Similarity,
  allPairs: FitPointPair[],
  residuals: Map<string, number>,
  residualVectors: Map<string, Vec2>,
): { rms: number; maxAbs: number } {
  let sumSq = 0;
  let maxAbs = 0;
  let count = 0;
  for (const p of allPairs) {
    const projected = applySim(sim, p.source);
    const rv = sub(p.target, projected);
    const r = Math.hypot(rv.x, rv.y);
    residuals.set(p.id, r);
    residualVectors.set(p.id, rv);
    if (p.enabled) {
      sumSq += r * r;
      maxAbs = Math.max(maxAbs, r);
      count++;
    }
  }
  return { rms: count > 0 ? Math.sqrt(sumSq / count) : 0, maxAbs };
}

/**
 * RANSAC 鲁棒诊断：枚举全部三点组合拟合，按“目标散布 3%”阈值投票出共识集。
 * 配准通常只有 3~8 个点，组合数最多 C(8,3)=56，全枚举即可且完全确定。
 * 坏点/互换点不被任何三点模型接受，从而不会被全点 LS 的残差掩盖。
 */
interface RansacResult {
  inlierIds: string[];
  outlierIds: string[];
  consensusSim: Similarity | null;
  consensusRms: number;
  threshold: number;
}

function ransacDiagnose(pairs: FitPointPair[]): RansacResult {
  const n = pairs.length;
  const fallback: RansacResult = {
    inlierIds: pairs.map((p) => p.id),
    outlierIds: [],
    consensusSim: null,
    consensusRms: 0,
    threshold: 0,
  };
  if (n < 3) return fallback;

  const threshold = Math.max(0.03 * rmsSpread(pairs.map((p) => p.target)), 0.5);
  let best: { inlierIds: string[]; rms: number } | null = null;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const triplet = [pairs[i], pairs[j], pairs[k]];
        const tripletFit = fitSimilarity(triplet, { skipDiagnosis: true });
        if (!tripletFit.sim) continue;
        const inlierIds: string[] = [];
        let sumSq = 0;
        for (const p of pairs) {
          const r = dist(applySim(tripletFit.sim, p.source), p.target);
          if (r <= threshold) {
            inlierIds.push(p.id);
            sumSq += r * r;
          }
        }
        const rms = Math.sqrt(sumSq / inlierIds.length);
        if (!best || inlierIds.length > best.inlierIds.length ||
          (inlierIds.length === best.inlierIds.length && rms < best.rms)) {
          best = { inlierIds, rms };
        }
      }
    }
  }

  if (!best) return fallback;
  const outlierIds = pairs.filter((p) => !best!.inlierIds.includes(p.id)).map((p) => p.id);

  let consensusSim: Similarity | null = null;
  let consensusRms = 0;
  if (best.inlierIds.length >= 2) {
    const cf = fitSimilarity(
      pairs.filter((p) => best!.inlierIds.includes(p.id)),
      { skipDiagnosis: true },
    );
    consensusSim = cf.sim;
    consensusRms = cf.rms;
  }
  return {
    inlierIds: best.inlierIds,
    outlierIds,
    consensusSim,
    consensusRms,
    threshold,
  };
}

function centroid(points: Vec2[]): Vec2 {
  const s = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: s.x / points.length, y: s.y / points.length };
}

function rmsSpread(points: Vec2[]): number {
  const c = centroid(points);
  const meanSq = points.reduce((acc, p) => acc + (p.x - c.x) ** 2 + (p.y - c.y) ** 2, 0) / points.length;
  return Math.sqrt(meanSq);
}

function minPairDistance(points: Vec2[]): number {
  let min = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      min = Math.min(min, dist(points[i], points[j]));
    }
  }
  return min === Infinity ? 0 : min;
}
