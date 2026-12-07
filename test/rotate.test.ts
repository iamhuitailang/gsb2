import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rotateCells, rotatedSymbol } from '../src/geometry/rotate.ts';
import type { MarkKind, Symbol } from '../src/types.ts';

function sym(cells: MarkKind[], size = 3): Symbol {
  return { id: 's', name: '原图', size, cells, builtin: true };
}

test('90° 顺时针旋转:左上角凸点转到右上角', () => {
  const cells: MarkKind[] = [
    'bump', 'blank', 'blank',
    'blank', 'blank', 'blank',
    'blank', 'blank', 'blank',
  ];
  const r = rotateCells(cells, 3, 90);
  assert.equal(r[2], 'bump'); // (0,2)
  assert.equal(r[0], 'blank');
});

test('旋转 180° 与旋转两次 90° 一致,270° 四次回到原图', () => {
  const cells: MarkKind[] = [
    'bump', 'groove', 'blank',
    'blank', 'bump', 'blank',
    'groove', 'blank', 'blank',
  ];
  assert.deepEqual(rotateCells(cells, 3, 180), rotateCells(rotateCells(cells, 3, 90), 3, 90));
  assert.deepEqual(rotateCells(cells, 3, 270), rotateCells(rotateCells(rotateCells(cells, 3, 90), 3, 90), 3, 90));
  assert.deepEqual(rotateCells(cells, 3, 0), cells);
});

test('旋转只搬动格子位置,记号种类不改变(凸点不会变成沟槽/空格)', () => {
  const cells: MarkKind[] = [
    'bump', 'bump', 'groove',
    'blank', 'groove', 'bump',
    'groove', 'blank', 'bump',
  ];
  for (const deg of [90, 180, 270] as const) {
    const r = rotateCells(cells, 3, deg);
    const count = (k: MarkKind) => r.filter((x) => x === k).length;
    assert.equal(count('bump'), cells.filter((x) => x === 'bump').length);
    assert.equal(count('groove'), cells.filter((x) => x === 'groove').length);
    assert.equal(count('blank'), cells.filter((x) => x === 'blank').length);
  }
});

test('旋转后的副本保留原记号名,只附角度说明', () => {
  const s = sym(['bump', 'blank', 'blank', 'blank', 'blank', 'blank', 'blank', 'blank', 'blank']);
  const r = rotatedSymbol(s, 90);
  assert.ok(r.name.includes('原图'));
  assert.ok(r.name.includes('90'));
  assert.notEqual(r.cells, s.cells);
  assert.equal(rotatedSymbol(s, 0), s);
});
