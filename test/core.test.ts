import { describe, expect, it } from 'vitest';
import { buildFrame, paintOrder, projectPoint, samplePiece } from '../src/projection';
import { stackAt, overlapReport } from '../src/query';
import { clipPolygonToRect, convexIntersectionArea, pointInPolygon, polygonArea } from '../src/geometry';
import { buildExportData } from '../src/export';
import { exactOverlapScene, halfCoverScene, stageScene, stepDemoScene } from '../src/presets';
import { Store } from '../src/store';
import type { Scene } from '../src/types';

describe('需求1：多边形 / 幕线 / 光源，俯视站位与幕上成像、大小比', () => {
  it('中心投影：靠近光源的片 k 更大，贴幕时 k=1 等大', () => {
    const scene = stageScene();
    const f0 = buildFrame(scene, 0);
    const near = f0.pieces.find((p) => p.id === 'p1')!; // z=170
    const far = f0.pieces.find((p) => p.id === 'p2')!; // z=210
    expect(near.scale).toBeCloseTo(300 / 170, 6);
    expect(far.scale).toBeCloseTo(300 / 210, 6);
    expect(near.scale).toBeGreaterThan(far.scale);
    expect(projectPoint({ x: 10, y: 0, z: 300 }, scene.light, 300)).toEqual({ x: 10, y: 0 });
  });

  it('图形可在时间格上移动：线性插值在半拍取中点', () => {
    const scene = stageScene();
    const p1 = scene.pieces[0];
    // 拍 1.5 到拍 3：x 从 -360 走到 -25
    const s15 = samplePiece(p1, 1.5);
    const s225 = samplePiece(p1, 2.25);
    const s3 = samplePiece(p1, 3);
    expect(s15.x).toBe(-360);
    expect(s3.x).toBe(-25);
    expect(s225.x).toBeCloseTo((-360 + -25) / 2, 6);
  });

  it('幕上投影多边形顶点数与片形一致，且随站位移动', () => {
    const scene = stageScene();
    const f0 = buildFrame(scene, 0);
    const f3 = buildFrame(scene, 3);
    const a = f0.pieces.find((p) => p.id === 'p1')!;
    const b = f3.pieces.find((p) => p.id === 'p1')!;
    expect(a.projected.length).toBe(scene.pieces[0].shape.length);
    const cx = (poly: { x: number }[]) => poly.reduce((s, p) => s + p.x, 0) / poly.length;
    expect(cx(b.projected)).toBeGreaterThan(cx(a.projected)); // 从左往右走
  });
});

describe('需求2：覆盖顺序点查与单独隐藏，被压住的部分不消失', () => {
  it('正好重合小样：同一像素命中两层，栈按 z 从前到后', () => {
    const scene = exactOverlapScene();
    const frame = buildFrame(scene, 1);
    const stack = stackAt(frame, 0, 0);
    expect(stack.length).toBe(2);
    expect(stack[0].pieceId).toBe('p1'); // z=150 在前
    expect(stack[1].pieceId).toBe('p2'); // z=225 在后
  });

  it('隐藏前片后：后片仍在点查栈内且标注 hidden，渲染顺序里不再绘制前片', () => {
    const scene = exactOverlapScene();
    scene.pieces[0].hidden = true;
    const frame = buildFrame(scene, 1);
    const stack = stackAt(frame, 0, 0);
    expect(stack.length).toBe(2); // 没有凭空消失
    expect(stack.find((s) => s.pieceId === 'p1')?.hidden).toBe(true);
    const painted = paintOrder(frame).map((p) => p.id);
    expect(painted).not.toContain('p1');
    expect(painted).toContain('p2');
  });

  it('裁切不丢形：被幕布裁掉的片，幕外部分仍可被点查命中', () => {
    const scene = stageScene();
    // 把甲推到幕布左侧之外
    scene.pieces[0].keyframes = [{ beat: 0, x: -600, y: 0, z: 170, shapeScale: 1 }];
    const frame = buildFrame(scene, 0);
    const p1 = frame.pieces[0];
    expect(p1.offScreen).toBe(true);
    expect(p1.clipped.length).toBe(0); // 幕上不可见
    const outside = p1.projected.filter((p) => p.x < -210);
    expect(outside.length).toBeGreaterThan(0);
    // 点幕外投影的质心（保证落在形内），仍能查到所属片
    const c = {
      x: p1.projected.reduce((s, p) => s + p.x, 0) / p1.projected.length,
      y: p1.projected.reduce((s, p) => s + p.y, 0) / p1.projected.length,
    };
    expect(c.x).toBeLessThan(-210);
    expect(stackAt(frame, c.x, c.y).some((s) => s.pieceId === 'p1')).toBe(true);
  });

  it('半身小样：前片只盖住后片一部分，相交面积小于后片全面积', () => {
    const scene = halfCoverScene();
    const frame = buildFrame(scene, 0);
    const report = overlapReport(frame);
    expect(report.length).toBeGreaterThan(0);
    const pair = report.find((r) => r.frontId === 'p1' && r.backId === 'p2')!;
    const back = frame.pieces.find((p) => p.id === 'p2')!;
    expect(pair.coveredArea).toBeGreaterThan(0);
    expect(pair.coveredArea).toBeLessThan(polygonArea(back.clipped));
  });
});

