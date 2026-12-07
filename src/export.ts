// 导出带位置与秒数标注的路线图 PNG。
// 复用主渲染管线，在离屏高分画布上开启导出模式：显示秒数刻度、缺口厘米标注与标题。

import { Mic, Polyline } from './lib/geometry';
import { RouteSegment } from './lib/coverage';
import { Room } from './scenarios';
import { computeTransform, render } from './render';

export function exportRoutePng(
  room: Room,
  path: Polyline,
  mics: Mic[],
  segments: RouteSegment[],
  fileName: string,
  speed: number,
): void {
  const EXPORT_W = 1800;
  const EXPORT_H = Math.round((EXPORT_W * 9) / 16);
  const canvas = document.createElement('canvas');
  canvas.width = EXPORT_W;
  canvas.height = EXPORT_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建导出画布');

  const tr = computeTransform(
    { clientWidth: EXPORT_W, clientHeight: EXPORT_H } as HTMLCanvasElement,
    room,
  );

  render({
    ctx,
    room,
    path,
    mics,
    segments,
    transform: tr,
    selectedS: null,
    hoverS: null,
    timeCursorS: null,
    showTimeLabels: true,
    forExport: true,
  });

  // 标题与参数说明
  ctx.fillStyle = '#1f2530';
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('走位拾音覆盖路线图', 24, 38);
  ctx.font = '15px sans-serif';
  ctx.fillStyle = '#4a5361';
  const micText = mics
    .map((m) => `${m.name} 半径${m.range.toFixed(1)}m 张角${(m.halfAngle * 2).toFixed(0)}° 朝向${normalizeHeading(m.heading).toFixed(0)}°`)
    .join('　');
  ctx.fillText(`${micText}　走位速度 ${speed.toFixed(2)} m/s（刻度为走到该位置的秒数）`, 24, 62);

  // 各段明细文字（右下角图例下方再放一段汇总）
  const noneCount = segments.filter((s) => s.kind === 'none').length;
  const bothLen = segments.filter((s) => s.kind === 'both').reduce((sum, s) => sum + (s.iv.b - s.iv.a), 0);
  const noneLen = segments.filter((s) => s.kind === 'none').reduce((sum, s) => sum + (s.iv.b - s.iv.a), 0);
  ctx.fillStyle = '#4a5361';
  ctx.fillText(
    `汇总：无覆盖缺口 ${noneCount} 段共 ${noneLen.toFixed(2)}m；双覆盖总长 ${bothLen.toFixed(2)}m`,
    24,
    EXPORT_H - 20,
  );

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, 'image/png');
}

function normalizeHeading(h: number): number {
  let x = h % 360;
  if (x < 0) x += 360;
  return x;
}
