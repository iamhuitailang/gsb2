import { describe, expect, it } from 'vitest';
import { facingRotation, localEdge, localToWorld, rotCW, solvePoseB, worldEdge } from '../src/domain/geometry';
import type { Pose } from '../src/domain/types';

// 向量可能带 -0，深比较前归一化
const nz = (v: { x: number; y: number }) => ({ x: Object.is(v.x, -0) ? 0 : v.x, y: Object.is(v.y, -0) ? 0 : v.y });

describe('rotCW 旋转（屏幕坐标 y 轴向下）', () => {
  it('顺时针 90°：东向量变南向量', () => {
    // 屏幕视觉顺时针：东 (1,0) → 南 (0,1)
    expect(rotCW({ x: 1, y: 0 }, 1)).toEqual({ x: 0, y: 1 });
    expect(rotCW({ x: 1, y: 0 }, 2)).toEqual({ x: -1, y: 0 });
    expect(rotCW({ x: 1, y: 0 }, 4)).toEqual({ x: 1, y: 0 });
  });
});

describe('localToWorld 坐标换算', () => {
  const pose0: Pose = { originX: 10, originY: 20, rotation: 0 };
  it('不旋转时局部点直接平移', () => {
    expect(localToWorld({ x: 3, y: 2 }, 8, 4, pose0)).toEqual({ x: 13, y: 22 });
  });
  it('旋转 90° 后包围盒左上角落在 origin，四个角点随旋转移动', () => {
    const pose1: Pose = { originX: 10, originY: 20, rotation: 1 };
    // 屏幕视觉顺时针 90°：R(x,y)=(-y,x)；旋转后 x∈[-h=-4,0]、y∈[0,w=8]，bboxMin=(-4,0)
    // 原西北角 (0,0) → (0,0)，加 min (4,0) → (14,20)，新包围盒右上角
    expect(localToWorld({ x: 0, y: 0 }, 8, 4, pose1)).toEqual({ x: 14, y: 20 });
    // 原东北角 (8,0) → (0,8) → (14,28)，新包围盒右下角
    expect(localToWorld({ x: 8, y: 0 }, 8, 4, pose1)).toEqual({ x: 14, y: 28 });
    // 原西南角 (0,4) → (-4,0) → (10,20)，新包围盒左上角
    expect(localToWorld({ x: 0, y: 4 }, 8, 4, pose1)).toEqual({ x: 10, y: 20 });
    // 原东南角 (8,4) → (-4,8) → (10,28)，新包围盒左下角
    expect(localToWorld({ x: 8, y: 4 }, 8, 4, pose1)).toEqual({ x: 10, y: 28 });
  });
});

describe('facingRotation 边正对', () => {
  it('E 对 W：A 不转时 B 也不转即面对面、边头反向', () => {
    const r = facingRotation('E', 'W', 8, 4, 3, 3, 0);
    const na = nz(rotCW(localEdge('E', 8, 4).normal, 0));
    const nb = nz(rotCW(localEdge('W', 3, 3).normal, r));
    const ta = nz(rotCW(localEdge('E', 8, 4).tangent, 0));
    const tb = nz(rotCW(localEdge('W', 3, 3).tangent, r));
    expect(nb).toEqual(nz({ x: -na.x, y: -na.y }));
    expect(tb).toEqual(nz({ x: -ta.x, y: -ta.y }));
  });

  it('S 对 N：A 不转时 B 旋转 0 次即贴合', () => {
    const r = facingRotation('S', 'N', 3, 3, 8, 2, 0);
    expect(r).toBe(0);
  });

  it('A 旋转后仍能求出唯一的 B 旋转', () => {
    const r = facingRotation('E', 'W', 8, 4, 3, 3, 2);
    expect(r).toBe(2);
  });
});

describe('solvePoseB 贴合摆位', () => {
  it('E-W 贴合 offset=4：B 边头落在 A 边头沿切向 4 格处', () => {
    const poseA: Pose = { originX: 4, originY: 10, rotation: 0 };
    const poseB = solvePoseB(poseA, 8, 4, 'E', 3, 3, 'W', 0, 4);
    const ea = worldEdge('E', 8, 4, poseA, 4);
    const eb = worldEdge('W', 3, 3, poseB, 3);
    expect(nz(eb.head)).toEqual(nz({ x: ea.head.x + ea.tangent.x * 4, y: ea.head.y + ea.tangent.y * 4 }));
    expect(nz(eb.normal)).toEqual(nz({ x: -ea.normal.x, y: -ea.normal.y }));
  });

  it('S-N 贴合 offset=0：B 边头正对 A 边头', () => {
    const poseA: Pose = { originX: 12, originY: 11, rotation: 0 };
    const poseB = solvePoseB(poseA, 3, 3, 'S', 8, 2, 'N', 0, 0);
    const ea = worldEdge('S', 3, 3, poseA, 3);
    const eb = worldEdge('N', 8, 2, poseB, 8);
    expect(nz(eb.head)).toEqual(ea.head);
    expect(nz(eb.normal)).toEqual(nz({ x: -ea.normal.x, y: -ea.normal.y }));
    expect(nz(eb.tangent)).toEqual(nz({ x: -ea.tangent.x, y: -ea.tangent.y }));
  });
});
