// 切面与三角网格求交引擎
//
// 关键鲁棒性设计（对应需求 2：顶点 / 整条边 / 贴面不产生重复线）：
// 1. 顶点按容差吸附（SnapMap 网格哈希），多个三角形共享的交点只建一个节点；
// 2. 重合线段按吸附后的节点对几何去重并合并来源面，不依赖网格是否索引共享
//    （STL 每个三角形自带独立顶点也能正确去重）；
// 3. 贴面三角形只输出贴面区域的边界边，内部剖分边（如矩形面的对角线）剔除；
// 4. mesh.internalEdges 显式标注的"纯剖分边"（端盖环带的人工对角线等）
//    即使落在切面上也不发射——它们不是模型的真实边界，
//    避免把外轮廓与孔洞错误缝合；
// 5. 切面恰好过顶点时，相邻三角形在该顶点共享同一吸附节点，不产生零长度重线。

import { planeDistance, lerp, autoTolerance, normalize } from './math3d.js';

// 基于均匀网格哈希的点吸附器：坐标按 tol 量化到网格单元，
// 在 3×3×3 邻域内按"实际欧氏距离 < tol"匹配既有节点。
// 注意不能只按 cell 归属判断——坐标恰在单元边界两侧（如 ±1e-15 对 cell 0/-1）
// 的近重合点会被分进不同 cell，必须用真实距离兜底。
class SnapMap {
  constructor(tol) {
    this.tol = tol;
    this.cells = new Map(); // "ix,iy,iz" -> [nodeIndex,...]
    this.points = [];
  }

  _key(ix, iy, iz) {
    return ix + ',' + iy + ',' + iz;
  }

  add(p) {
    const tol = this.tol;
    const tol2 = tol * tol;
    const ix = Math.floor(p[0] / tol);
    const iy = Math.floor(p[1] / tol);
    const iz = Math.floor(p[2] / tol);
    let best = -1;
    let bestD2 = tol2;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = this.cells.get(this._key(ix + dx, iy + dy, iz + dz));
          if (!list) continue;
          for (const ni of list) {
            const q = this.points[ni];
            const d2 =
              (q[0] - p[0]) ** 2 +
              (q[1] - p[1]) ** 2 +
              (q[2] - p[2]) ** 2;
            if (d2 <= bestD2) {
              bestD2 = d2;
              best = ni;
            }
          }
        }
      }
    }
    if (best >= 0) {
      // 把微小残差吸收到既有节点，避免后续交点持续携带 1e-15 级噪声
      const q = this.points[best];
      q[0] = (q[0] + p[0]) / 2;
      q[1] = (q[1] + p[1]) / 2;
      q[2] = (q[2] + p[2]) / 2;
      return best;
    }
    const idx = this.points.length;
    this.points.push([p[0], p[1], p[2]]);
    const k = this._key(ix, iy, iz);
    const list = this.cells.get(k);
    if (list) list.push(idx);
    else this.cells.set(k, [idx]);
    return idx;
  }
}

