/**
 * 内置数据：一台纸偶（6 挂点 / 6 杆位 / 1 转向环）+ 对照样例。
 * 所有坐标均为后台视角（x 向右 = 提线人左手方向），前台一律镜像生成，不另存坐标。
 */
import type { BoardData } from './types.js';

export const PUPPET_DATA: BoardData = {
  puppetName: '内置纸偶「小台柱」',
  attachments: [
    { id: 'a-head', label: '头顶', part: 'head', audienceSide: 'center', x: 0, y: 0 },
    { id: 'a-hand-l', label: '左手', part: 'arm', audienceSide: 'left', x: -55, y: 20 },
    { id: 'a-hand-r', label: '右手', part: 'arm', audienceSide: 'right', x: 55, y: 20 },
    { id: 'a-back', label: '后背', part: 'body', audienceSide: 'center', x: 0, y: 45 },
    { id: 'a-knee-l', label: '左膝', part: 'leg', audienceSide: 'left', x: -30, y: 75 },
    { id: 'a-knee-r', label: '右膝', part: 'leg', audienceSide: 'right', x: 30, y: 75 },
  ],
  barSlots: [
    { id: 'slot-1', index: 0, x: -75, y: -60 },
    { id: 'slot-2', index: 1, x: -45, y: -60 },
    { id: 'slot-3', index: 2, x: -15, y: -60 },
    { id: 'slot-4', index: 3, x: 15, y: -60 },
    { id: 'slot-5', index: 4, x: 45, y: -60 },
    { id: 'slot-6', index: 5, x: 75, y: -60 },
  ],
  guideRings: [{ id: 'ring-1', x: 10, y: -15 }],
  strings: [
    { id: 'str-1', number: 1, fromSlotId: 'slot-1', toAttachmentId: 'a-knee-l', route: [], active: true },
    { id: 'str-2', number: 2, fromSlotId: 'slot-2', toAttachmentId: 'a-hand-l', route: [], active: true },
    // #3 绕过转向环 ring-1 再到右手：环两侧是同一根绳
    { id: 'str-3', number: 3, fromSlotId: 'slot-3', toAttachmentId: 'a-hand-r', route: [{ ringId: 'ring-1' }], active: true },
    { id: 'str-4', number: 4, fromSlotId: 'slot-4', toAttachmentId: 'a-head', route: [], active: true },
    { id: 'str-5', number: 5, fromSlotId: 'slot-5', toAttachmentId: 'a-back', route: [], active: true },
    { id: 'str-6', number: 6, fromSlotId: 'slot-6', toAttachmentId: 'a-knee-r', route: [], active: true },
  ],
  // 换线残影：#5 原接头顶，现改接后背；头顶处保留可读提示
  ghosts: [
    {
      id: 'ghost-1',
      stringId: 'str-5',
      stringNumber: 5,
      oldAttachmentId: 'a-head',
      newAttachmentId: 'a-back',
      note: '原 #5 接点：已由头顶改接后背，旧点留痕备查',
    },
  ],
  acts: [
    {
      id: 'act-bow',
      name: '鞠躬',
      description: '头顶与后背同时收短，上身前俯后回正',
      keyframes: [
        { t: 0, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
        { t: 2, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 70, 'str-5': 75, 'str-6': 90 } },
        { t: 4, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
      ],
    },
    {
      id: 'act-wave',
      name: '右手招',
      description: '#3 经转向环收短，右手抬起挥动；线号在两张图中一致',
      keyframes: [
        { t: 0, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
        { t: 1, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 65, 'str-4': 90, 'str-5': 88, 'str-6': 90 } },
        { t: 2, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
        { t: 3, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 65, 'str-4': 90, 'str-5': 88, 'str-6': 90 } },
        { t: 4, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
      ],
    },
    {
      id: 'act-step',
      name: '左步',
      description: '左膝、左手收短提线，左腿迈出',
      keyframes: [
        { t: 0, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
        { t: 1.5, lengths: { 'str-1': 72, 'str-2': 80, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
        { t: 3, lengths: { 'str-1': 90, 'str-2': 90, 'str-3': 90, 'str-4': 90, 'str-5': 90, 'str-6': 90 } },
      ],
    },
  ],
};

/** 对照样例：验证「后台从左数第二根 → 观众右侧」的镜像关系 */
export interface ReferenceRig {
  label: string;
  slots: { id: string; index: number; x: number; y: number }[];
  attachments: { id: string; label: string; audienceSide: 'left' | 'center' | 'right'; x: number; y: number }[];
  /** 杆位（index）-> 挂点 id */
  wiring: { slotIndex: number; attachmentId: string }[];
}

export const REFERENCE_SAMPLE: ReferenceRig = {
  label: '对照样例：后台左数第二根 → 观众右侧',
  slots: [
    { id: 'r-slot-1', index: 0, x: -40, y: -30 },
    { id: 'r-slot-2', index: 1, x: 0, y: -30 },
    { id: 'r-slot-3', index: 2, x: 40, y: -30 },
  ],
  attachments: [
    { id: 'r-a-l', label: '观众左手侧', audienceSide: 'left', x: -40, y: 35 },
    { id: 'r-a-c', label: '居中', audienceSide: 'center', x: 0, y: 35 },
    { id: 'r-a-r', label: '观众右手侧', audienceSide: 'right', x: 40, y: 35 },
  ],
  wiring: [
    { slotIndex: 0, attachmentId: 'r-a-l' },
    // 关键对照：左数第二根（index 1）接到观众右手侧挂点
    { slotIndex: 1, attachmentId: 'r-a-r' },
    { slotIndex: 2, attachmentId: 'r-a-c' },
  ],
};
