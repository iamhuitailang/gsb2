import type { Piece, Scene, Keyframe, InterpMode } from './types';
import { humanShape, rectShape, treeShape } from './shapes';

const D = 300;

function kf(beat: number, x: number, y: number, z: number, shapeScale = 1): Keyframe {
  return { beat, x, y, z, shapeScale };
}

function piece(
  id: string,
  name: string,
  shape: Piece['shape'],
  color: string,
  keyframes: Keyframe[],
  interp: InterpMode = 'linear',
): Piece {
  return { id, name, shape, color, hidden: false, keyframes, interp };
}

/**
 * 小样 1：正好重合。
 * A 在 z=150（k=2），B 在 z=225（k=4/3）。
 * B 的片形放大 1.5 倍后，1.5×4/3 = 2，与 A 的幕上投影完全重合，
 * 用来核对点查覆盖栈与「单独隐藏一个」的行为。
 */
export function exactOverlapScene(): Scene {
  return {
    totalBeats: 4,
    light: { x: 0, y: 0, z: 0 },
    screen: { distance: D, width: 420, height: 320 },
    pieces: [
      piece('p1', '前片·甲（矩形）', rectShape(60, 110), '#e07a5f', [
        kf(0, 0, 0, 150),
        kf(4, 0, 0, 150),
      ]),
      piece('p2', '后片·乙（放大1.5倍）', rectShape(60, 110), '#3d5a80', [
        kf(0, 0, 0, 225, 1.5),
        kf(4, 0, 0, 225, 1.5),
      ]),
    ],
  };
}

/**
 * 小样 2：只遮半身。
 * 两个相同人形深度不同（幕上宽度 120 与 ~78），横向错开后投影重叠约半个身位，
 * 前片只盖住后片半边。
 */
export function halfCoverScene(): Scene {
  return {
    totalBeats: 4,
    light: { x: 0, y: 0, z: 0 },
    screen: { distance: D, width: 420, height: 320 },
    pieces: [
      piece('p1', '前人·甲（人形）', humanShape(), '#e07a5f', [
        kf(0, -5, 0, 150),
        kf(4, -5, 0, 150),
      ]),
      piece('p2', '后人·乙（人形）', humanShape(), '#3d5a80', [
        kf(0, 28, 0, 230),
        kf(4, 28, 0, 230),
      ]),
    ],
  };
}

/**
 * 小样 3：进出场彩排。
 * 拍 0 两人在幕内左右两侧，随后分别从布帘两头走出（幕外），
 * 再从另一头走回，拍 3–5 在幕中与树景片重叠，可对调前后位置查遮挡。
 */
export function stageScene(): Scene {
  return {
    totalBeats: 8,
    light: { x: 0, y: 0, z: 0 },
    screen: { distance: D, width: 420, height: 320 },
    pieces: [
      piece('p1', '甲（左进右出）', humanShape(), '#e07a5f', [
        kf(0, -120, 0, 170),
        kf(1.5, -360, 0, 170),
        kf(3, -25, 0, 170),
        kf(5, 25, 0, 170),
        kf(8, 360, 0, 170),
      ]),
      piece('p2', '乙（右进左出）', humanShape(), '#3d5a80', [
        kf(0, 120, 0, 210),
        kf(1.5, 360, 0, 210),
        kf(3, 25, 0, 210),
        kf(5, -25, 0, 210),
        kf(8, -360, 0, 210),
      ]),
      piece('p3', '树景片', treeShape(), '#588157', [
        kf(0, 150, -10, 260),
        kf(8, 150, -10, 260),
      ]),
    ],
  };
}

/** 阶跃（保持到下一拍）演示：甲在拍 0/2/4 跳位，段内位置保持不动。 */
export function stepDemoScene(): Scene {
  const base = stageScene();
  base.pieces[0].interp = 'step';
  base.pieces[0].keyframes = [
    kf(0, -200, 0, 170),
    kf(2, -70, 0, 170),
    kf(4, 120, 0, 170),
    kf(8, 120, 0, 170),
  ];
  return base;
}

export const PRESETS: Array<{ key: string; label: string; build: () => Scene }> = [
  { key: 'exact', label: '小样① 正好重合', build: exactOverlapScene },
  { key: 'half', label: '小样② 只遮半身', build: halfCoverScene },
  { key: 'stage', label: '小样③ 进出场彩排', build: stageScene },
  { key: 'step', label: '阶跃演示（保持到下一拍）', build: stepDemoScene },
];
