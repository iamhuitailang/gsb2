// 代码生成的样例三角网格（对应需求 6：通孔盒子 + 缺一面的盒子）
// 网格统一表示为 { positions: number[](xyz 扁平), indices: number[](每 3 个一个三角形) }

// 普通轴对齐盒子，可指定缺失的面；faceNames: '+x','-x','+y','-y','+z','-z'
export function makeBox(w, h, d, opts = {}) {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const skip = new Set(opts.skipFaces ?? []);
  const positions = [];
  const indices = [];
  // 每个面 4 个角点（从面外侧看为逆时针）+ 两个三角形
  const faces = [
    { name: '+x', n: [1, 0, 0], corners: [[hx, -hy, -hz], [hx, -hy, hz], [hx, hy, hz], [hx, hy, -hz]] },
    { name: '-x', n: [-1, 0, 0], corners: [[-hx, -hy, hz], [-hx, -hy, -hz], [-hx, hy, -hz], [-hx, hy, hz]] },
    { name: '+y', n: [0, 1, 0], corners: [[-hx, hy, -hz], [hx, hy, -hz], [hx, hy, hz], [-hx, hy, hz]] },
    { name: '-y', n: [0, -1, 0], corners: [[-hx, -hy, hz], [hx, -hy, hz], [hx, -hy, -hz], [-hx, -hy, -hz]] },
    { name: '+z', n: [0, 0, 1], corners: [[hx, -hy, hz], [-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz]] },
    { name: '-z', n: [0, 0, -1], corners: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz]] },
  ];
  for (const f of faces) {
    if (skip.has(f.name)) continue;
    const base = positions.length / 3;
    for (const c of f.corners) positions.push(...c);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, indices };
}

// 缺一面的盒子（默认缺 +Y 顶面）：开放网格，切到开口处会得到断开边
export function makeOpenBox(w, h, d, missingFace = '+y') {
  return makeBox(w, h, d, { skipFaces: [missingFace] });
}

// 带通孔的盒子：沿 X 轴贯通的圆孔，水密网格，顶点全部显式焊接
//
// 端盖（x=±hx 的环形面）采用"同心环四边形网格"：
// 在矩形外边界与圆孔之间插入若干中间环（按半径线性插值），
// 相邻环之间用四边形连接，所有边都是端盖的真实表面边，
// 不存在需要特殊标注的内部对角线——任意平面剖切都能得到
// 完整且不断裂的"外轮廓 + 内孔轮廓"。
// 侧面与内孔壁沿 X 方向条带化。
export function makeHoledBox(w, h, d, radius, segments = 48, radialRings = 4) {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const positions = [];
  const indices = [];

  const addVert = (p) => {
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    return idx;
  };
  const quad = (a, b, c, d2) => indices.push(a, b, c, a, c, d2);

  // 同一角度 θ 下，半径比例 f（0=内圆孔，1=外矩形边界）上的点
  const ringPoint = (x, theta, f) => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const m = Math.max(Math.abs(c), Math.abs(s));
    const oy = (hy * c) / m; // 外矩形边界点
    const oz = (hz * s) / m;
    const iy = radius * c; // 内圆孔点
    const iz = radius * s;
    return [x, iy + (oy - iy) * f, iz + (oz - iz) * f];
  };

  const thetas = Array.from(
    { length: segments },
    (_, i) => (i / segments) * Math.PI * 2
  );
  // 半径比例：0 是内孔，1 是外边界，中间均匀插入 radialRings-1 个环
  const fractions = [0];
  for (let k = 1; k < radialRings; k++) fractions.push(k / radialRings);
  fractions.push(1);

  // 每个端面、每个半径环的节点索引 [ring][segment]
  const cap = {};
  for (const x of [-hx, hx]) {
    cap[x] = fractions.map((f) =>
      thetas.map((t) => addVert(ringPoint(x, t, f)))
    );
  }

  // 端盖：相邻半径环之间的四边形（全部为真实表面边）
  for (const x of [-hx, hx]) {
    for (let r = 0; r < fractions.length - 1; r++) {
      const inner = cap[x][r];
      const outer = cap[x][r + 1];
      for (let i = 0; i < segments; i++) {
        const j = (i + 1) % segments;
        if (x < 0) quad(inner[i], inner[j], outer[j], outer[i]);
        else quad(inner[i], outer[i], outer[j], inner[j]);
      }
    }
  }

  // 四个侧面：两端最外环（f=1）之间的条带
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    const LO = cap[-hx][fractions.length - 1];
    const RO = cap[hx][fractions.length - 1];
    quad(LO[i], LO[j], RO[j], RO[i]);
  }

  // 内孔壁：两端最内环（f=0）之间的条带
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    const LI = cap[-hx][0];
    const RI = cap[hx][0];
    quad(LI[i], LI[j], RI[j], RI[i]);
  }

  return { positions, indices };
}