// mesh: { positions: Float32Array|number[], indices?: number[] } — 无索引时按每 3 个位置一个三角形
// plane: { normal: [x,y,z]（会归一化）, point: [x,y,z] }
// opts: { tolerance?: number }
// 返回: { points: [[x,y,z],...], segments: [{a, b, face, faces, kind}] }
//   kind: 'plane' = 边落在切面上（贴面区域的边界）；'cross' = 三角形穿过切面的交线
export function computeSection(mesh, planeIn, opts = {}) {
  const plane = {
    point: planeIn.point,
    normal: normalize(planeIn.normal),
  };
  const tol = opts.tolerance ?? autoTolerance(mesh.positions);
  const snap = new SnapMap(tol);
  const segments = [];
  // 按吸附后的节点对做几何去重：不依赖网格是否共享顶点索引
  // （STL 每个三角形自带独立顶点，贴面边会被多个三角形重复报告）
  const edgeMap = new Map();
  const keyOf = (p1, p2) => {
    const a = snap.add(p1);
    const b = snap.add(p2);
    return a < b ? a + '-' + b : b + '-' + a;
  };

  const positions = mesh.positions;
  const indices =
    mesh.indices ??
    Array.from({ length: positions.length / 3 }, (_, i) => i);
  const triCount = indices.length / 3;

  // 预计算每个三角形顶点与平面的有向距离及分类
  // 判为"面上"的顶点直接投影到平面，消除 sin/cos 带来的 1e-15 级残差，
  // 否则交点会带着微小偏移吸附到错误的网格节点上
  const tris = new Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const tri = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    const rawPts = tri.map((vi) => {
      const k = vi * 3;
      return [positions[k], positions[k + 1], positions[k + 2]];
    });
    const d = rawPts.map((q) => planeDistance(plane, q));
    const s = d.map((v) => (Math.abs(v) <= tol ? 0 : v > 0 ? 1 : -1));
    const pts = rawPts.map((q, k) =>
      s[k] === 0
        ? [
            q[0] - plane.normal[0] * d[k],
            q[1] - plane.normal[1] * d[k],
            q[2] - plane.normal[2] * d[k],
          ]
        : q
    );
    tris[t] = { tri, pts, d, s, nZero: s.filter((v) => v === 0).length };
  }

  // 内部剖分边集合：复用三角形预计算的（已投影）顶点坐标生成几何键，
  // 保证与第二遍发射线段时的键完全一致。这些边只是三角化引入的，
  // 不是模型真实边界，落在切面上时跳过，避免把独立轮廓缝合
  const projectedVert = new Map(); // 全局顶点索引 -> 投影后坐标
  for (const tr of tris) {
    tr.tri.forEach((vi, k) => {
      if (!projectedVert.has(vi)) projectedVert.set(vi, tr.pts[k]);
    });
  }
  const internalEdgeKeys = new Set();
  if (mesh.internalEdges) {
    for (const [i, j] of mesh.internalEdges) {
      const pi = projectedVert.get(i) ?? [
        positions[i * 3],
        positions[i * 3 + 1],
        positions[i * 3 + 2],
      ];
      const pj = projectedVert.get(j) ?? [
        positions[j * 3],
        positions[j * 3 + 1],
        positions[j * 3 + 2],
      ];
      internalEdgeKeys.add(keyOf(pi, pj));
    }
  }

  // 第一遍：收集贴面三角形的边。
  // internalPlaneEdges：被 >=2 个贴面三角形共享的边=贴面区域内部剖分边（如矩形对角线），剔除
  const coplanarEdgeCount = new Map();
  const coplanarFaces = [];
  for (let t = 0; t < triCount; t++) {
    const { pts, nZero } = tris[t];
    if (nZero !== 3) continue;
    coplanarFaces.push(t);
    for (let k = 0; k < 3; k++) {
      const key = keyOf(pts[k], pts[(k + 1) % 3]);
      coplanarEdgeCount.set(key, (coplanarEdgeCount.get(key) ?? 0) + 1);
    }
  }
  const internalPlaneEdges = new Set();
  for (const [key, count] of coplanarEdgeCount) {
    if (count >= 2) internalPlaneEdges.add(key);
  }

  // 发射一条线段：端点经吸附，零长度丢弃；重合线段只保留一条并合并来源面
  const emit = (p1, p2, face, kind) => {
    const a = snap.add(p1);
    const b = snap.add(p2);
    if (a === b) return;
    const key = a < b ? a + '-' + b : b + '-' + a;
    const existing = edgeMap.get(key);
    if (existing !== undefined) {
      if (!existing.faces.includes(face)) existing.faces.push(face);
      return;
    }
    const seg = { a, b, face, faces: [face], kind };
    edgeMap.set(key, seg);
    segments.push(seg);
  };

  const intersectEdge = (t, i, j) => {
    const dd = tris[t].d;
    const tt = dd[i] / (dd[i] - dd[j]);
    return lerp(tris[t].pts[i], tris[t].pts[j], tt);
  };

  for (let t = 0; t < triCount; t++) {
    const { pts, s, nZero } = tris[t];

    if (nZero === 3) {
      // 贴面三角形：内部剖分边（贴面共享或显式标注）剔除，只留贴面区域边界
      for (let k = 0; k < 3; k++) {
        const key = keyOf(pts[k], pts[(k + 1) % 3]);
        if (internalPlaneEdges.has(key) || internalEdgeKeys.has(key)) continue;
        emit(pts[k], pts[(k + 1) % 3], t, 'plane');
      }
    } else if (nZero === 2) {
      // 一条边在面上：只有当这条贴面边是"显式标注的内部剖分边"时才跳过
      // （内部边斜穿切面时走 nZero=0/1 分支正常产生交点，不受影响）
      const on = s.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
      const off = s.findIndex((v) => v !== 0);
      const key = keyOf(pts[on[0]], pts[on[1]]);
      if (s[off] !== 0 && !internalEdgeKeys.has(key)) {
        emit(pts[on[0]], pts[on[1]], t, 'cross');
      }
    } else if (nZero === 1) {
      const k = s.indexOf(0);
      const other = [0, 1, 2].filter((i) => i !== k);
      if (s[other[0]] + s[other[1]] === 0) {
        // 另两点分居两侧：面上顶点 + 对边交点，一条交线
        emit(pts[k], intersectEdge(t, other[0], other[1]), t, 'cross');
      }
      // 另两点同侧：三角形仅在顶点 k 处接触平面，不产生线段
    } else if (!(s[0] === s[1] && s[1] === s[2])) {
      // 无顶点在面上且三点不同侧：一点对两点，两条边各产生一个交点
      const lone = s.findIndex(
        (v, i) => v !== s[(i + 1) % 3] && v !== s[(i + 2) % 3]
      );
      emit(
        intersectEdge(t, lone, (lone + 1) % 3),
        intersectEdge(t, lone, (lone + 2) % 3),
        t,
        'cross'
      );
    }
  }

  // 防御：若贴面边同时被跨切交线覆盖（同一节点对），保留一条并统一来源
  return { points: snap.points, segments, tolerance: tol, coplanarFaces };
}
