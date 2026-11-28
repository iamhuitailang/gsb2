import { BEAT_MS, FPS, Segment } from './timeline';

export interface DrawState {
  wallMs: number; // 墙上时钟(暂停时也继续走)
  recMs: number; // 成片时钟(暂停时冻结)
  paused: boolean;
  recording: boolean;
  segments: readonly Segment[];
}

/** 当前墙上时刻对应的报拍序号(0 表示还没到第一声) */
export function beatIndexAt(wallMs: number): number {
  return Math.floor(wallMs / BEAT_MS);
}

/** 报拍提示灯的闪烁窗口(ms) */
export const FLASH_MS = 120;

/**
 * 固定节奏的画面:帧编号、报拍灯、匀速运动块、段时间线条。
 * 所有内容都是 wallMs 的纯函数,暂停期间编号继续走,成片里能看到跳号。
 * 返回当前闪烁中的报拍序号(不在闪烁窗口内返回 0),供采集侧记录"哪一帧画面出现了第 n 拍"。
 */
export function drawFrame(ctx: CanvasRenderingContext2D, s: DrawState): number {
  const { width: W, height: H } = ctx.canvas;
  // 量化到 0.1ms,消除帧间隔累加带来的浮点边界抖动(如 15×33.33… ≈ 500)
  const wallMs = Math.round(s.wallMs * 10) / 10;
  const frameNo = Math.floor((wallMs * FPS) / 1000);
  const beat = beatIndexAt(wallMs);
  const sinceBeat = wallMs - beat * BEAT_MS;
  const flashing = beat > 0 && sinceBeat < FLASH_MS;

  // 背景:缓慢变化的渐变
  const hue = (wallMs / 100) % 360;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, `hsl(${hue}, 30%, 12%)`);
  g.addColorStop(1, `hsl(${(hue + 60) % 360}, 30%, 20%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // 匀速圆周运动块(便于肉眼检查跳帧)
  const cx = W / 2 + Math.cos(wallMs / 700) * 300;
  const cy = H / 2 + Math.sin(wallMs / 700) * 180;
  ctx.fillStyle = '#4da3ff';
  ctx.fillRect(cx - 30, cy - 30, 60, 60);

  // 帧编号(墙上时钟推导,暂停时继续走)
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.font = 'bold 120px monospace';
  ctx.fillText(`F ${frameNo}`, W / 2, H / 2 - 40);
  ctx.font = '32px monospace';
  ctx.fillText(`WALL ${(wallMs / 1000).toFixed(3)}s`, W / 2, H / 2 + 60);
  ctx.fillStyle = s.paused ? '#ffb84d' : '#7dff8a';
  ctx.fillText(`REC  ${(s.recMs / 1000).toFixed(3)}s`, W / 2, H / 2 + 110);

  // 报拍灯 + 序号
  ctx.beginPath();
  ctx.arc(120, 110, 44, 0, Math.PI * 2);
  ctx.fillStyle = flashing ? '#ffe14d' : '#333';
  ctx.fill();
  ctx.fillStyle = flashing ? '#000' : '#aaa';
  ctx.font = 'bold 36px monospace';
  ctx.fillText(`#${beat}`, 120, 122);
  // 到下一拍的进度弧
  ctx.beginPath();
  ctx.arc(120, 110, 56, -Math.PI / 2, -Math.PI / 2 + (sinceBeat / BEAT_MS) * Math.PI * 2);
  ctx.strokeStyle = '#ffe14d';
  ctx.lineWidth = 4;
  ctx.stroke();

  // 状态徽标
  ctx.textAlign = 'right';
  ctx.font = 'bold 34px monospace';
  if (s.recording) {
    ctx.fillStyle = s.paused ? '#ffb84d' : '#ff4d4d';
    ctx.fillText(s.paused ? '❚❚ PAUSED' : '● REC', W - 40, 80);
  }

  // 底部段时间线条:绿 = 保留,红 = 暂停丢弃
  const stripY = H - 60;
  const stripH = 24;
  const totalWall = Math.max(wallMs, 1);
  ctx.fillStyle = '#222';
  ctx.fillRect(0, stripY, W, stripH);
  for (const seg of s.segments) {
    const x0 = (seg.wallStart / totalWall) * W;
    const x1 = (((seg.wallEnd ?? wallMs) / totalWall) * W);
    ctx.fillStyle = '#2f9e44';
    ctx.fillRect(x0, stripY, Math.max(1, x1 - x0), stripH);
    if (seg.wallEnd !== null) {
      // 段结束即暂停开始,红色画到下一段开始(或当前时刻)
      const next = s.segments[s.segments.indexOf(seg) + 1];
      const gapEnd = next ? next.wallStart : wallMs;
      const gx1 = (gapEnd / totalWall) * W;
      ctx.fillStyle = '#c92a2a';
      ctx.fillRect(x1, stripY, Math.max(0, gx1 - x1), stripH);
    }
  }
  ctx.textAlign = 'left';
  ctx.font = '20px monospace';
  ctx.fillStyle = '#ccc';
  ctx.fillText('绿=保留进成片  红=暂停丢弃', 12, stripY - 8);

  return flashing ? beat : 0;
}
