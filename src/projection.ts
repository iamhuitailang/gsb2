import type { Frame, FramePiece, Keyframe, Piece, SampledPiece, Scene, Vec2, Vec3 } from './types';
import { clipPolygonToRect, polygonBounds, polygonArea } from './geometry';

/** 关键帧采样：等速线性插值；step 模式保持到下一拍。顺播与跳查走同一函数。 */
export function samplePiece(piece: Piece, time: number): SampledPiece {
  const kf = piece.keyframes;
  if (time <= kf[0].beat) return toSampled(kf[0]);
  const last = kf[kf.length - 1];
  if (time >= last.beat) return toSampled(last);

  for (let i = 0; i < kf.length - 1; i++) {
    const a = kf[i];
    const b = kf[i + 1];
    if (time >= a.beat && time < b.beat) {
      if (piece.interp === 'step') return toSampled(a);
      const t = (time - a.beat) / (b.beat - a.beat);
      return {
        id: piece.id,
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        z: lerp(a.z, b.z, t),
        shapeScale: lerp(a.shapeScale, b.shapeScale, t),
      };
    }
  }
  return toSampled(last);
}

function toSampled(k: Keyframe): SampledPiece {
  return { id: '', x: k.x, y: k.y, z: k.z, shapeScale: k.shapeScale };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * 中心投影：光源 L、片上点 P、幕面 z=D 三点共线。
 *   k = (D − Lz) / (pz − Lz)
 *   幕上 = L_uv + (P_xy − L_xy)·k
 * 片越靠近光源，k 越大、像越大；pz = D 时 k = 1，等大。
 */
export function projectPoint(p: Vec3, light: Vec3, screenDistance: number): Vec2 {
  const k = (screenDistance - light.z) / (p.z - light.z);
  return {
    x: light.x + (p.x - light.x) * k,
    y: light.y + (p.y - light.y) * k,
  };
}

/** 由采样站位算出整张幕上成像帧（无 DOM 依赖，测试与导出共用）。 */
export function buildFrame(scene: Scene, time: number): Frame {
  const { light, screen } = scene;
  const rect = {
    minX: -screen.width / 2,
    maxX: screen.width / 2,
    minY: -screen.height / 2,
    maxY: screen.height / 2,
  };

  const pieces: FramePiece[] = scene.pieces.map((piece) => {
    const s = samplePiece(piece, time);
    const scale = (screen.distance - light.z) / (s.z - light.z);
    const local = piece.shape.map((v) => ({ x: v.x * s.shapeScale, y: v.y * s.shapeScale }));
    const projected = local.map((v) =>
      projectPoint({ x: s.x + v.x, y: s.y + v.y, z: s.z }, light, screen.distance),
    );
    const bounds = polygonBounds(projected);
    const clipped = clipPolygonToRect(projected, rect);
    const outsidePoints = projected.filter(
      (p) => p.x < rect.minX || p.x > rect.maxX || p.y < rect.minY || p.y > rect.maxY,
    );
    const offScreen =
      outsidePoints.length > 0 ||
      polygonArea(clipped) < polygonArea(projected) - 1e-6;
    return {
      ...s,
      id: piece.id,
      name: piece.name,
      color: piece.color,
      hidden: piece.hidden,
      scale,
      projected,
      clipped,
      offScreen,
      outsidePoints,
      bounds,
    };
  });

  return { time, light, screen, pieces };
}

/** 覆盖顺序：z 小的更靠近光源、挡在前面。返回从前往后的 id 顺序。 */
export function paintOrder(frame: Frame): FramePiece[] {
  return [...frame.pieces]
    .filter((p) => !p.hidden)
    .sort((a, b) => a.z - b.z);
}
