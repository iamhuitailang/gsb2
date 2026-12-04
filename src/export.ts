import type { Frame, FramePiece, Scene } from './types';
import { polygonArea } from './geometry';

export interface ExportedFrame {
  meta: {
    kind: 'shadow-puppet-frame';
    version: 1;
    exportedAt: string;
    time: number;
    light: Scene['light'];
    screen: Scene['screen'];
  };
  pieces: Array<{
    id: string;
    name: string;
    color: string;
    hidden: boolean;
    /** 后台站位（俯视图坐标）。 */
    backstage: { x: number; y: number; z: number; shapeScale: number };
    /** 中心投影缩放系数 k=D/z，即幕上像相对片形的大小比。 */
    imageScale: number;
    /** 幕上完整投影多边形（含幕外部分）。 */
    projected: FramePiece['projected'];
    /** 被幕布裁掉的位置：幕外顶点 + 裁掉的面积。 */
    crop: {
      offScreen: boolean;
      outsidePoints: FramePiece['outsidePoints'];
      croppedArea: number;
      visibleArea: number;
    };
  }>;
}

/** 帧图的结构化数据：带时间、大小比与裁掉位置，供排练核对。 */
export function buildExportData(frame: Frame): ExportedFrame {
  return {
    meta: {
      kind: 'shadow-puppet-frame',
      version: 1,
      exportedAt: new Date().toISOString(),
      time: frame.time,
      light: frame.light,
      screen: frame.screen,
    },
    pieces: frame.pieces.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      hidden: p.hidden,
      backstage: { x: p.x, y: p.y, z: p.z, shapeScale: p.shapeScale },
      imageScale: p.scale,
      projected: p.projected,
      crop: {
        offScreen: p.offScreen,
        outsidePoints: p.outsidePoints,
        croppedArea: polygonArea(p.projected) - polygonArea(p.clipped),
        visibleArea: polygonArea(p.clipped),
      },
    })),
  };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function stampName(time: number, ext: string): string {
  const t = time.toFixed(2).replace('.', '_');
  return `shadow-frame-t${t}.${ext}`;
}