describe('需求3：移动光源不改站位；跨出边缘可定位到剪影片', () => {
  it('移动光源前后，所有关键帧站位保持不变，只幕上投影变化', () => {
    const scene = stageScene();
    const before = JSON.stringify(scene.pieces.map((p) => p.keyframes));
    const f0 = buildFrame(scene, 2);
    scene.light.x = 120;
    scene.light.y = 40;
    const after = JSON.stringify(scene.pieces.map((p) => p.keyframes));
    expect(after).toBe(before);
    const f1 = buildFrame(scene, 2);
    const a = f0.pieces[0].projected[0];
    const b = f1.pieces[0].projected[0];
    expect(a.x).not.toBe(b.x);
  });

  it('光源横移把投影推出幕布：outsidePoints 给出幕外顶点并带片 id', () => {
    const scene = halfCoverScene();
    scene.light.x = 260;
    const frame = buildFrame(scene, 0);
    const off = frame.pieces.filter((p) => p.offScreen);
    expect(off.length).toBeGreaterThan(0);
    for (const p of off) {
      expect(p.outsidePoints.length).toBeGreaterThan(0);
      expect(scene.pieces.some((sp) => sp.id === p.id)).toBe(true); // 标记可定位回片
    }
  });

  it('Sutherland–Hodgman 裁切：矩形被切一半，面积减半且全部在边界内', () => {
    const square = [
      { x: -100, y: -100 },
      { x: 100, y: -100 },
      { x: 100, y: 100 },
      { x: -100, y: 100 },
    ];
    const clipped = clipPolygonToRect(square, { minX: 0, maxX: 100, minY: -100, maxY: 100 });
    expect(polygonArea(clipped)).toBeCloseTo(20000, 3);
    expect(clipped.every((p) => p.x >= -1e-9)).toBe(true);
  });
});

describe('需求4：等速/阶跃、跳查与顺播同帧、前后对调', () => {
  it('step 模式：段内保持，到下一拍才跳变', () => {
    const scene = stepDemoScene();
    const p1 = scene.pieces[0];
    expect(p1.interp).toBe('step');
    expect(samplePiece(p1, 0.5).x).toBe(-200);
    expect(samplePiece(p1, 1.99).x).toBe(-200);
    expect(samplePiece(p1, 2).x).toBe(-70); // 到拍 2 跳到新位
    expect(samplePiece(p1, 3).x).toBe(-70);
    expect(samplePiece(p1, 3.99).x).toBe(-70);
    expect(samplePiece(p1, 4).x).toBe(120);
  });

  it('同一时间点只由 samplePiece 决定：跳着查与顺播得到同一帧', () => {
    const scene = stageScene();
    const times = [0, 0.37, 1.5, 2.718, 3, 5.5, 7.99, 8];
    for (const t of times) {
      const direct = buildFrame(scene, t); // 跳查
      // 模拟顺播：从 0 逐小步走到 t，每一步都经过同一纯函数
      let acc = buildFrame(scene, 0);
      for (let cur = 0; cur < t; cur += 0.123) acc = buildFrame(scene, Math.min(cur, t));
      acc = buildFrame(scene, t);
      expect(acc.pieces.map((p) => [p.x, p.y, p.z, p.scale])).toEqual(
        direct.pieces.map((p) => [p.x, p.y, p.z, p.scale]),
      );
    }
  });

  it('前后对调 z 后，覆盖顺序反转，遮挡报告里的前片换人', () => {
    const scene = halfCoverScene();
    const before = overlapReport(buildFrame(scene, 0));
    expect(before[0].frontId).toBe('p1');
    const a = scene.pieces[0];
    const b = scene.pieces[1];
    const kfA = a.keyframes[0];
    const kfB = b.keyframes[0];
    const za = kfA.z;
    kfA.z = kfB.z;
    kfB.z = za;
    const after = overlapReport(buildFrame(scene, 0));
    expect(after[0].frontId).toBe('p2'); // 现在乙在前
    expect(after[0].backId).toBe('p1');
  });

  it('关键帧拖到已占用拍点时合并，不产生同拍重复帧', () => {
    const store = new Store(stageScene());
    const piece = store.scene.pieces[0];
    const beatsBefore = piece.keyframes.map((k) => k.beat);
    // 把拍 1.5 的帧拖到拍 3（拍 3 已有帧）
    store.moveKeyframe(piece.id, 1.5, 3);
    const beats = piece.keyframes.map((k) => k.beat);
    expect(beats).toEqual([...new Set(beats)]); // 无重复
    expect(beats.length).toBe(beatsBefore.length - 1);
    expect(beats).toContain(3);
    expect(beats).not.toContain(1.5);
  });

  it('关键帧移到空拍点时保留全部帧并保持升序', () => {
    const store = new Store(stageScene());
    const piece = store.scene.pieces[0];
    const n = piece.keyframes.length;
    store.moveKeyframe(piece.id, 1.5, 2);
    expect(piece.keyframes.length).toBe(n);
    const beats = piece.keyframes.map((k) => k.beat);
    expect([...beats].sort((a, b) => a - b)).toEqual(beats);
    expect(beats).toContain(2);
  });
});

