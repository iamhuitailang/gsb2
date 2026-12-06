// 剖切结果导出：SVG（平面轮廓）、DXF（R12，供 CAD 复查）、JSON（完整设置与数据）
// 所有坐标写出前统一按当前单位换算，保证"导出用同一单位"（需求 5）

import { convertLength } from './units.js';

// 把二维轮廓按当前单位缩放并翻转 Y（SVG/DXF 习惯 Y 向上为几何坐标）
function scaledPolylines(contours, unit) {
  const f = convertLength(1, unit);
  return contours.map((c) => ({
    id: c.id,
    closed: c.closed,
    role: c.role,
    pts: c.points2D.map((p) => [p[0] * f, p[1] * f]),
  }));
}

export function exportSVG(result, unit) {
  const lines = scaledPolylines(result.contours, unit);
  const all = lines.flatMap((l) => l.pts);
  const xs = all.map((p) => p[0]);
  const ys = all.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = Math.max((maxX - minX), (maxY - minY)) * 0.08 || 10;
  const width = maxX - minX + pad * 2;
  const height = maxY - minY + pad * 2;

  const color = (l) =>
    !l.closed ? '#d64545' : l.role === 'hole' ? '#2f7ed8' : '#1a7f37';
  const svgPaths = lines
    .map((l) => {
      const d = l.pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(4)},${(-p[1]).toFixed(4)}`)
        .join(' ') + (l.closed ? ' Z' : '');
      return `  <path id="contour-${l.id}" d="${d}" fill="none" stroke="${color(l)}" stroke-width="${Math.max(width, height) * 0.002}" data-closed="${l.closed}" data-role="${l.role}"/>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- 三维网格剖切轮廓导出，单位: ${unit}；绿=外轮廓 蓝=孔洞 红=断开边 -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${(minX - pad).toFixed(3)} ${(-maxY - pad).toFixed(3)} ${width.toFixed(3)} ${height.toFixed(3)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}">
${svgPaths}
</svg>`;
}

// 极简 DXF R12：POLYLINE 实体，闭合轮廓标记 closed
export function exportDXF(result, unit) {
  const lines = scaledPolylines(result.contours, unit);
  const out = [];
  const w = (code, val) => out.push(code, String(val));
  w(0, 'SECTION'); w(2, 'HEADER');
  w(9, '$INSUNITS'); w(70, unit === 'mm' ? 4 : unit === 'cm' ? 5 : unit === 'm' ? 6 : 1);
  w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'ENTITIES');
  for (const l of lines) {
    w(0, 'POLYLINE');
    w(66, 1); w(70, l.closed ? 1 : 0);
    w(10, 0); w(20, 0); w(30, 0);
    for (const p of l.pts) {
      w(0, 'VERTEX');
      w(10, p[0].toFixed(6));
      w(20, p[1].toFixed(6));
      w(30, 0);
    }
    w(0, 'SEQEND');
  }
  w(0, 'ENDSEC'); w(0, 'EOF');
  return out.join('\n');
}

// 完整剖切设置 + 轮廓数据，供复查（需求 6 的"保存剖切设置"）
export function exportSettingsJSON(payload, unit) {
  const f = convertLength(1, unit);
  const data = {
    format: 'mesh-section-settings',
    version: 1,
    unit,
    exportedAt: new Date().toISOString(),
    plane: payload.plane,
    tolerance: payload.tolerance,
    modelName: payload.modelName,
    summary: payload.result.summary,
    contours: payload.result.contours.map((c) => ({
      id: c.id,
      closed: c.closed,
      role: c.role,
      depth: c.depth,
      regionArea: c.regionArea === null ? null : c.regionArea * f * f,
      length: c.length * f,
      sourceFaceCount: c.faces.length,
      points2D: c.points2D.map((p) => [p[0] * f, p[1] * f]),
      points3D: c.points.map((p) => p.map((v) => v * f)),
    })),
  };
  return JSON.stringify(data, null, 2);
}

export function downloadBlob(content, filename, mime) {
  const blob =
    content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
