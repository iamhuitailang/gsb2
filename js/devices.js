/* 设备样例:每个样例自带一张示意图(SVG 形状)+ 带编号的点位 + 对应检查项。
   shapes 为静态背景元素,markers 为可点击编号,items 为检查项,三者用编号 id 对应。 */
(function (global) {
  'use strict';

  var OPTIONS = [
    { value: 'ok', label: '合格' },
    { value: 'ng', label: '不合格' },
    { value: 'pending', label: '待确认' }
  ];

  function r(attrs) { return { tag: 'rect', attrs: attrs }; }
  function c(attrs) { return { tag: 'circle', attrs: attrs }; }
  function l(attrs) { return { tag: 'line', attrs: attrs }; }
  function t(attrs, text) { return { tag: 'text', attrs: attrs, text: text }; }

  /* ---------------- 样例 A:装配工位 ---------------- */
  var deviceA = {
    id: 'assembly',
    name: '装配工位 A',
    viewBox: [0, 0, 900, 520],
    shapes: [
      r({ x: 0, y: 0, width: 900, height: 380, fill: '#eef2f7' }),
      r({ x: 0, y: 380, width: 900, height: 140, fill: '#e2e8f0' }),
      t({ x: 24, y: 34, 'font-size': 15, fill: '#7b8794' }, '装配工位 A · 布局示意图'),
      // 工作台
      r({ x: 90, y: 300, width: 720, height: 26, rx: 6, fill: '#b08968' }),
      r({ x: 120, y: 326, width: 18, height: 90, fill: '#8d6e52' }),
      r({ x: 762, y: 326, width: 18, height: 90, fill: '#8d6e52' }),
      // 挂板
      r({ x: 140, y: 120, width: 300, height: 150, rx: 8, fill: '#d6e0ec', stroke: '#a9b8c9', 'stroke-width': 2 }),
      t({ x: 158, y: 146, 'font-size': 13, fill: '#52606d' }, '工具挂板'),
      // 控制盒
      r({ x: 610, y: 160, width: 150, height: 120, rx: 8, fill: '#cbd5e1', stroke: '#94a3b8', 'stroke-width': 2 }),
      r({ x: 628, y: 176, width: 70, height: 40, rx: 4, fill: '#1e293b' }),
      t({ x: 640, y: 202, 'font-size': 12, fill: '#7dd3fc' }, 'PLC'),
      c({ cx: 724, cy: 200, r: 14, fill: '#fecaca', stroke: '#dc2626', 'stroke-width': 2 }),
      t({ x: 700, y: 240, 'font-size': 11, fill: '#52606d' }, '急停'),
      // 压力表
      c({ cx: 500, cy: 170, r: 30, fill: '#fff', stroke: '#64748b', 'stroke-width': 3 }),
      l({ x1: 500, y1: 170, x2: 516, y2: 156, stroke: '#334155', 'stroke-width': 3 }),
      l({ x1: 500, y1: 200, x2: 500, y2: 230, stroke: '#64748b', 'stroke-width': 4 }),
      // 照明灯
      l({ x1: 200, y1: 30, x2: 200, y2: 62, stroke: '#64748b', 'stroke-width': 3 }),
      r({ x: 168, y: 62, width: 64, height: 16, rx: 8, fill: '#fde68a', stroke: '#d97706', 'stroke-width': 2 }),
      // 台面上的物件:夹具 / 扳手 / 物料盒
      r({ x: 150, y: 268, width: 70, height: 32, rx: 4, fill: '#94a3b8' }),
      t({ x: 160, y: 260, 'font-size': 11, fill: '#52606d' }, '夹具'),
      l({ x1: 350, y1: 290, x2: 420, y2: 290, stroke: '#475569', 'stroke-width': 6, 'stroke-linecap': 'round' }),
      c({ cx: 428, cy: 290, r: 8, fill: '#475569' }),
      r({ x: 560, y: 258, width: 90, height: 42, rx: 4, fill: '#a7f3d0', stroke: '#16a34a', 'stroke-width': 2 }),
      t({ x: 575, y: 284, 'font-size': 12, fill: '#15803d' }, '物料盒'),
      // 工具箱 / 接地线
      r({ x: 210, y: 360, width: 90, height: 56, rx: 6, fill: '#f59e0b', stroke: '#b45309', 'stroke-width': 2 }),
      r({ x: 240, y: 352, width: 30, height: 12, rx: 3, fill: '#b45309' }),
      l({ x1: 760, y1: 326, x2: 760, y2: 430, stroke: '#16a34a', 'stroke-width': 3 }),
      l({ x1: 760, y1: 430, x2: 790, y2: 430, stroke: '#16a34a', 'stroke-width': 3 }),
      c({ cx: 794, cy: 430, r: 5, fill: '#16a34a' })
    ],
    markers: [
      { id: '1', x: 724, y: 200 }, // 急停
      { id: '2', x: 500, y: 170 }, // 压力表
      { id: '3', x: 255, y: 388 }, // 工具箱
      { id: '4', x: 185, y: 284 }, // 夹具
      { id: '5', x: 388, y: 290 }, // 扭矩扳手
      { id: '6', x: 605, y: 279 }, // 物料盒
      { id: '7', x: 778, y: 420 }, // 接地
      { id: '8', x: 200, y: 70 }   // 照明
    ],
    items: [
      { id: '1', name: '急停按钮功能' },
      { id: '2', name: '气源压力表读数' },
      { id: '3', name: '工具箱锁扣' },
      { id: '4', name: '工装夹具定位' },
      { id: '5', name: '扭矩扳手校准' },
      { id: '6', name: '物料盒标识' },
      { id: '7', name: '设备接地' },
      { id: '8', name: '工作照明' }
    ]
  };

  /* ---------------- 样例 B:检测工位 ---------------- */
  var deviceB = {
    id: 'inspection',
    name: '检测工位 B',
    viewBox: [0, 0, 900, 520],
    shapes: [
      r({ x: 0, y: 0, width: 900, height: 380, fill: '#f0f4f8' }),
      r({ x: 0, y: 380, width: 900, height: 140, fill: '#dde5ee' }),
      t({ x: 24, y: 34, 'font-size': 15, fill: '#7b8794' }, '检测工位 B · 布局示意图'),
      // 通风口
      r({ x: 380, y: 40, width: 160, height: 30, rx: 6, fill: '#cbd5e1', stroke: '#94a3b8', 'stroke-width': 2 }),
      l({ x1: 400, y1: 55, x2: 520, y2: 55, stroke: '#94a3b8', 'stroke-width': 2 }),
      l({ x1: 400, y1: 63, x2: 520, y2: 63, stroke: '#94a3b8', 'stroke-width': 2 }),
      // 灭火器
      r({ x: 48, y: 150, width: 34, height: 90, rx: 10, fill: '#ef4444', stroke: '#b91c1c', 'stroke-width': 2 }),
      r({ x: 56, y: 138, width: 18, height: 16, rx: 3, fill: '#7f1d1d' }),
      t({ x: 36, y: 268, 'font-size': 12, fill: '#b91c1c' }, '灭火器'),
      // 工控机桌
      r({ x: 120, y: 260, width: 240, height: 20, rx: 4, fill: '#64748b' }),
      r({ x: 140, y: 280, width: 14, height: 100, fill: '#475569' }),
      r({ x: 326, y: 280, width: 14, height: 100, fill: '#475569' }),
      r({ x: 160, y: 160, width: 130, height: 86, rx: 6, fill: '#1e293b' }),
      r({ x: 170, y: 170, width: 110, height: 66, rx: 3, fill: '#0ea5e9' }),
      t({ x: 185, y: 208, 'font-size': 13, fill: '#e0f2fe' }, '测试系统'),
      // 扫码枪
      l({ x1: 330, y1: 250, x2: 360, y2: 218, stroke: '#334155', 'stroke-width': 8, 'stroke-linecap': 'round' }),
      c({ cx: 364, cy: 212, r: 9, fill: '#334155' }),
      // 测试治具
      r({ x: 480, y: 250, width: 120, height: 50, rx: 8, fill: '#c4b5fd', stroke: '#7c3aed', 'stroke-width': 2 }),
      t({ x: 505, y: 280, 'font-size': 13, fill: '#5b21b6' }, '测试治具'),
      // 安全光栅(成对立柱)
      r({ x: 668, y: 150, width: 12, height: 180, rx: 4, fill: '#fca5a5', stroke: '#dc2626', 'stroke-width': 2 }),
      r({ x: 740, y: 150, width: 12, height: 180, rx: 4, fill: '#fca5a5', stroke: '#dc2626', 'stroke-width': 2 }),
      l({ x1: 680, y1: 175, x2: 740, y2: 175, stroke: '#f87171', 'stroke-width': 1.5, 'stroke-dasharray': '5 5' }),
      l({ x1: 680, y1: 225, x2: 740, y2: 225, stroke: '#f87171', 'stroke-width': 1.5, 'stroke-dasharray': '5 5' }),
      l({ x1: 680, y1: 275, x2: 740, y2: 275, stroke: '#f87171', 'stroke-width': 1.5, 'stroke-dasharray': '5 5' }),
      // 温控箱
      r({ x: 780, y: 110, width: 90, height: 110, rx: 8, fill: '#fde68a', stroke: '#b45309', 'stroke-width': 2 }),
      r({ x: 794, y: 126, width: 62, height: 26, rx: 3, fill: '#fff7ed' }),
      t({ x: 806, y: 145, 'font-size': 13, fill: '#b45309' }, '25.0℃'),
      // 防静电手环工位
      c({ cx: 120, cy: 430, r: 16, fill: 'none', stroke: '#0891b2', 'stroke-width': 3 }),
      l({ x1: 136, y1: 430, x2: 200, y2: 430, stroke: '#0891b2', 'stroke-width': 3, 'stroke-dasharray': '6 4' })
    ],
    markers: [
      { id: '1', x: 225, y: 203 }, // 工控机
      { id: '2', x: 364, y: 212 }, // 扫码枪
      { id: '3', x: 540, y: 275 }, // 治具
      { id: '4', x: 710, y: 240 }, // 安全光栅
      { id: '5', x: 825, y: 139 }, // 温控箱
      { id: '6', x: 120, y: 430 }, // 防静电
      { id: '7', x: 65, y: 195 },  // 灭火器
      { id: '8', x: 460, y: 55 }   // 通风口
    ],
    items: [
      { id: '1', name: '工控机系统状态' },
      { id: '2', name: '扫码枪识别' },
      { id: '3', name: '测试治具导通' },
      { id: '4', name: '安全光栅响应' },
      { id: '5', name: '温控箱设定' },
      { id: '6', name: '防静电手环' },
      { id: '7', name: '灭火器压力' },
      { id: '8', name: '通风口清洁' }
    ]
  };

  global.DEVICES = [deviceA, deviceB];
  global.OPTIONS = OPTIONS;
})(window);
