import { describe, expect, it } from 'vitest';
import { BUILTIN_SCORES } from '../src/lib/scores';
import { checkRanges, transposeZone } from '../src/lib/engine';
import {
  downloadText,
  exportJson,
  renderBundleText,
  renderScoreText,
  type ExportBundle,
} from '../src/lib/export';

describe('导出排练稿', () => {
  it('原谱文本包含每个区的调中心、简谱记号与实际音名', () => {
    const text = renderScoreText(BUILTIN_SCORES[0]);
    expect(text).toContain('1=C');
    expect(text).toContain('1=G');
    expect(text).toContain('过门后 1=G');
    expect(text).toContain('简谱');
    expect(text).toContain('实音');
    expect(text).toContain('C4');
    expect(text).toContain('主旋律');
  });

  it('合并文本同时含原谱、移调谱、延音处理与出界半音差', () => {
    const original = BUILTIN_SCORES[1];
    const result = transposeZone(original, 1, 'A', 'keep-degree', 'break');
    const bundle: ExportBundle = {
      exportedAt: '2026-12-06T00:00:00.000Z',
      original,
      transposed: result.score,
      violations: checkRanges(result.score),
      tieChanges: result.tieChanges,
    };
    const text = renderBundleText(bundle);
    expect(text).toContain('===== 原谱 =====');
    expect(text).toContain('===== 移调谱 =====');
    expect(text).toContain('延音处理');
    // 出界段落（谱二伴唱本就有一个出界音）
    expect(text).toContain('出界音');
    expect(text).toContain('半音');

    const json = exportJson(bundle);
    const reparsed = JSON.parse(json) as ExportBundle;
    expect(reparsed.original.title).toBe(original.title);
    expect(reparsed.transposed?.zones[1].key).toBe('A');
  });

  it('未发生移调时 transposed 为 null，文本只含原谱', () => {
    const bundle: ExportBundle = {
      exportedAt: 'x',
      original: BUILTIN_SCORES[0],
      transposed: null,
      violations: [],
      tieChanges: [],
    };
    const text = renderBundleText(bundle);
    expect(text).toContain('===== 原谱 =====');
    expect(text).not.toContain('===== 移调谱 =====');
  });
});

describe('downloadText 的环境守卫', () => {
  it('node 环境下 document 未定义时直接抛错而不是崩溃', () => {
    expect(() => downloadText('a.txt', 'x')).toThrow();
  });
});
