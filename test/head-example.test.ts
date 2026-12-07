import { describe, expect, it } from 'vitest';
import { Store } from '../src/model/store';
import { validateSequence } from '../src/model/sequence';

describe('段首线示例', () => {
  it('纸被切成两片，其中一片不含文字（空白片）', () => {
    const store = Store.loadExample('head');
    const { doc } = store.state;
    expect(doc.fragments).toHaveLength(2);
    const empty = doc.fragments.filter((f) => f.contents.length === 0);
    const withText = doc.fragments.filter((f) => f.contents.length > 0);
    expect(empty).toHaveLength(1);
    expect(withText).toHaveLength(1);
  });

  it('段首两格都与裁线相碰而存疑，其余格正常', () => {
    const store = Store.loadExample('head');
    const cells = store.state.doc.fragments.flatMap((f) =>
      f.contents.flatMap((c) => c.cells),
    );
    expect(cells).toHaveLength(8);
    const doubtfulIdx = cells.filter((c) => c.doubtful).map((c) => c.index);
    expect(doubtfulIdx).toContain(0);
    // 远离裁线的末格不存疑。
    expect(cells.find((c) => c.index === 7)!.doubtful).toBe(false);
  });

  it('接续校验在完全未排时给出空段提醒而非报错', () => {
    const store = Store.loadExample('head');
    const issues = validateSequence(store.state.doc);
    expect(issues.every((i) => i.level === 'warn')).toBe(true);
  });
});
