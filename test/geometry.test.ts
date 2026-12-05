import { describe, expect, it } from 'vitest';
import {
  cellCenterScreen,
  groundGlyphCompensation,
  invert,
  localToScreen,
  localToScreenMatrix,
  pickCell,
  rotateCW,
  screenToLocal,
  type TileTransform,
} from '../src/domain/geometry';

const base: TileTransform = {
  position: { x: 100, y: 200 },
  rotation: 0,
  flip: false,
  cellSize: 40,
};

function withTransform(partial: Partial<TileTransform>): TileTransform {
  return { ...base, ...partial };
}

describe('局部→屏幕→局部 互逆映射', () => {
  it.each([0, 90, 180, 270] as const)('方形 6×6 旋转 %s 度后逐格往返一致', (rotation) => {
    const t = withTransform({ rotation });
    for (let col = 0; col < 6; col++) {
      for (let row = 0; row < 6; row++) {
        const p = { x: col + 0.5, y: row + 0.5 };
        const screen = localToScreen(t, 6, 6, p);
        const back = screenToLocal(t, 6, 6, screen);
        expect(back.x).toBeCloseTo(p.x, 10);
        expect(back.y).toBeCloseTo(p.y, 10);
      }
    }
  });

  it('长方形 8×5 在四种旋转下仍能回到源格（四角回溯的底座）', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const t = withTransform({ rotation });
      const corners = [
        { col: 0, row: 0 },
        { col: 7, row: 0 },
        { col: 7, row: 4 },
        { col: 0, row: 4 },
      ];
      for (const c of corners) {
        const center = { x: c.col + 0.5, y: c.row + 0.5 };
        const screen = localToScreen(t, 8, 5, center);
        const back = screenToLocal(t, 8, 5, screen);
        expect(back.x).toBeCloseTo(center.x, 10);
        expect(back.y).toBeCloseTo(center.y, 10);
        const picked = pickCell(t, 8, 5, screen);
        expect(picked).toEqual({ col: c.col, row: c.row, local: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }) });
      }
    }
  });

  it('翻面叠加旋转后映射仍互逆，且矩阵行列式为负（镜像）', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const t = withTransform({ rotation, flip: true });
      const m = localToScreenMatrix(t, 6, 6);
      expect(m.a * m.d - m.b * m.c).toBeLessThan(0);
      const p = { x: 3.5, y: 2.5 };
      const back = screenToLocal(t, 6, 6, localToScreen(t, 6, 6, p));
      expect(back.x).toBeCloseTo(p.x, 10);
      expect(back.y).toBeCloseTo(p.y, 10);
    }
  });

  it('逆矩阵相乘等于单位阵', () => {
    const t0 = withTransform({ rotation: 90, flip: true, position: { x: 0, y: 0 }, cellSize: 1 });
    const m = localToScreenMatrix(t0, 6, 6);
    const inv = invert(m);
    const p = { x: 2.25, y: 4.75 };
    const composed = localToScreen(t0, 6, 6, p);
    expect(inv.a * composed.x + inv.c * composed.y + inv.e).toBeCloseTo(p.x, 10);
    expect(inv.b * composed.x + inv.d * composed.y + inv.f).toBeCloseTo(p.y, 10);
  });
});

describe('旋转 90° 后选上角能查回原角（需求 5）', () => {
  it('长方片四角码旋转 90° 后，屏幕上角点拾取到的仍是原源格', () => {
    const t = withTransform({ rotation: 90 });
    // 90° 顺时针映射 (x,y)→(h-y,x)：原左上 (0,0) 落到屏幕 (5,0) 即屏幕右上；
    // 屏幕左上角 (0,0) 由原左下 (0,4) 映射而来。四个屏幕角应回溯到四个不同的源角。
    const w = 5 * t.cellSize;
    const h = 8 * t.cellSize;
    const probes = [
      { p: { x: t.position.x + 2, y: t.position.y + 2 }, src: [0, 4] },
      { p: { x: t.position.x + w - 2, y: t.position.y + 2 }, src: [0, 0] },
      { p: { x: t.position.x + w - 2, y: t.position.y + h - 2 }, src: [7, 0] },
      { p: { x: t.position.x + 2, y: t.position.y + h - 2 }, src: [7, 4] },
    ];
    const sourceCorners = new Set(probes.map((probe) => probe.src.join(',')));
    expect(sourceCorners.size).toBe(4);
    for (const probe of probes) {
      const hit = pickCell(t, 8, 5, probe.p);
      expect([hit?.col, hit?.row]).toEqual(probe.src);
    }
  });

  it('旋转两圈（四次 90°）回到原朝向', () => {
    let r: 0 | 90 | 180 | 270 = 0;
    r = rotateCW(r);
    r = rotateCW(r);
    r = rotateCW(r);
    r = rotateCW(r);
    expect(r).toBe(0);
  });
});

describe('地面读取型字形补偿', () => {
  it('补偿角与图旋转角之和恒为 0（屏幕上字形保持正向）', () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      expect((rotation + groundGlyphCompensation(rotation)) % 360).toBe(0);
    }
  });

  it('纸张印刷型不补偿，随图旋转', () => {
    // 纸张型直接套图矩阵；这里验证补偿函数只服务 ground 语义，90° 时补偿应为 270°
    expect(groundGlyphCompensation(90)).toBe(270);
  });
});

describe('格中心拾取边界', () => {
  it('图外点返回 null，图内点返回整数格索引', () => {
    const t = base;
    const center = cellCenterScreen(t, 6, 6, 0, 0);
    expect(pickCell(t, 6, 6, center)).toEqual({
      col: 0,
      row: 0,
      local: { x: 0.5, y: 0.5 },
    });
    expect(pickCell(t, 6, 6, { x: t.position.x - 5, y: t.position.y + 10 })).toBeNull();
    expect(pickCell(t, 6, 6, { x: t.position.x + 6 * t.cellSize - 1, y: t.position.y + 10 })).not.toBeNull();
  });
});
