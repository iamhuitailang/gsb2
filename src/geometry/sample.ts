// 用小图形程序化生成两张底稿。
// B 由 A 经已知的“旋转 90° + 等比缩成一半 + 平移”生成，并对印刷线做裁切，
// 因此可拿 groundTruth 核对最小二乘拟合结果。

import type { BasePolyline, BaseShape, Feature, Sheet, ShapeKind } from './types.ts';
import type { Similarity, Vec2 } from './transform.ts';
import { applySim } from './transform.ts';
import type { Rect } from './clip.ts';

/** mulberry32：可复现的伪随机数，保证示例每次一致 */
export function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KIND_CYCLE: ShapeKind[] = ['circle', 'rect', 'triangle', 'diamond', 'cross'];

interface MasterShape {
  shape: BaseShape;
  features: Feature[];
}

/**
 * 生成主底稿 A：网格上散布 5 种小图形，每个图形带 2~3 个可对位特征，
 * 另画若干跨整张纸的印刷参考线（用于演示裁掉一半后的超边）。
 */
export function generateSheetA(seed = 20261208): Sheet {
  const rng = makeRng(seed);
  const grid = 40;
  const width = 800;
  const height = 640;
  const shapes: BaseShape[] = [];
  const features: Feature[] = [];
  const cols = 4;
  const rows = 3;
  let idx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const jitterX = (rng() - 0.5) * grid * 0.35;
      const jitterY = (rng() - 0.5) * grid * 0.35;
      const center: Vec2 = {
        x: 120 + c * 190 + jitterX,
        y: 120 + r * 200 + jitterY,
      };
      const kind = KIND_CYCLE[idx % KIND_CYCLE.length];
      const radius = 26 + rng() * 8;
      const shapeId = `shape-A-${idx + 1}`;
      const shape: BaseShape = {
        id: shapeId,
        kind,
        center,
        radius,
        label: `${kind === 'circle' ? '圆' : kind === 'rect' ? '方' : kind === 'triangle' ? '三角' : kind === 'diamond' ? '菱' : '十字'}${idx + 1}`,
      };
      shapes.push(shape);
      const fs = makeFeatures(shape, idx);
      features.push(...fs);
      idx++;
    }
  }

  // 印刷参考线：故意让多条线穿过后期 B 的裁切线
  const baseLines: BasePolyline[] = [
    { id: 'line-A-1', points: [{ x: -60, y: 300 }, { x: 900, y: 340 }] },
    { id: 'line-A-2', points: [{ x: 400, y: -80 }, { x: 430, y: 760 }] },
    {
      id: 'line-A-3',
      points: [
        { x: 60, y: 80 },
        { x: 300, y: 260 },
        { x: 620, y: 240 },
        { x: 860, y: 520 },
      ],
    },
    { id: 'line-A-4', points: [{ x: 100, y: 620 }, { x: 760, y: 120 }] },
    { id: 'line-A-5', points: [{ x: -40, y: 560 }, { x: 520, y: 700 }] },
  ];

  const crop: Rect = { x: 0, y: 0, w: width, h: height };
  return {
    id: 'A',
    name: '底稿 A（原透明描图板）',
    width,
    height,
    gridSize: grid,
    shapes,
    features,
    baseLines,
    crop,
    generationToken: 0,
  };
}

function makeFeatures(shape: BaseShape, idx: number): Feature[] {
  const out: Feature[] = [
    {
      id: `feat-${shape.id}-c`,
      shapeId: shape.id,
      offset: { x: 0, y: 0 },
      label: `${shape.label}·中心`,
    },
  ];
  // 角点/顶点特征：放在图形外接圆的对角方向上
  const diag = shape.radius * 0.82;
  const angles = idx % 2 === 0 ? [Math.PI / 4, (5 * Math.PI) / 4] : [-Math.PI / 4, (3 * Math.PI) / 4];
  angles.forEach((ang, k) => {
    out.push({
      id: `feat-${shape.id}-p${k + 1}`,
      shapeId: shape.id,
      offset: { x: Math.cos(ang) * diag, y: Math.sin(ang) * diag },
      label: `${shape.label}·角点${k + 1}`,
    });
  });
  return out;
}

