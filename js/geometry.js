/*
 * 剖面核对几何核心（无 DOM 依赖，浏览器与 Node 共用）
 *
 * 模型约定：
 *  - 模型坐标 x,y 均为 0..10 的“格”，y 向下增大；厚度 = 下界 y - 上界 y
 *  - boundary: { id, vertices:[{x,y}...按 x 递增], gaps:[{x0,x1}...] }
 *    gaps 是独立于顶点的“未见段”数据，拖点不会改写缺口，未知中段不会被自动补成连续线
 *  - layer: { id, upperId, lowerId, label }，两条边界夹一层
 *  - 三种持久状态均由几何 + 缺口导出：
 *      相接（尖灭/共线）、未知（缺口）、相交（矛盾，带坐标）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Geo = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const EPS = 1e-9;
  const R = (v) => Math.round(v * 1e6) / 1e6;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sign = (v) => (v > EPS ? 1 : v < -EPS ? -1 : 0);
  const fmt = (v) => {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? '0' : String(r);
  };

  /** x 是否落在某条边界的未见缺口内（缺口端点本身仍视为有据点） */
  function inGap(b, x) {
    return (b.gaps || []).some((g) => x > g.x0 + EPS && x < g.x1 - EPS);
  }

  /** 边界在 x 处的 y；超出顶点定义域返回 null，缺口内 observed=false */
  function yAt(b, x) {
    const vs = b.vertices;
    if (x < vs[0].x - EPS || x > vs[vs.length - 1].x + EPS) return null;
    let i = 0;
    while (i < vs.length - 1 && x > vs[i + 1].x + EPS) i++;
    const a = vs[i];
    const c = vs[Math.min(i + 1, vs.length - 1)];
    let y;
    if (Math.abs(c.x - a.x) <= EPS) y = a.y;
    else {
      const t = clamp((x - a.x) / (c.x - a.x), 0, 1);
      y = a.y + t * (c.y - a.y);
    }
    return { y, observed: !inGap(b, x) };
  }

  /** 一层两条边界的共同定义域（夹得出层的横向范围） */
  function layerDomain(u, d) {
    const lo = Math.max(u.vertices[0].x, d.vertices[0].x);
    const hi = Math.min(u.vertices[u.vertices.length - 1].x, d.vertices[d.vertices.length - 1].x);
    return hi <= lo + EPS ? null : { lo, hi };
  }

  /** 两条边界在共同定义域内的全部断点：顶点 x + 缺口边 */
  function breakpoints(u, d, lo, hi) {
    const xs = new Set([R(lo), R(hi)]);
    for (const b of [u, d]) {
      for (const v of b.vertices) if (v.x >= lo - EPS && v.x <= hi + EPS) xs.add(R(clamp(v.x, lo, hi)));
      for (const g of b.gaps || []) {
        if (g.x0 > lo + EPS && g.x0 < hi - EPS) xs.add(R(g.x0));
        if (g.x1 > lo + EPS && g.x1 < hi - EPS) xs.add(R(g.x1));
      }
    }
    return [...xs].sort((a, b) => a - b);
  }

  function deltaAt(u, d, x) {
    const a = yAt(u, x);
    const b = yAt(d, x);
    if (!a || !b || !a.observed || !b.observed) return null;
    return { delta: b.y - a.y, uy: a.y, dy: b.y };
  }

  /**
   * 扫描一层：尖灭点、相交矛盾点（含坐标）、共线相接段、有据/未知跨度
   * 缺口内部不判定相交——没看见的地方不能报矛盾。
   */
  function scanLayer(u, d) {
    const out = { pinch: [], cross: [], contact: [], observedSpans: [], unknownSpans: [], domain: null };
    const dom = layerDomain(u, d);
    if (!dom) return out;
    out.domain = dom;
    const ps = breakpoints(u, d, dom.lo, dom.hi);
    const pointSigns = new Map();
    let contactRun = null;

    for (let k = 0; k < ps.length - 1; k++) {
      const a = ps[k];
      const b = ps[k + 1];
      const mid = (a + b) / 2;
      const uMid = yAt(u, mid);
      const dMid = yAt(d, mid);
      const bothObserved = uMid && dMid && uMid.observed && dMid.observed;

      // 有据/未知跨度归并
      const spanClass = bothObserved ? 'observed' : 'unknown';
      const spans = spanClass === 'observed' ? out.observedSpans : out.unknownSpans;
      const last = spans[spans.length - 1];
      if (last && R(last.x1) === R(a)) last.x1 = b;
      else spans.push({ x0: a, x1: b });

      if (!bothObserved) {
        contactRun = null;
        continue;
      }

      const da = deltaAt(u, d, a);
      const db = deltaAt(u, d, b);
      for (const [px, pv, side] of [[a, da, 'left'], [b, db, 'right']]) {
        if (!pv) continue;
        const s = sign(pv.delta);
        if (!pointSigns.has(px)) pointSigns.set(px, { left: null, right: null });
        pointSigns.get(px)[side] = s;
      }

      // 整段重合 → 共线相接（厚度持续为 0，合法）
      if (Math.abs(da.delta) <= EPS && Math.abs(db.delta) <= EPS) {
        if (contactRun && R(contactRun.x1) === R(a)) contactRun.x1 = b;
        else { contactRun = { x0: a, x1: b }; out.contact.push(contactRun); }
        continue;
      }
      contactRun = null;

      // 严格穿过零点 → 相交矛盾
      if (sign(da.delta) * sign(db.delta) < 0) {
        const xr = a - (da.delta * (b - a)) / (db.delta - da.delta);
        const yu = yAt(u, xr).y;
        const yd = yAt(d, xr).y;
        out.cross.push({ x: R(xr), y: R((yu + yd) / 2) });
      }
    }

    // 断点上的零点：两侧异号为相交，否则为尖灭/相接点
    // 共线段只在入段处（尖灭尖端）报一次 pinch，段内与出段端点不重复报
    const coveredByContact = new Set();
    for (const g of out.contact) {
      for (const px2 of pointSigns.keys()) {
        if (px2 > g.x0 + EPS && px2 <= g.x1 + EPS) coveredByContact.add(px2);
      }
    }
    for (const [px, sg] of pointSigns) {
      const pv = deltaAt(u, d, px);
      if (!pv || Math.abs(pv.delta) > EPS) continue;
      const flips = sg.left !== null && sg.right !== null && sg.left + sg.right === 0 && sg.left !== 0;
      if (flips) {
        if (!out.cross.some((c) => Math.abs(c.x - px) <= EPS)) out.cross.push({ x: R(px), y: R(pv.uy) });
      } else if (!coveredByContact.has(px)) {
        out.pinch.push({ x: R(px), y: R(pv.uy) });
      }
    }
    out.cross.sort((a, b) => a.x - b.x);
    out.pinch.sort((a, b) => a.x - b.x);
    return out;
  }

  function boundaryMap(model) {
    const m = new Map();
    for (const b of model.boundaries) m.set(b.id, b);
    return m;
  }

  /** 全模型扫描，返回 layerId -> scanLayer 结果 */
  function scanModel(model) {
    const bm = boundaryMap(model);
    const res = new Map();
    for (const layer of model.layers) {
      const u = bm.get(layer.upperId);
      const d = bm.get(layer.lowerId);
      if (u && d) res.set(layer.id, scanLayer(u, d));
    }
    return res;
  }

  /**
   * 探测位置 x 处从顶到底每一层的读数
   * status: normal | pinch | cross | inverted | unknown | ended | not-started
   */
  function layerRowsAt(model, x, scans) {
    const bm = boundaryMap(model);
    const rows = [];
    for (const layer of model.layers) {
      const u = bm.get(layer.upperId);
      const d = bm.get(layer.lowerId);
      if (!u || !d) continue;
      const row = { layerId: layer.id, label: layer.label, status: 'normal', thickness: null, uy: null, dy: null, note: '' };
      const dom = layerDomain(u, d);
      const ua = yAt(u, x);
      const da = yAt(d, x);
      if (!dom || !ua || !da) {
        if (dom && x < dom.lo - EPS) row.status = 'not-started';
        else row.status = 'ended';
        row.note = row.status === 'ended' ? '该层已结束，不再对下一段补厚' : '尚未进入该层范围';
        rows.push(row);
        continue;
      }
      row.uy = R(ua.y);
      row.dy = R(da.y);
      if (!ua.observed || !da.observed) {
        row.status = 'unknown';
        row.note = '边界未见，厚度未知';
        rows.push(row);
        continue;
      }
      const t = da.y - ua.y;
      const scan = scans.get(layer.id);
      const nearCross = scan && scan.cross.some((c) => Math.abs(c.x - x) <= 0.011);
      const nearbyCross = scan && !nearCross && scan.cross.some((c) => Math.abs(c.x - x) <= 0.4);
      if (nearCross) {
        row.status = 'cross';
        row.thickness = R(t);
        row.note = '边线相交，层序矛盾';
      } else if (Math.abs(t) <= EPS) {
        const inContact = scan && scan.contact.some((g) => x >= g.x0 - EPS && x <= g.x1 + EPS);
        row.status = 'pinch';
        row.thickness = 0;
        row.note = inContact ? '共线相接，厚度为 0' : '尖灭点，此层到此结束';
      } else if (t < 0) {
        row.status = 'inverted';
        row.thickness = R(t);
        row.note = '下界跑到上界之上，数据矛盾';
      } else {
        row.status = 'normal';
        row.thickness = R(t);
        if (nearbyCross) {
          const c = scan.cross.find((c) => Math.abs(c.x - x) <= 0.4);
          row.note = '附近 0.4 格内有相交点 x=' + fmt(c.x) + '，请核对';
        }
      }
      rows.push(row);
    }
    return rows;
  }

  return { EPS, R, clamp, fmt, inGap, yAt, layerDomain, scanLayer, scanModel, layerRowsAt };
});
