import type { Frame, OverlapPair, StackEntry } from './types';
import { convexIntersectionArea, pointInPolygon } from './geometry';
import { paintOrder } from './projection';

/**
 * 幕上像素点查：列出命中该点的所有形，从前（靠近光源）到后。
 * 用未裁切的投影多边形判断，所以被前片压住的部分不会凭空消失——
 * 每个命中的形都在栈里，隐藏的形也照常列出并标注。
 */
export function stackAt(frame: Frame, u: number, v: number): StackEntry[] {
  const p = { x: u, y: v };
  const hits = frame.pieces.filter((fp) => pointInPolygon(p, fp.projected));
  return hits
    .sort((a, b) => a.z - b.z)
    .map((fp) => ({
      pieceId: fp.id,
      name: fp.name,
      color: fp.color,
      z: fp.z,
      scale: fp.scale,
      hidden: fp.hidden,
    }));
}

/** 互相遮挡报告：每对有幕上相交面积的形，标出谁在前、盖住后片多少面积。 */
export function overlapReport(frame: Frame): OverlapPair[] {
  const visible = paintOrder(frame);
  const report: OverlapPair[] = [];
  for (let i = 0; i < visible.length; i++) {
    for (let j = 0; j < visible.length; j++) {
      if (i === j) continue;
      const front = visible[i];
      const back = visible[j];
      if (front.z >= back.z) continue;
      const area = convexIntersectionArea(front.clipped, back.clipped);
      if (area > 1e-6) {
        report.push({
          frontId: front.id,
          backId: back.id,
          frontName: front.name,
          backName: back.name,
          coveredArea: area,
        });
      }
    }
  }
  return report.sort((a, b) => b.coveredArea - a.coveredArea);
}

/** 跨出幕布边缘的形。 */
export function offScreenPieces(frame: Frame) {
  return frame.pieces.filter((p) => p.offScreen && !p.hidden);
}
