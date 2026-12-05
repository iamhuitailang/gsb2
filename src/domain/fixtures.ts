import type { AppState, CellData, Marker, SeamGroup, Tile } from './types';

/** 密集网格短代码：图号 + 列行，保证每格可唯一定位 */
function buildCells(prefix: string, cols: number, rows: number, override?: Record<string, string>): CellData[][] {
  const grid: CellData[][] = [];
  for (let row = 0; row < rows; row++) {
    const line: CellData[] = [];
    for (let col = 0; col < cols; col++) {
      const key = `${col},${row}`;
      line.push({ col, row, code: override?.[key] ?? `${prefix}-${String(col).padStart(2, '0')}${String(row).padStart(2, '0')}` });
    }
    grid.push(line);
  }
  return grid;
}

const CELL = 44;

function tile(id: string, label: string, cols: number, rows: number, x: number, y: number, zOrder: number): Tile {
  return {
    id,
    label,
    cols,
    rows,
    cells: buildCells(id, cols, rows),
    transform: { position: { x, y }, rotation: 0, flip: false, cellSize: CELL },
    zOrder,
    pickLocked: false,
  };
}

/**
 * 三块编号格图：
 * - A、B 为两张 6×6 局部图，初始即部分重合，拼接边两侧放同名标记；
 * - C 为 8×5 长方片，四角四个不同的码，专供旋转 90° 后回溯原角。
 * 墨色刻意取有色差的两组（A 偏暖、B 偏冷），模拟现场核对读数。
 */
export function createInitialState(): AppState {
  const tileA = tile('A', 'A-东区一层', 6, 6, 48, 96, 1);
  const tileB = tile('B', 'B-东区二层', 6, 6, 216, 132, 2);
  const tileC = tile('C', 'C-连廊长片', 8, 5, 96, 470, 3);

  // 长方片四角异码（覆盖默认格码）
  tileC.cells[0][0].code = 'C-NW';
  tileC.cells[0][7].code = 'C-NE';
  tileC.cells[4][7].code = 'C-SE';
  tileC.cells[4][0].code = 'C-SW';

  const markers: Marker[] = [
    // —— 普通标记：纸张型随图转、地面型保持屏幕正向 ——
    {
      id: 'M-A1',
      code: 'A-7F31',
      surface: 'paper',
      style: 'badge',
      ink: '#b03a2e',
      fragments: [{ tileId: 'A', col: 1, row: 1, coverage: 1 }],
    },
    {
      id: 'M-A2',
      code: 'A-7F44',
      surface: 'ground',
      style: 'glyph',
      ink: '#ca6f1e',
      fragments: [{ tileId: 'A', col: 2, row: 4, coverage: 1 }],
      note: '地面读取码，局部图旋转后字形仍按地面阅读方向显示',
    },
    {
      id: 'M-B1',
      code: 'B-22C8',
      surface: 'paper',
      style: 'badge',
      ink: '#1f618d',
      fragments: [{ tileId: 'B', col: 3, row: 1, coverage: 1 }],
    },
    {
      id: 'M-B2',
      code: 'B-22D0',
      surface: 'ground',
      style: 'glyph',
      ink: '#117a65',
      fragments: [{ tileId: 'B', col: 2, row: 2, coverage: 1 }],
    },
    // —— 跨拼接边：同名两块，候选「同一处」 ——
    {
      id: 'M-S1A',
      code: 'X-90AE',
      surface: 'paper',
      style: 'badge',
      ink: '#b03a2e',
      fragments: [{ tileId: 'A', col: 4, row: 3, coverage: 0.5 }],
    },
    {
      id: 'M-S1B',
      code: 'X-90AE',
      surface: 'paper',
      style: 'badge',
      ink: '#1f618d',
      fragments: [{ tileId: 'B', col: 1, row: 3, coverage: 0.5 }],
      note: '与 M-S1A 同代码、跨 A/B 拼接边，墨色有色差待核',
    },
    // —— 跨拼接边：只在 A 上见到半枚，B 侧缺失，候选「缺半」 ——
    {
      id: 'M-S2A',
      code: 'X-9133',
      surface: 'ground',
      style: 'glyph',
      ink: '#ca6f1e',
      fragments: [{ tileId: 'A', col: 4, row: 0, coverage: 0.5 }],
      note: '拼接边处仅见半枚，邻片对应格无读数',
    },
    // —— 细标记：被邻片遮住一半，单独留作比对 ——
    {
      id: 'M-H1',
      code: 'H-LINE-07',
      surface: 'paper',
      style: 'badge',
      ink: '#5d6d7e',
      fragments: [{ tileId: 'B', col: 5, row: 4, coverage: 0.5 }],
      note: '细条状标记，右半被相邻片遮挡，仅露半枚',
    },
    // —— 长方片四角码，旋转回溯测试用 ——
    {
      id: 'M-CNW',
      code: 'C-NW',
      surface: 'paper',
      style: 'badge',
      ink: '#4a235a',
      fragments: [{ tileId: 'C', col: 0, row: 0, coverage: 1 }],
    },
    {
      id: 'M-CNE',
      code: 'C-NE',
      surface: 'paper',
      style: 'badge',
      ink: '#1a5276',
      fragments: [{ tileId: 'C', col: 7, row: 0, coverage: 1 }],
    },
    {
      id: 'M-CSE',
      code: 'C-SE',
      surface: 'paper',
      style: 'badge',
      ink: '#145a32',
      fragments: [{ tileId: 'C', col: 7, row: 4, coverage: 1 }],
    },
    {
      id: 'M-CSW',
      code: 'C-SW',
      surface: 'paper',
      style: 'badge',
      ink: '#7e5109',
      fragments: [{ tileId: 'C', col: 0, row: 4, coverage: 1 }],
    },
  ];

  const seamGroups: SeamGroup[] = [
    {
      id: 'G1',
      markerIds: ['M-S1A', 'M-S1B'],
      decision: 'unreviewed',
      manualNote: '',
      evidence: '',
    },
    {
      id: 'G2',
      markerIds: ['M-S2A'],
      decision: 'unreviewed',
      manualNote: '',
      evidence: '',
    },
    {
      id: 'G3',
      markerIds: ['M-H1'],
      decision: 'unreviewed',
      manualNote: '',
      evidence: '',
    },
  ];

  return {
    tiles: [tileA, tileB, tileC],
    markers,
    seamGroups,
    styleOverride: 'native',
  };
}
