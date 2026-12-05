// 预置小样与边界测试：间距 4 与 6 的两排瓦、峰落谷、正好贴合不穿过
import {
  analyzeSegments,
  boundedOverlap,
  centerlineY,
  gapAt,
  normalizeShape,
} from './geometry';
import type {
  ContactConfig,
  OverlapConfig,
  ProfilePoint,
  RowConfig,
  Segment,
} from './types';

/** 生成梯形截面折线：谷底 0、波峰 height，两端谷底平段 + 顶部平段 */
export function makeTrapezoid(
  pitch: number,
  height: number,
  topFlat = 0.3,
  bottomFlat = 0.2,
): ProfilePoint[] {
  const tf = pitch * topFlat; // 顶部平段半宽占比折算的长度
  const bf = pitch * bottomFlat;
  return normalizeShape(
    [
      { x: 0, y: 0 },
      { x: bf, y: 0 },
      { x: pitch / 2 - tf, y: height },
      { x: pitch / 2 + tf, y: height },
      { x: pitch - bf, y: 0 },
      { x: pitch, y: 0 },
    ],
    pitch,
  );
}

/** 三角形截面折线（无平段），用于更尖锐的峰谷对中测试 */
export function makeTriangle(pitch: number, height: number): ProfilePoint[] {
  return normalizeShape(
    [
      { x: 0, y: 0 },
      { x: pitch / 2, y: height },
      { x: pitch, y: 0 },
    ],
    pitch,
  );
}

export interface DemoCase {
  rowA: RowConfig;
  rowB: RowConfig;
  overlap: OverlapConfig;
  contact: ContactConfig;
  anchorX: number;
}

/**
 * 要求 5 的小样：A 波距 4、B 波距 6，B 翻面；
 * 选择错位使 B 的一个波峰（翻面后为最低点）落在 A 的波谷正下方，
 * 再自动定 lift，使全段最小间隙恰好为 0 —— 正好贴合且不穿过的边界测试。
 */
export function buildBoundaryCase(): DemoCase {
  const thickness = 0.2;
  const heightA = 1.0;
  const heightB = 1.0;

  const rowA: RowConfig = {
    label: 'A 排（波距 4）',
    pitch: 4,
    startX: 0,
    shape: makeTrapezoid(4, heightA),
    cutLeft: 0,
    cutRight: 24,
    baseY: 3,
    thickness,
    flipped: false,
  };

  const rowB: RowConfig = {
    label: 'B 排（波距 6，翻面）',
    pitch: 6,
    startX: 0,
    shape: makeTrapezoid(6, heightB),
    cutLeft: 0,
    cutRight: 24,
    baseY: 0,
    thickness,
    flipped: true,
  };

  const overlap: OverlapConfig = { left: 6, right: 18, shift: 0, lift: 0 };
  const contact: ContactConfig = { tolerance: 0.05 };

  // 让 B 的波峰（局部 x = pitch/2）在长尺 anchorX 处对上 A 的波谷（局部相位 0）
  const anchorX = 12;
  const bPeakLocal = rowB.pitch / 2;
  // anchorX - (startX_B + shift) ≡ bPeakLocal (mod pitchB)
  const shift = modulo(anchorX - rowB.startX - bPeakLocal, rowB.pitch);
  overlap.shift = shift;

  // 自动定 lift：扫描公共范围求 lift=0 时的最小间隙，抬升 B 使最紧点间隙恰为 0
  const [lo, hi] = boundedOverlap(rowA, rowB, overlap);
  let minGap = Infinity;
  const step = 0.02;
  for (let x = lo; x <= hi; x += step) {
    minGap = Math.min(minGap, gapAt(rowA, rowB, overlap, x));
  }
  // 间隙为正表示两带分离；把 B 上抬 minGap，最紧点压到恰好贴合，其余位置间隙 >= 0
  overlap.lift = minGap;

  return { rowA, rowB, overlap, contact, anchorX };
}

/**
 * 默认可调小样：在边界贴合的基础上把 B 再上抬 0.6，
 * 使首屏同时出现穿入 / 贴合 / 间隙三种区间，便于直接观察色带与表格。
 */
export function buildDefaultCase(): DemoCase {
  const boundary = buildBoundaryCase();
  boundary.overlap.lift = boundary.overlap.lift + 0.6;
  boundary.contact.tolerance = 0.1;
  return boundary;
}

function modulo(v: number, m: number): number {
  return ((v % m) + m) % m;
}

/** 区间表导出为 CSV（长尺坐标、状态、最小/最大间隙） */
export function segmentsToCSV(segments: Segment[]): string {
  const header = 'from,to,kind,minGap,maxGap';
  const name: Record<Segment['kind'], string> = {
    contact: '连续贴合',
    penetrate: '相碰穿入',
    gap: '留有间隙',
  };
  const lines = segments.map(
    (s) =>
      `${s.from.toFixed(4)},${s.to.toFixed(4)},${name[s.kind]},${s.minGap.toFixed(4)},${s.maxGap.toFixed(4)}`,
  );
  return [header, ...lines].join('\n');
}

/** 区间表导出为 JSON（含几何参数，便于离线复核） */
export function segmentsToJSON(
  segments: Segment[],
  ctx: { rowA: RowConfig; rowB: RowConfig; overlap: OverlapConfig; contact: ContactConfig },
): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), ...ctx, segments }, null, 2);
}

/** 触发浏览器下载文本文件 */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 自检：边界小样在公共范围内不得出现穿入，且至少存在一个恰好贴合点 */
export function selfCheckBoundary(): { ok: boolean; minGap: number; contactCount: number; message: string } {
  const demo = buildBoundaryCase();
  const segs = analyzeSegments(demo.rowA, demo.rowB, demo.overlap, { tolerance: 1e-6 });
  const penetrate = segs.filter((s) => s.kind === 'penetrate');
  const contact = segs.filter((s) => s.kind === 'contact');
  const minGap = segs.reduce((m, s) => Math.min(m, s.minGap), Infinity);
  const ok = penetrate.length === 0 && contact.length > 0 && Math.abs(minGap) < 1e-6;
  return {
    ok,
    minGap,
    contactCount: contact.length,
    message: ok
      ? `通过：无穿入区间，${contact.length} 段贴合，最小间隙=${minGap.toExponential(1)}`
      : `失败：穿入段=${penetrate.length}，贴合段=${contact.length}，最小间隙=${minGap}`,
  };
}

/** 取某排中线在长尺 x 处的高度（供 UI 调试显示） */
export function debugCenter(row: RowConfig, x: number): number {
  return centerlineY(row, x);
}
