import { CELL } from '../geometry/constants.ts';
import type { DragPath, MarkKind, ProbeConfig, SweepResult, Symbol } from '../types.ts';

/** 把一个图样画成可独立查看的 SVG 小格图(俯视、不含触线) */
export function symbolToSVG(symbol: Symbol, opts?: { withDirs?: DragPath[]; cell?: number }): string {
  const cell = opts?.cell ?? 36;
  const n = symbol.size;
  const pad = 10;
  const W = n * cell + pad * 2;
  const H = n * cell + pad * 2;
  const rects: string[] = [];

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const kind = symbol.cells[r * n + c];
      const x = pad + c * cell;
      const y = pad + r * cell;
      if (kind === 'bump') {
        rects.push(
          `<rect x="${x + 3}" y="${y + 3}" width="${cell - 6}" height="${cell - 6}" rx="4" fill="#e8b44f" stroke="#9a6f24" stroke-width="2"/>`,
        );
      } else if (kind === 'groove') {
        rects.push(
          `<rect x="${x + 3}" y="${y + 3}" width="${cell - 6}" height="${cell - 6}" rx="3" fill="#1b1e25" stroke="#566070" stroke-width="2"/>`,
        );
      } else {
        rects.push(`<rect x="${x + 1}" y="${y + 1}" width="${cell - 2}" height="${cell - 2}" fill="#e9ecf1" stroke="#c3c9d2"/>`);
      }
    }
  }

  const dirs = (opts?.withDirs ?? [])
    .map((path) => {
      if (path.length < 2) return '';
      const pts = path
        .map((p) => `${pad + (p.x / CELL) * cell},${pad + (p.y / CELL) * cell}`)
        .join(' ');
      const a = path[0];
      const b = path[path.length - 1];
      const ax = pad + (a.x / CELL) * cell;
      const ay = pad + (a.y / CELL) * cell;
      const bx = pad + (b.x / CELL) * cell;
      const by = pad + (b.y / CELL) * cell;
      const ang = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
      return `<polyline points="${pts}" fill="none" stroke="#0e9f8a" stroke-width="2.5" stroke-dasharray="6 4" marker-end="url(#arrow)"/>
      <g transform="translate(${bx} ${by}) rotate(${ang})"><path d="M0 0 L-9 -4 L-9 4 Z" fill="#0e9f8a"/></g>
      <circle cx="${ax}" cy="${ay}" r="3.5" fill="#0e9f8a"/>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#ffffff"/>
<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="#0e9f8a"/></marker></defs>
<rect x="${pad}" y="${pad}" width="${n * cell}" height="${n * cell}" fill="#d7dce4" stroke="#8a93a0"/>
${rects.join('\n')}
${dirs}
<text x="${pad}" y="${H - 1}" font-family="sans-serif" font-size="10" fill="#555">${escapeXml(symbol.name)} · ${n}×${n}</text>
</svg>`;
}

/** 触线高度剖面图 SVG;可同时叠加两种触针宽度做「同一把尺」比较 */
export function profileToSVG(series: { label: string; result: SweepResult; color: string }[]): string {
  const W = 520;
  const H = 190;
  const padL = 44;
  const padR = 12;
  const padT = 14;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  let hMin = 0;
  let hMax = 0;
  let sMax = 1;
  for (const s of series) {
    for (const q of s.result.profile) {
      hMin = Math.min(hMin, q.h);
      hMax = Math.max(hMax, q.h);
    }
    if (s.result.profile.length) sMax = Math.max(sMax, s.result.profile.at(-1)!.s);
  }
  hMin = Math.floor(hMin - 0.5);
  hMax = Math.ceil(hMax + 0.5);

  const X = (s: number) => padL + (s / sMax) * plotW;
  const Y = (h: number) => padT + (1 - (h - hMin) / (hMax - hMin)) * plotH;
  const y0 = Y(0);

  const gridLines = [hMin, 0, hMax]
    .map((h) => {
      const y = Y(h);
      return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#d7dce4" stroke-width="1"/>
      <text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-size="10" fill="#666">${h}</text>`;
    })
    .join('\n');

  const polylines = series
    .map((s) => {
      const pts = s.result.profile.map((q) => `${X(q.s).toFixed(1)},${Y(q.h).toFixed(1)}`).join(' ');
      return `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2"/>`;
    })
    .join('\n');

  const legend = series
    .map((s, i) => {
      const lx = padL + i * 150;
      return `<rect x="${lx}" y="${H - 18}" width="12" height="4" fill="${s.color}"/><text x="${lx + 16}" y="${H - 13}" font-size="11" fill="#444">${escapeXml(s.label)}</text>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#fff"/>
${gridLines}
<line x1="${padL}" y1="${y0}" x2="${W - padR}" y2="${y0}" stroke="#8a93a0" stroke-width="1.2"/>
${polylines}
<text x="${padL}" y="${H - 22}" font-size="10" fill="#666">弧长 s(格单位)</text>
<text transform="translate(14 ${padT + plotH / 2}) rotate(-90)" text-anchor="middle" font-size="10" fill="#666">触针平均高度</text>
${legend}
</svg>`;
}

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** SVG 转 PNG(供需要位图小格图的实测打印场景) */
export async function svgToPNG(svg: string, scale = 3): Promise<string> {
  const img = new Image();
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG 渲染失败'));
    img.src = url;
  });
  const c = document.createElement('canvas');
  c.width = (img.width || 200) * scale;
  c.height = (img.height || 200) * scale;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

export function downloadDataURL(filename: string, url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (ch) =>
    ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch === "'" ? '&apos;' : '&quot;',
  );
}

export type { MarkKind, ProbeConfig };