/**
 * 以已知相似变换生成底稿 B：逆时针 90°、缩成一半，再平移到新画布。
 * 画布与裁切框都比内容小一圈，于是部分印刷线只剩一半。
 */
export function generateSheetB(sheetA: Sheet, seed = 99): Sheet {
  const scale = 0.5;
  const angleRad = Math.PI / 2;
  const c = Math.cos(angleRad) * scale;
  const s = Math.sin(angleRad) * scale;
  const tx = 420;
  const ty = 40;
  const groundTruth: Similarity = { a: c, b: s, tx, ty };

  const width = 520;
  const height = 460;
  const shapes: BaseShape[] = sheetA.shapes.map((sh) => {
    const center = applySim(groundTruth, sh.center);
    return {
      ...sh,
      id: sh.id.replace('shape-A-', 'shape-B-'),
      center,
      radius: sh.radius * scale,
      label: sh.label,
    };
  });
  const features: Feature[] = sheetA.features.map((f) => ({
    ...f,
    id: f.id.replace('shape-A-', 'shape-B-'),
    shapeId: f.shapeId.replace('shape-A-', 'shape-B-'),
    offset: { x: f.offset.x * scale, y: f.offset.y * scale },
  }));
  const baseLines: BasePolyline[] = sheetA.baseLines.map((line) => ({
    id: line.id.replace('line-A-', 'line-B-'),
    points: line.points.map((p) => applySim(groundTruth, p)),
  }));

  const rng = makeRng(seed);
  // 裁切框相对画布内缩，且随机一点，保证若干线条穿过纸边
  const crop: Rect = {
    x: 30 + rng() * 20,
    y: 24 + rng() * 16,
    w: width - 90,
    h: height - 110,
  };

  return {
    id: 'B',
    name: '底稿 B（同比例缩小后的新底稿）',
    width,
    height,
    gridSize: sheetA.gridSize * scale,
    shapes,
    features,
    baseLines,
    crop,
    generationToken: 0,
    groundTruth,
  };
}

/** 取每个图形的中心特征，构成初始对应列表 */
export function defaultCorrespondences(sheetA: Sheet, sheetB: Sheet): {
  id: string;
  featureA: string;
  featureB: string;
}[] {
  return sheetA.shapes.map((sh, i) => {
    const fa = sheetA.features.find((f) => f.shapeId === sh.id && f.offset.x === 0 && f.offset.y === 0)!;
    const bShapeId = sh.id.replace('shape-A-', 'shape-B-');
    const fb = sheetB.features.find((f) => f.shapeId === bShapeId && f.offset.x === 0 && f.offset.y === 0)!;
    return { id: `corr-${i + 1}`, featureA: fa.id, featureB: fb.id };
  });
}

/** 原纸上的演示自由线（世界坐标 = 初始时 A 的局部坐标） */
export function demoFreeStrokes(): { id: string; points: Vec2[]; color: string; width: number }[] {
  return [
    {
      id: 'free-1',
      color: '#7c3aed',
      width: 2,
      points: [
        { x: 90, y: 470 },
        { x: 180, y: 430 },
        { x: 260, y: 460 },
        { x: 340, y: 400 },
        { x: 430, y: 420 },
      ],
    },
    {
      id: 'free-2',
      color: '#0f766e',
      width: 1.6,
      points: [
        { x: 560, y: 90 },
        { x: 620, y: 150 },
        { x: 700, y: 130 },
      ],
    },
  ];
}

/** 引导线：连到 A 上某个特征，自由端落在原纸空白处 */
export function demoGuideLines(sheetA: Sheet): {
  id: string;
  anchorSheet: 'A' | 'B';
  anchorFeatureId: string;
  anchorLocal: Vec2;
  freeEnd: Vec2;
  color: string;
}[] {
  const feat = sheetA.features.find((f) => f.label.includes('中心'))!;
  const shape = sheetA.shapes.find((s) => s.id === feat.shapeId)!;
  const anchorLocal = { x: shape.center.x, y: shape.center.y };
  return [
    {
      id: 'guide-1',
      anchorSheet: 'A',
      anchorFeatureId: feat.id,
      anchorLocal,
      freeEnd: { x: anchorLocal.x + 120, y: anchorLocal.y + 90 },
      color: '#b45309',
    },
  ];
}
