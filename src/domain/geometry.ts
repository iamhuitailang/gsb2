import type { Pose, SideId } from './types';

/** 屏幕坐标（y 向下）中的二维向量 */
export interface Vec2 {
  x: number;
  y: number;
}

/** 顺时针 90° 旋转 r 次（屏幕视觉上的顺时针；屏幕坐标 y 轴向下） */
export function rotCW(v: Vec2, r: number): Vec2 {
  const k = ((r % 4) + 4) % 4;
  let { x, y } = v;
  for (let i = 0; i < k; i++) {
    // 屏幕坐标下视觉顺时针：东(1,0) → 南(0,1)，南(0,1) → 西(-1,0)
    const nx = -y;
    const ny = x;
    x = nx;
    y = ny;
  }
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

interface LocalEdgeGeom {
  /** 边头（局部坐标） */
  head: Vec2;
  /** 从边头指向边尾的单位切向 */
  tangent: Vec2;
  /** 朝外的单位法向 */
  normal: Vec2;
}

/** 残片局部坐标系（原点在西北角，x 向东，y 向南）下四条边的几何描述 */
export function localEdge(side: SideId, width: number, height: number): LocalEdgeGeom {
  switch (side) {
    case 'N':
      return { head: { x: 0, y: 0 }, tangent: { x: 1, y: 0 }, normal: { x: 0, y: -1 } };
    case 'E':
      return { head: { x: width, y: 0 }, tangent: { x: 0, y: 1 }, normal: { x: 1, y: 0 } };
    case 'S':
      return { head: { x: width, y: height }, tangent: { x: -1, y: 0 }, normal: { x: 0, y: 1 } };
    case 'W':
      return { head: { x: 0, y: height }, tangent: { x: 0, y: -1 }, normal: { x: -1, y: 0 } };
  }
}

/** 旋转 r 次后，局部包围盒左上角相对于 R(原点) 的偏移（R(局部点) 可能为负坐标） */
function bboxMin(width: number, height: number, r: number): Vec2 {
  switch (((r % 4) + 4) % 4) {
    case 0:
      // R(x,y)=(x,y)，全非负
      return { x: 0, y: 0 };
    case 1:
      // R(x,y)=(-y,x)：x 范围 [-height, 0]，y 范围 [0, width]
      return { x: -height, y: 0 };
    case 2:
      // R(x,y)=(-x,-y)：x 范围 [-width, 0]，y 范围 [-height, 0]
      return { x: -width, y: -height };
    default:
      // r=3：R(x,y)=(y,-x)：x 范围 [0, height]，y 范围 [-width, 0]
      return { x: 0, y: -width };
  }
}

/** 旋转后的包围盒尺寸 */
export function rotatedSize(width: number, height: number, rotation: number): Vec2 {
  return rotation % 2 === 0 ? { x: width, y: height } : { x: height, y: width };
}

/** 局部点按摆位换算到方格纸世界坐标 */
export function localToWorld(p: Vec2, width: number, height: number, pose: Pose): Vec2 {
  const r = rotCW(p, pose.rotation);
  const m = bboxMin(width, height, pose.rotation);
  return { x: pose.originX + r.x - m.x, y: pose.originY + r.y - m.y };
}

export interface WorldEdge {
  head: Vec2;
  tangent: Vec2;
  normal: Vec2;
  length: number;
}

/** 某条边在世界方格纸上的几何 */
export function worldEdge(
  side: SideId,
  width: number,
  height: number,
  pose: Pose,
  length: number,
): WorldEdge {
  const local = localEdge(side, width, height);
  return {
    head: localToWorld(local.head, width, height, pose),
    tangent: rotCW(local.tangent, pose.rotation),
    normal: rotCW(local.normal, pose.rotation),
    length,
  };
}

function eqVec(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * 求让 B 的 sideB 正对 A 的 sideA（法向相反、边头反向）时，B 所需的顺时针旋转次数。
 * A 按自身摆位旋转；返回值是 B 相对于自身局部坐标的旋转次数。
 * 矩形四边方向各不相同，0..3 中恰有一个解。
 */
export function facingRotation(
  sideA: SideId,
  sideB: SideId,
  widthA: number,
  heightA: number,
  widthB: number,
  heightB: number,
  rotationA: number,
): number {
  const na = rotCW(localEdge(sideA, widthA, heightA).normal, rotationA);
  for (let r = 0; r < 4; r++) {
    const nb = rotCW(localEdge(sideB, widthB, heightB).normal, r);
    const tb = rotCW(localEdge(sideB, widthB, heightB).tangent, r);
    const ta = rotCW(localEdge(sideA, widthA, heightA).tangent, rotationA);
    if (eqVec(nb, { x: -na.x, y: -na.y }) && eqVec(tb, { x: -ta.x, y: -ta.y })) {
      return r;
    }
  }
  // 数学上不可能到达这里
  throw new Error(`边 ${sideA} 与 ${sideB} 无法相对`);
}

/**
 * 已知 A 的摆位与接缝参数，求 B 贴合后的摆位。
 * offset = A 边边头接缝坐标为 0 时，B 边边头所在的接缝坐标。
 */
export function solvePoseB(
  poseA: Pose,
  widthA: number,
  heightA: number,
  sideA: SideId,
  widthB: number,
  heightB: number,
  sideB: SideId,
  rotationBRelative: number,
  offset: number,
): Pose {
  const edgeA = worldEdge(sideA, widthA, heightA, poseA, 0);
  const rotationB = (poseA.rotation + rotationBRelative) % 4;
  const headBLocal = localEdge(sideB, widthB, heightB).head;
  const rotatedHead = rotCW(headBLocal, rotationB);
  const minB = bboxMin(widthB, heightB, rotationB);
  // B 边头世界位置 = A 边头 + A 切向 * offset
  const headBWorld = {
    x: edgeA.head.x + edgeA.tangent.x * offset,
    y: edgeA.head.y + edgeA.tangent.y * offset,
  };
  return {
    originX: headBWorld.x - rotatedHead.x + minB.x,
    originY: headBWorld.y - rotatedHead.y + minB.y,
    rotation: rotationB,
  };
}