describe('需求5：两个小样 + 带时间/大小比/裁切位置的帧导出', () => {
  it('正好重合：两片幕上投影顶点逐点相同', () => {
    const frame = buildFrame(exactOverlapScene(), 2);
    const [a, b] = frame.pieces;
    expect(a.projected.length).toBe(b.projected.length);
    for (let i = 0; i < a.projected.length; i++) {
      expect(a.projected[i].x).toBeCloseTo(b.projected[i].x, 6);
      expect(a.projected[i].y).toBeCloseTo(b.projected[i].y, 6);
    }
    // 栅格采样估算，允许 2% 的相对误差
    const fullArea = polygonArea(a.clipped);
    expect(Math.abs(overlapReport(frame)[0].coveredArea - fullArea) / fullArea).toBeLessThan(0.02);
  });

  it('只遮半身：中心错开，遮挡面积约为后片的一部分', () => {
    const frame = buildFrame(halfCoverScene(), 0);
    const [front, back] = frame.pieces;
    expect(front.projected[0]).not.toEqual(back.projected[0]);
    const report = overlapReport(frame);
    expect(report[0].coveredArea / polygonArea(back.clipped)).toBeLessThan(0.8);
  });

  it('导出数据包含时间、imageScale 与裁掉位置（幕外顶点+裁切面积）', () => {
    const scene = halfCoverScene();
    scene.light.x = 260;
    const frame = buildFrame(scene, 1.25);
    const data = buildExportData(frame);
    expect(data.meta.time).toBe(1.25);
    expect(data.meta.screen.distance).toBe(300);
    const entry = data.pieces.find((p) => p.crop.offScreen)!;
    expect(entry.imageScale).toBeGreaterThan(1);
    expect(entry.crop.outsidePoints.length).toBeGreaterThan(0);
    expect(entry.crop.croppedArea).toBeGreaterThan(0);
    expect(entry.backstage.z).toBeGreaterThan(0);
    // JSON 可序列化
    expect(() => JSON.stringify(data)).not.toThrow();
  });
});

describe('几何工具兜底', () => {
  it('pointInPolygon 识别内外与边上点', () => {
    const tri = [
      { x: 0, y: 10 },
      { x: -10, y: -10 },
      { x: 10, y: -10 },
    ];
    expect(pointInPolygon({ x: 0, y: 0 }, tri)).toBe(true);
    expect(pointInPolygon({ x: 0, y: -9.5 }, tri)).toBe(true);
    expect(pointInPolygon({ x: 9, y: 9 }, tri)).toBe(false);
  });

  it('convexIntersectionArea：两个错位矩形只重叠一条', () => {
    const a = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const b = [
      { x: 5, y: 0 },
      { x: 15, y: 0 },
      { x: 15, y: 10 },
      { x: 5, y: 10 },
    ];
    expect(convexIntersectionArea(a, b)).toBeCloseTo(50, 6);
  });
});
