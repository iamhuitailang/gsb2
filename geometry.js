/*
 * 纯几何模块：原版坐标 <-> 纸面（视图）坐标 <-> 屏幕像素 的全部换算。
 * 不依赖 DOM，可直接在 Node 中被测试引用，也由 index.html 在浏览器中加载。
 *
 * 坐标约定：
 *  - 原版坐标 original：版片自身坐标系，单位毫米，数据永不改动。
 *  - 纸面坐标 paper：版片经过翻面/转向后的桌面坐标系（刚体变换结果）。
 *  - 屏幕坐标 screen：SVG 像素坐标，由每片独立的相机（平移 pan + 缩放 zoom）决定。
 */
(function (global) {
  const PT = {};

  PT.v = (x, y) => ({ x, y });
  PT.add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
  PT.sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  PT.mul = (a, k) => ({ x: a.x * k, y: a.y * k });
  PT.dist = (a, b) => Math.hypot(a.x - b.x, b.y - a.y);

  /** 方位角（度，0~360），在调用方给定的坐标系内度量 */
  PT.azimuth = (a, b) => {
    let d = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (d < 0) d += 360;
    return d;
  };

  PT.normDeg = (d) => ((d % 360) + 360) % 360;

  /**
   * 原版 -> 纸面：先按 y 轴镜像翻面，再旋转。
   * 翻面与旋转都是刚体变换，不改变任意两点间距离。
   */
  PT.applyOrient = (p, o) => {
    const q = o.flipped ? { x: -p.x, y: p.y } : { x: p.x, y: p.y };
    const a = ((o.rotationDeg || 0) * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return { x: q.x * c - q.y * s, y: q.x * s + q.y * c };
  };

  /** 纸面 -> 原版：applyOrient 的逆变换，用于把点击位置还原成原版坐标 */
  PT.invertOrient = (p, o) => {
    const a = (-(o.rotationDeg || 0) * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const q = { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
    return o.flipped ? { x: -q.x, y: q.y } : q;
  };

  /**
   * 对齐平移量：让 B 的锚点（纸面位置）与 A 的锚点重合所需的位移。
   * 只使用平移 + 已有的翻面/转向，比例恒为 1:1，不引入缩放。
   */
  PT.alignShift = (anchorAOrig, orientA, anchorBOrig, orientB) =>
    PT.sub(
      PT.applyOrient(anchorAOrig, orientA),
      PT.applyOrient(anchorBOrig, orientB)
    );

  PT.bbox = (pts) => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  };

  /** 计算让 bbox 适配 size 像素画布（留 margin 边距）的缩放系数 px/mm */
  PT.fitZoom = (bounds, size, margin) => {
    const w = Math.max(1e-6, bounds.maxX - bounds.minX);
    const h = Math.max(1e-6, bounds.maxY - bounds.minY);
    return (size - 2 * margin) / Math.max(w, h);
  };

  /** 纸面 mm -> 屏幕 px */
  PT.toScreen = (p, cam, size) => ({
    x: size / 2 + (p.x - cam.pan.x) * cam.zoom,
    y: size / 2 + (p.y - cam.pan.y) * cam.zoom,
  });

  /** 屏幕 px -> 纸面 mm */
  PT.toPaper = (s, cam, size) => ({
    x: (s.x - size / 2) / cam.zoom + cam.pan.x,
    y: (s.y - size / 2) / cam.zoom + cam.pan.y,
  });

  /** 射线法判断点是否在多边形内（用于确认点击确实落在纸面上） */
  PT.pointInPolygon = (p, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      const intersect =
        yi > p.y !== yj > p.y &&
        p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  };

  /** 在候选点中找距离 p 最近、且不超过 maxDist 的点 */
  PT.nearest = (p, candidates, maxDist) => {
    let best = null;
    let bestD = maxDist;
    for (const c of candidates) {
      const d = PT.dist(p, c);
      if (d <= bestD) {
        bestD = d;
        best = c;
      }
    }
    return best ? { point: best, dist: bestD } : null;
  };

  PT.fmtMm = (v) => `${v.toFixed(2)} mm`;
  PT.fmtDeg = (v) => `${v.toFixed(1)}°`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PT;
  } else {
    global.PT = PT;
  }
})(typeof window !== 'undefined' ? window : globalThis);
