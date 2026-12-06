/* 示例数据与本地持久化。导出/重开保留相接、未知、相交三态及观察位置。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Store = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SCHEMA_VERSION = 1;
  const STORAGE_KEY = 'section-checker:v1';

  /**
   * 示例一（对应需求第 5 条）：
   * 层 A 上边恒 y=2；下边 x=0 时 y=6、x=8 时收拢到 y=2
   * → x=4 厚 2 格、x=8 厚 0 格（尖灭）；
   * x=3..5 标为没看见 → x=4 读到未知。
   */
  function sampleWedge() {
    return {
      schemaVersion: SCHEMA_VERSION,
      probeX: 4,
      boundaries: [
        { id: 'b0', vertices: [{ x: 0, y: 1 }, { x: 10, y: 1 }], gaps: [] },
        {
          id: 'b1',
          vertices: [{ x: 0, y: 2 }, { x: 10, y: 2 }],
          gaps: []
        },
        {
          id: 'b2',
          vertices: [{ x: 0, y: 6 }, { x: 8, y: 2 }, { x: 10, y: 2 }],
          gaps: [{ x0: 3, x1: 5 }] // 没看见的一段边界，独立于顶点
        },
        { id: 'b3', vertices: [{ x: 0, y: 8.5 }, { x: 4, y: 8.2 }, { x: 10, y: 7.6 }], gaps: [] }
      ],
      layers: [
        { id: 'L1', upperId: 'b0', lowerId: 'b1', label: '盖层' },
        { id: 'L2', upperId: 'b1', lowerId: 'b2', label: 'A' },
        { id: 'L3', upperId: 'b2', lowerId: 'b3', label: 'B' }
      ]
    };
  }

  /** 示例二：人为把层 B 的下界折到上界之上，演示相交矛盾的坐标报告。 */
  function sampleCross() {
    const m = sampleWedge();
    m.probeX = 7.2;
    const b3 = m.boundaries.find((b) => b.id === 'b3');
    b3.vertices = [
      { x: 0, y: 8.5 },
      { x: 6, y: 7.4 },
      { x: 7.5, y: 1.4 },
      { x: 9, y: 5.2 },
      { x: 10, y: 7.6 }
    ];
    return m;
  }

  function validate(model) {
    if (!model || typeof model !== 'object') throw new Error('文件内容不是有效对象');
    if (!Array.isArray(model.boundaries) || model.boundaries.length < 2) throw new Error('至少需要两条边界');
    if (!Array.isArray(model.layers) || model.layers.length < 1) throw new Error('至少需要一层');
    const ids = new Set();
    for (const b of model.boundaries) {
      if (!b.id || ids.has(b.id)) throw new Error('边界 id 缺失或重复: ' + b.id);
      ids.add(b.id);
      if (!Array.isArray(b.vertices) || b.vertices.length < 2) throw new Error('边界 ' + b.id + ' 至少两个顶点');
      let px = -Infinity;
      for (const v of b.vertices) {
        if (typeof v.x !== 'number' || typeof v.y !== 'number' || v.x < 0 || v.x > 10 || v.y < 0 || v.y > 10)
          throw new Error('边界 ' + b.id + ' 存在越界或非数值顶点');
        if (v.x < px - 1e-9) throw new Error('边界 ' + b.id + ' 顶点未按 x 递增');
        px = v.x;
      }
      for (const g of b.gaps || []) {
        if (typeof g.x0 !== 'number' || typeof g.x1 !== 'number' || !(g.x1 > g.x0))
          throw new Error('边界 ' + b.id + ' 的未见段无效');
      }
    }
    const layerIds = new Set();
    for (const l of model.layers) {
      if (!l.id || layerIds.has(l.id)) throw new Error('层 id 缺失或重复: ' + l.id);
      layerIds.add(l.id);
      if (!ids.has(l.upperId) || !ids.has(l.lowerId) || l.upperId === l.lowerId)
        throw new Error('层 ' + l.id + ' 引用的边界不存在或相同');
      if (typeof l.label !== 'string' || !l.label.trim()) throw new Error('层 ' + l.id + ' 缺少编号');
    }
    if (typeof model.probeX !== 'number' || model.probeX < 0 || model.probeX > 10) model.probeX = 4;
    model.schemaVersion = SCHEMA_VERSION;
    return model;
  }

  function save(model) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(model));
      return true;
    } catch {
      return false;
    }
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return validate(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function clear() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }

  return { SCHEMA_VERSION, STORAGE_KEY, sampleWedge, sampleCross, validate, save, load, clear };
});
