import type { MarkKind, Symbol } from './types.ts';

function grid(size: number, fill: MarkKind): MarkKind[] {
  return new Array(size * size).fill(fill);
}

function set(cells: MarkKind[], size: number, row: number, col: number, kind: MarkKind): MarkKind[] {
  const next = cells.slice();
  next[row * size + col] = kind;
  return next;
}

function sets(cells: MarkKind[], size: number, pts: [number, number][], kind: MarkKind): MarkKind[] {
  let next = cells;
  for (const [r, c] of pts) next = set(next, size, r, c, kind);
  return next;
}

/**
 * 内置图样库(均为 3×3)。
 * 其中 corner-full 与 corner-missing 只在左上角相差一格:
 * 宽触针一次盖住多格时差别被摊薄到容差以下,细触针能明确分辨。
 */
export function builtinSymbols(): Symbol[] {
  const n = 3;
  const blank = () => grid(n, 'blank');

  const dotOne: Symbol = {
    id: 'builtin-dot-one',
    name: '单凸点',
    size: n,
    cells: set(blank(), n, 1, 1, 'bump'),
    builtin: true,
  };

  const dotRow: Symbol = {
    id: 'builtin-dot-row',
    name: '双凸点·横排',
    size: n,
    cells: sets(blank(), n, [[1, 1], [1, 2]], 'bump'),
    builtin: true,
  };

  const dotCol: Symbol = {
    id: 'builtin-dot-col',
    name: '双凸点·竖排',
    size: n,
    cells: sets(blank(), n, [[1, 1], [2, 1]], 'bump'),
    builtin: true,
  };

  const dotDiagA: Symbol = {
    id: 'builtin-dot-diag-a',
    name: '双凸点·主对角',
    size: n,
    cells: sets(blank(), n, [[0, 0], [2, 2]], 'bump'),
    builtin: true,
  };

  const dotDiagB: Symbol = {
    id: 'builtin-dot-diag-b',
    name: '双凸点·副对角',
    size: n,
    cells: sets(blank(), n, [[0, 2], [2, 0]], 'bump'),
    builtin: true,
  };

  const grooveRow: Symbol = {
    id: 'builtin-groove-row',
    name: '沟槽·横条',
    size: n,
    cells: sets(blank(), n, [[1, 0], [1, 1], [1, 2]], 'groove'),
    builtin: true,
  };

  const grooveCol: Symbol = {
    id: 'builtin-groove-col',
    name: '沟槽·竖条',
    size: n,
    cells: sets(blank(), n, [[0, 1], [1, 1], [2, 1]], 'groove'),
    builtin: true,
  };

  // —— 要求 5:只在角落相差一格的两份固定图样(4×4)——
  // 角差只占整块的 1/16:宽触针一次盖住整排时差别被摊到容差以下,
  // 细触针沿边线读时仍能明确感到缺了一格。
  const m = 4;
  const cornerFull: Symbol = {
    id: 'builtin-corner-full',
    name: '满凸点·十六格',
    size: m,
    cells: grid(m, 'bump'),
    builtin: true,
  };

  const cornerMissing: Symbol = {
    id: 'builtin-corner-missing',
    name: '缺左上角凸点·十五格',
    size: m,
    cells: set(grid(m, 'bump'), m, 0, 0, 'blank'),
    builtin: true,
  };

  return [dotOne, dotRow, dotCol, dotDiagA, dotDiagB, grooveRow, grooveCol, cornerFull, cornerMissing];
}

let userSeq = 0;

/** 创建一份用户可编辑图样(默认全空格) */
export function makeUserSymbol(size: number, name?: string): Symbol {
  userSeq += 1;
  return {
    id: `user-${Date.now().toString(36)}-${userSeq}`,
    name: name ?? `自定义图样 ${userSeq}`,
    size,
    cells: grid(size, 'blank'),
    builtin: false,
  };
}

/** 复制一份图样(深拷贝,分配新 id) */
export function duplicateSymbol(sym: Symbol): Symbol {
  userSeq += 1;
  return {
    ...sym,
    id: `user-${Date.now().toString(36)}-${userSeq}`,
    name: `${sym.name} 副本`,
    cells: sym.cells.slice(),
    builtin: false,
  };
}
