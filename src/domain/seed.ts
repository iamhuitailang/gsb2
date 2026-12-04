import type { Palette } from './types';

/**
 * 两只调色盘模拟课堂上"交换色砖"的两边。
 *
 * 设计要点（对应需求 5 的预置情形）：
 * - 调色盘甲里 A1「朱红」与 A4「大红」三通道色值完全相同，是两种可互换颜料；
 *   A4 库存只有 1 份，于是"纯红"目标存在颜色完全一样、但 A4 多取即缺料的等价配方。
 * - 两只盘都放了白色目标，而所有颜料都是高饱和色，小容差下没有任何配方可达 —— 无解目标。
 * - 两盘各有一个可配成的暖橙目标，可放进对照面板做数值对照。
 */
export const PALETTE_A: Palette = {
  id: 'A',
  title: '调色盘甲',
  pigments: [
    {
      id: 'A1',
      name: '朱红',
      color: { r: 220, g: 40, b: 40 },
      maxDose: 3,
      stock: 3,
      locked: false,
      fixedDose: null,
    },
    {
      id: 'A2',
      name: '翠青',
      color: { r: 40, g: 180, b: 90 },
      maxDose: 3,
      stock: 3,
      locked: false,
      fixedDose: null,
    },
    {
      id: 'A3',
      name: '钴蓝',
      color: { r: 50, g: 80, b: 220 },
      maxDose: 3,
      stock: 3,
      locked: false,
      fixedDose: null,
    },
    {
      // 与 A1 同色的第二种颜料，库存刻意压低，制造"颜色一样但缺料"的等价配方
      id: 'A4',
      name: '大红（同色异料）',
      color: { r: 220, g: 40, b: 40 },
      maxDose: 3,
      stock: 1,
      locked: false,
      fixedDose: null,
    },
  ],
  targets: [
    { id: 'A-T1', name: '暖橙（红蓝之间）', color: { r: 130, g: 110, b: 65 } },
    { id: 'A-T2', name: '纯红（含同色异料）', color: { r: 220, g: 40, b: 40 } },
    { id: 'A-T3', name: '亮白（预期无解）', color: { r: 245, g: 245, b: 245 } },
    { id: 'A-T4', name: '蓝绿之间', color: { r: 45, g: 130, b: 155 } },
  ],
};

export const PALETTE_B: Palette = {
  id: 'B',
  title: '调色盘乙',
  pigments: [
    {
      id: 'B1',
      name: '朱红',
      color: { r: 220, g: 40, b: 40 },
      maxDose: 3,
      stock: 2,
      locked: false,
      fixedDose: null,
    },
    {
      // 与甲盘的翠青略有色差，交换后配比看似接近、实际通道差不同
      id: 'B2',
      name: '翠绿',
      color: { r: 60, g: 200, b: 100 },
      maxDose: 3,
      stock: 3,
      locked: false,
      fixedDose: null,
    },
    {
      id: 'B3',
      name: '湖蓝',
      color: { r: 70, g: 120, b: 230 },
      maxDose: 3,
      stock: 3,
      locked: false,
      fixedDose: null,
    },
  ],
  targets: [
    { id: 'B-T1', name: '暖橙（交换后）', color: { r: 140, g: 120, b: 70 } },
    { id: 'B-T2', name: '纯红', color: { r: 220, g: 40, b: 40 } },
    { id: 'B-T3', name: '亮白（预期无解）', color: { r: 245, g: 245, b: 245 } },
    { id: 'B-T4', name: '蓝绿之间', color: { r: 65, g: 160, b: 165 } },
  ],
};
