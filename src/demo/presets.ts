// 虚拟演示预设。所有数字均为账面演示数据，不对应真实材料参数。

import type { ClampDef, SegmentDef, ThermalEvent } from './types.js';

export interface Preset {
  id: string;
  name: string;
  description: string;
  segments: SegmentDef[];
  events: ThermalEvent[];
  clamps: ClampDef[];
}

/** 预设 1：验收小样 —— 原长 10 的两段，一段伸到 12、一段缩到 9，固定中点总长 21 */
export const presetSample: Preset = {
  id: 'sample',
  name: '验收小样：两段·中点固定',
  description: '原长各 10 的 A、B 两段；A 伸至 12（+20%），B 缩至 9（−10%）。夹住中点 u=10 后总长 21。',
  segments: [
    { id: 'A', label: '批次 A', length: 10, alpha: 12e-6, colorSlot: 1 },
    { id: 'B', label: '批次 B', length: 10, alpha: 18e-6, colorSlot: 2 },
  ],
  events: [
    {
      id: 'e1',
      label: 'E1 批次 A 升温 +100°C（+20%）',
      enabled: true,
      range: [0, 10],
      kind: 'strain',
      strain: 0.2,
      deltaT: 100,
    },
    {
      id: 'e2',
      label: 'E2 批次 B 降温 −50°C（−10%）',
      enabled: true,
      range: [10, 20],
      kind: 'strain',
      strain: -0.1,
      deltaT: -50,
    },
  ],
  clamps: [
    { id: 'c1', label: '夹点 1（中点）', enabled: true, u: 10 },
    { id: 'c2', label: '夹点 2（u=15）', enabled: false, u: 15 },
  ],
};

/** 预设 2：不同批次拼接、事件只覆盖部分段、交叠区按顺序依次变化 */
export const presetSplice: Preset = {
  id: 'splice',
  name: '拼接·部分覆盖·交叠顺序',
  description:
    '三段不同批次；E1、E2 各覆盖半段并在 u=10 附近交叠，E3 为绝对伸缩量按当时长度摊派。拖动事件顺序或撤回 E2，再抓快照比较。',
  segments: [
    { id: 'A', label: '批次 A', length: 8, alpha: 11e-6, colorSlot: 1 },
    { id: 'B', label: '批次 B', length: 8, alpha: 16e-6, colorSlot: 2 },
    { id: 'C', label: '批次 C', length: 6, alpha: 9e-6, colorSlot: 3 },
  ],
  events: [
    {
      id: 'e1',
      label: 'E1 覆盖 u=4…12（+15%）',
      enabled: true,
      range: [4, 12],
      kind: 'strain',
      strain: 0.15,
      deltaT: 80,
    },
    {
      id: 'e2',
      label: 'E2 覆盖 u=8…16（+10%）',
      enabled: true,
      range: [8, 16],
      kind: 'strain',
      strain: 0.1,
      deltaT: 45,
    },
    {
      id: 'e3',
      label: 'E3 绝对 +1.5，覆盖 u=6…14（按当时长度摊派）',
      enabled: true,
      range: [6, 14],
      kind: 'absolute',
      delta: 1.5,
      deltaT: 20,
    },
    {
      id: 'e4',
      label: 'E4 仅覆盖 B 段尾部 u=13…16（−8%）',
      enabled: false,
      range: [13, 16],
      kind: 'strain',
      strain: -0.08,
      deltaT: -30,
    },
  ],
  clamps: [
    { id: 'c1', label: '夹点 1（拼接点 u=8）', enabled: true, u: 8 },
    { id: 'c2', label: '夹点 2（u=16）', enabled: false, u: 16 },
  ],
};

/** 预设 3：两处都夹住，中间要求长度超过夹点间距，留出冲突带并给明细 */
export const presetConflict: Preset = {
  id: 'conflict',
  name: '双夹点：长度要求冲突',
  description:
    '两夹点钉在 u=8 与 u=16，间距固定为 8；中间各截受热后要求的实际长度超过 8，放不下的部分以红色冲突带留出，下方列出逐截明细。',
  segments: [
    { id: 'A', label: '批次 A', length: 8, alpha: 11e-6, colorSlot: 1 },
    { id: 'B', label: '批次 B', length: 8, alpha: 16e-6, colorSlot: 2 },
    { id: 'C', label: '批次 C', length: 6, alpha: 9e-6, colorSlot: 3 },
  ],
  events: [
    {
      id: 'e1',
      label: 'E1 覆盖 u=4…12（+15%）',
      enabled: true,
      range: [4, 12],
      kind: 'strain',
      strain: 0.15,
      deltaT: 80,
    },
    {
      id: 'e2',
      label: 'E2 覆盖 u=8…16（+10%）',
      enabled: true,
      range: [8, 16],
      kind: 'strain',
      strain: 0.1,
      deltaT: 45,
    },
  ],
  clamps: [
    { id: 'c1', label: '夹点 1（u=8）', enabled: true, u: 8 },
    { id: 'c2', label: '夹点 2（u=16）', enabled: true, u: 16 },
  ],
};

export const presets: Preset[] = [presetSample, presetSplice, presetConflict];
