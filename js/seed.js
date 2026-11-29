/**
 * 预置示例数据：三处分区 + 若干共享参考材料。
 * 同一张材料可同时属于多个分区；审核状态与批注按「分区 × 材料」分别存放。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZRSeed = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const zones = [
    { id: 'z-prelude', name: '序厅·文明初光', desc: '展览入口的通史铺垫区' },
    { id: 'z-main', name: '主展区·盛世华章', desc: '核心文物与历史叙事区' },
    { id: 'z-temp', name: '临展区·民俗记忆', desc: '轮换的民俗专题展区' },
  ];

  const materials = [
    { id: 'M-001', code: 'M-001', title: '古代青铜器图谱', type: '图册', summary: '收录商周青铜礼器线描图 42 幅，标注器型与铭文。' },
    { id: 'M-002', code: 'M-002', title: '丝绸之路路线图', type: '地图', summary: '汉唐陆上丝路干道与驿站分布，含今地对照。' },
    { id: 'M-003', code: 'M-003', title: '唐三彩复原照', type: '照片', summary: '馆藏三彩俑高清复原照一组，共 18 张。' },
    { id: 'M-004', code: 'M-004', title: '明代航海图卷', type: '图卷', summary: '仿《郑和航海图》形制的航路长卷数字副本。' },
    { id: 'M-005', code: 'M-005', title: '民俗年画集', type: '图册', summary: '杨柳青、桃花坞年画代表作品汇编。' },
    { id: 'M-006', code: 'M-006', title: '石窟造像拓片', type: '拓片', summary: '北方三处主要石窟的造像题记拓片合集。' },
    { id: 'M-007', code: 'M-007', title: '近代工业手稿', type: '手稿', summary: '清末民初机器局技术人员的勘测与设计手稿。' },
    { id: 'M-008', code: 'M-008', title: '清代宫廷服饰纹样', type: '纹样', summary: '朝服、吉服上的织绣纹样分类整理稿。' },
  ];

  // 分区 → 该分区当前在展的材料 id（一张材料可出现在多个分区）
  const memberships = {
    'z-prelude': ['M-001', 'M-003', 'M-004', 'M-005', 'M-006', 'M-008'],
    'z-main': ['M-001', 'M-002', 'M-003', 'M-004', 'M-006', 'M-007', 'M-008'],
    'z-temp': ['M-001', 'M-002', 'M-003', 'M-005', 'M-006', 'M-007'],
  };

  // 审核记录按 `${zoneId}__${materialId}` 存放，分区之间互不影响
  const records = {
    // —— 序厅 ——
    'z-prelude__M-001': { status: 'approved', annotation: '展品说明牌与图册年代标注一致，序厅侧通过。', updatedAt: '2026-11-20T09:12:00.000Z' },
    'z-prelude__M-003': { status: 'pending', annotation: '复原照色温待与实物比对。', updatedAt: '2026-11-21T03:40:00.000Z' },
    'z-prelude__M-004': { status: 'needs_changes', annotation: '长卷分段说明缺两处航路注记，需补。', updatedAt: '2026-11-22T08:05:00.000Z' },
    'z-prelude__M-005': { status: 'unreviewed', annotation: '', updatedAt: '2026-11-18T02:00:00.000Z' },
    'z-prelude__M-006': { status: 'pending', annotation: '', updatedAt: '2026-11-23T01:30:00.000Z' },
    'z-prelude__M-008': { status: 'rejected', annotation: '纹样授权链条不完整，暂不进序厅。', updatedAt: '2026-11-19T07:50:00.000Z' },

    // —— 主展区 ——（M-001 在序厅已通过，这里仍是待审核：共享材料单边通过的样例）
    'z-main__M-001': { status: 'pending', annotation: '主展区说明文字尚未终稿，待复核。', updatedAt: '2026-11-24T06:15:00.000Z' },
    'z-main__M-002': { status: 'unreviewed', annotation: '', updatedAt: '2026-11-18T02:00:00.000Z' },
    'z-main__M-003': { status: 'approved', annotation: '主展区灯光下色彩还原达标。', updatedAt: '2026-11-22T10:20:00.000Z' },
    'z-main__M-004': { status: 'pending', annotation: '与海外馆藏同名图卷的差异页需附说明。', updatedAt: '2026-11-25T02:10:00.000Z' },
    'z-main__M-006': { status: 'needs_changes', annotation: '拓片编号与展签编号对不上。', updatedAt: '2026-11-23T09:00:00.000Z' },
    'z-main__M-007': { status: 'unreviewed', annotation: '', updatedAt: '2026-11-18T02:00:00.000Z' },
    'z-main__M-008': { status: 'pending', annotation: '', updatedAt: '2026-11-26T01:00:00.000Z' },

    // —— 临展区 ——
    'z-temp__M-001': { status: 'unreviewed', annotation: '', updatedAt: '2026-11-18T02:00:00.000Z' },
    'z-temp__M-002': { status: 'pending', annotation: '临展动线图上路线标注需要简化。', updatedAt: '2026-11-24T08:30:00.000Z' },
    'z-temp__M-003': { status: 'unreviewed', annotation: '', updatedAt: '2026-11-18T02:00:00.000Z' },
    'z-temp__M-005': { status: 'pending', annotation: '年画民俗释义请策展人补一段导语。', updatedAt: '2026-11-25T07:45:00.000Z' },
    'z-temp__M-006': { status: 'approved', annotation: '拓片在临展主题下叙事完整，通过。', updatedAt: '2026-11-21T11:00:00.000Z' },
    'z-temp__M-007': { status: 'needs_changes', annotation: '手稿释读文字错两处，退回修改。', updatedAt: '2026-11-26T03:20:00.000Z' },
  };

  function defaultPanes() {
    return [
      { zoneId: 'z-prelude', filter: { status: 'all', q: '' }, selectedMaterialId: 'M-001', locked: false, lockedMaterialId: null, scrollTop: 0, checked: [] },
      { zoneId: 'z-main', filter: { status: 'all', q: '' }, selectedMaterialId: 'M-001', locked: false, lockedMaterialId: null, scrollTop: 0, checked: [] },
    ];
  }

  return { zones, materials, memberships, records, defaultPanes };
});
