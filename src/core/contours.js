// 交线线段 -> 轮廓链追踪 -> 二维投影分类
//
// 分类规则（对应需求 3）：
// - 端点度数为奇数的链必为断开边（open），不给面积；
// - 闭合轮廓按嵌套层级分类：偶数层=外轮廓（可围合区域），奇数层=孔洞，再内层=孤岛；
// - 区域面积 = 外轮廓面积 - 直接孔洞面积（孤岛再加回来），断口绝不自动补面。

import {
  orthoBasis,
  polygonArea2D,
  pointInPolygon2D,
  sub,
  dot,
  length,
  normalize,
} from './math3d.js';

// 把无向线段集合追踪为轮廓链；贴面区域的内部剖分边已在求交阶段剔除，
// 这里在统一邻接图上追踪，交叉点处按"最直走向"接续，避免十字交叉串错链
function traceChains(points, segments) {
  const adj = points.map(() => []);
  segments.forEach((seg, segIdx) => {
    adj[seg.a].push({ to: seg.b, segIdx });
    adj[seg.b].push({ to: seg.a, segIdx });
  });
  const used = new Array(segments.length).fill(false);
  const chains = [];

  const pickStraightest = (node, incomingDir) => {
    const candidates = adj[node].filter((c) => !used[c.segIdx]);
    if (candidates.length === 0) return null;
    if (incomingDir === null || candidates.length === 1) return candidates[0];
    let best = candidates[0];
    let bestDot = -Infinity;
    for (const c of candidates) {
      // 走向最直 = 新边方向与来向的反向夹角最小
      const dir = normalize(sub(points[c.to], points[node]));
      const score = dot(dir, [-incomingDir[0], -incomingDir[1], -incomingDir[2]]);
      if (score > bestDot) {
        bestDot = score;
        best = c;
      }
    }
    return best;
  };

  const walk = (startNode) => {
    const nodePath = [startNode];
    const segPath = [];
    let node = startNode;
    let incomingDir = null;
    let next = pickStraightest(node, null); // 起点在交叉点时先任选一条未用边
    while (next) {
      used[next.segIdx] = true;
      segPath.push(next.segIdx);
      incomingDir = normalize(sub(points[next.to], points[node]));
      node = next.to;
      nodePath.push(node);
      if (node === startNode) break; // 闭合回到起点
      next = pickStraightest(node, incomingDir);
    }
    return { nodePath, segPath };
  };

  // 1) 先从所有奇数度端点出发追踪断开链
  for (let i = 0; i < points.length; i++) {
    const degree = adj[i].filter((c) => !used[c.segIdx]).length;
    if (degree % 2 === 1) {
      const chain = walk(i);
      if (chain.segPath.length > 0) chains.push(chain);
    }
  }

  // 2) 剩余未用边组成闭合环（含交叉点拆分出的环）
  for (let i = 0; i < points.length; i++) {
    while (adj[i].some((c) => !used[c.segIdx])) {
      const chain = walk(i);
      if (chain.segPath.length === 0) break;
      chains.push(chain);
    }
  }
  return chains;
}

// 主入口：section = computeSection 的结果
export function buildContours(section, plane) {
  const { points, segments } = section;
  const { u, v, n } = orthoBasis(plane.normal);
  const origin = plane.point;
  const project = (p) => {
    const d = sub(p, origin);
    return [dot(d, u), dot(d, v)];
  };

  const chains = traceChains(points, segments);

  const contours = chains.map((chain, idx) => {
    const closed =
      chain.nodePath[0] === chain.nodePath[chain.nodePath.length - 1];
    const nodePath = closed ? chain.nodePath.slice(0, -1) : chain.nodePath;
    const pts3 = nodePath.map((i) => points[i]);
    const pts2 = pts3.map(project);
    const faceSet = new Set();
    for (const si of chain.segPath) {
      for (const f of segments[si].faces) faceSet.add(f);
    }
    let len = 0;
    for (const si of chain.segPath) {
      const s = segments[si];
      len += length(sub(points[s.b], points[s.a]));
    }
    const signedArea = closed ? polygonArea2D(pts2) : null;
    return {
      id: idx,
      closed,
      nodes: nodePath,
      points: pts3,
      points2D: pts2,
      length: len,
      signedArea,
      area: signedArea === null ? null : Math.abs(signedArea),
      faces: [...faceSet],
      segmentIndices: chain.segPath,
      role: closed ? 'outer' : 'open', // 嵌套分析后再细化
      depth: 0,
      parentId: null,
      regionArea: null,
    };
  });

  // ---- 闭合轮廓嵌套分析：按面积排序后用"点在多边形内"建树 ----
  // 面积最大的闭合环一定是最外层外轮廓；每个环的父亲是包含它的、面积最小的环。
  // 用环上多个采样点（而非单一质心）做包含判定，避免质心落在特殊位置导致互含成环。
  const closedOnes = contours
    .filter((c) => c.closed)
    .sort((a, b) => b.area - a.area);

  const samplePoints = (c) => {
    // 取首点、中点、1/4 点等多个样本，任一点被包含即认为环被包含
    const n = c.points2D.length;
    const picks = [0, Math.floor(n / 4), Math.floor(n / 2), Math.floor((3 * n) / 4)];
    return [...new Set(picks)].map((i) => c.points2D[i]);
  };
  const ringContains = (outer, inner) => {
    if (outer.area <= inner.area) return false;
    // 内环的所有采样点都在外环内才算包含
    return samplePoints(inner).every((pt) => pointInPolygon2D(pt, outer.points2D));
  };

  for (const c of closedOnes) {
    let parent = null;
    let parentArea = Infinity;
    for (const o of closedOnes) {
      if (o === c) continue;
      if (ringContains(o, c) && o.area < parentArea) {
        parent = o;
        parentArea = o.area;
      }
    }
    c.parentId = parent ? parent.id : null;
    c.depth = parent ? parent.depth + 1 : 0;
    c.role = c.depth % 2 === 0 ? 'outer' : 'hole';
  }

  // ---- 围合面积：外轮廓递归扣除孔洞（孤岛加回），只对闭合区域给结果 ----
  const byId = new Map(contours.map((c) => [c.id, c]));
  const subtreeArea = (c) => {
    let a = c.area; // 本层（外轮廓或孤岛）取正
    for (const child of closedOnes.filter((o) => o.parentId === c.id)) {
      a -= child.area; // 孔洞取负
      for (const grand of closedOnes.filter((o) => o.parentId === child.id)) {
        a += subtreeArea(grand); // 孔洞内的孤岛递归加回
      }
    }
    return a;
  };
  let totalEnclosed = 0;
  for (const c of closedOnes) {
    if (c.parentId === null) {
      c.regionArea = subtreeArea(c);
      totalEnclosed += c.regionArea;
    }
  }

  const summary = {
    total: contours.length,
    closed: closedOnes.length,
    holes: closedOnes.filter((c) => c.role === 'hole').length,
    open: contours.filter((c) => !c.closed).length,
    totalEnclosedArea: totalEnclosed,
  };

  return {
    contours,
    basis: { u, v, n },
    origin,
    summary,
    segments,
    points,
  };
}