// 带盲孔的盒子：从 +Y 顶面向下钻一个不到底的圆柱孔（孔轴沿 Y）
// 水平切面（法向 Y）在孔底以上会得到"外矩形内含完整圆孔"的真正嵌套轮廓；
// 孔底以下只有外矩形。用于演示外轮廓/孔洞/围合面积的区分（需求 3）。
//
// 构造：五个完整面 + 顶面环带（外矩形含圆孔）+ 圆柱孔壁 + 孔底圆盘。
// 顶面与孔底都用同心环四边形网格，避免内部对角线污染截面。
export function makeBlindHoleBox(
  w,
  h,
  d,
  radius,
  holeDepth,
  segments = 48,
  radialRings = 4
) {
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const yTop = hy;
  const yBottom = hy - holeDepth; // 孔底高度
  const positions = [];
  const indices = [];

  const addVert = (p) => {
    const idx = positions.length / 3;
    positions.push(p[0], p[1], p[2]);
    return idx;
  };
  const tri = (a, b, c) => indices.push(a, b, c);
  const quad = (a, b, c, d2) => indices.push(a, b, c, a, c, d2);

  const thetas = Array.from(
    { length: segments },
    (_, i) => (i / segments) * Math.PI * 2
  );
  // 水平面上、半径比例 f（0=孔边圆，1=外矩形）处的点
  const horizontalPoint = (y, theta, f) => {
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const m = Math.max(Math.abs(c), Math.abs(s));
    const ox = (hx * c) / m;
    const oz = (hz * s) / m;
    const ix = radius * c;
    const iz = radius * s;
    return [ix + (ox - ix) * f, y, iz + (oz - iz) * f];
  };
  const fractions = [0];
  for (let k = 1; k < radialRings; k++) fractions.push(k / radialRings);
  fractions.push(1);

  // ---- 顶面环带（y=yTop）：外矩形到孔边圆 ----
  const topRing = fractions.map((f) =>
    thetas.map((t) => addVert(horizontalPoint(yTop, t, f)))
  );
  for (let r = 0; r < fractions.length - 1; r++) {
    const inner = topRing[r];
    const outer = topRing[r + 1];
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      // 从 +Y 外侧看为逆时针
      quad(inner[i], outer[i], outer[j], inner[j]);
    }
  }

  // ---- 孔底圆盘（y=yBottom）：中心 + 同心环，扇形 + 环带 ----
  const centerBottom = addVert([0, yBottom, 0]);
  const bottomRing = fractions
    .slice(0, -1) // 不含最外环（最外环即孔边圆，与孔壁焊接）
    .map((f) =>
      thetas.map((t) => addVert(horizontalPoint(yBottom, t, f)))
    );
  // 中心扇形（中心到第一个环）
  const firstBottom = bottomRing[0];
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    tri(centerBottom, firstBottom[j], firstBottom[i]);
  }
  // 孔底环带
  for (let r = 0; r < bottomRing.length - 1; r++) {
    const inner = bottomRing[r];
    const outer = bottomRing[r + 1];
    for (let i = 0; i < segments; i++) {
      const j = (i + 1) % segments;
      tri(inner[i], outer[j], outer[i]);
      tri(inner[i], inner[j], outer[j]);
    }
  }

  // ---- 圆柱孔壁：顶面孔边圆 -> 孔底孔边圆（两者都是 f=0 环）----
  const topHole = topRing[0];
  const bottomHole = bottomRing[0];
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    // 法向朝孔内
    quad(topHole[i], bottomHole[i], bottomHole[j], topHole[j]);
  }

  // ---- 五个完整外表面（底面 + 四个侧面，顶面已是环带）----
  const side = (corners) => {
    const ids = corners.map((p) => addVert(p));
    quad(ids[0], ids[1], ids[2], ids[3]);
  };
  side([[-hx, -hy, hz], [hx, -hy, hz], [hx, -hy, -hz], [-hx, -hy, -hz]]); // -Y 底
  side([[-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz]]); // -Z
  side([[hx, -hy, hz], [-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz]]); // +Z
  side([[-hx, -hy, hz], [-hx, -hy, -hz], [-hx, hy, -hz], [-hx, hy, hz]]); // -X
  side([[hx, -hy, -hz], [hx, -hy, hz], [hx, hy, hz], [hx, hy, -hz]]); // +X

  return { positions, indices };
}

// 网格包围盒
export function meshBounds(mesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return {
    min,
    max,
    center: min.map((v, k) => (v + max[k]) / 2),
    size: max.map((v, k) => v - min[k]),
  };
}
