import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/ui/state';
import { diffLists, takeSnapshot } from '../src/a11y/snapshot';

describe('Store 端到端流程', () => {
  it('拖动被引用块后引用不断；删除来源后才报失效并能跳回修复', () => {
    const store = new Store();

    // 初始：分享图标借用目录里的远处文字
    expect(store.names.get('share-icon')!.spoken).toBe('更新于本周二');

    // 把 toc-note 拖进介绍区当子项 —— 引用按 id 继续生效
    store.move('toc-note', 'intro', 'child');
    expect(store.issues.filter((i) => i.kind === 'dangling')).toHaveLength(0);
    expect(store.names.get('share-icon')!.spoken).toBe('更新于本周二');

    // 真正删除来源 —— 此时才列出受影响标记
    const fresh = store.delete('toc-note');
    const dangling = fresh.filter((i) => i.kind === 'dangling');
    expect(dangling.map((i) => i.ownerId).sort()).toEqual(['share-icon', 'toc-multi']);

    // 跳回受影响标记修复：选中 share-icon，移除失效引用后问题消失
    store.select('share-icon');
    expect(store.selected?.node.id).toBe('share-icon');
    const idx = store.selected!.node.nameRefs.indexOf('toc-note');
    store.removeRefAt('share-icon', idx);
    expect(store.issues.filter((i) => i.ownerId === 'share-icon')).toHaveLength(0);
  });

  it('快照对比能读出移动与朗读名变化', () => {
    const store = new Store();
    const before = takeSnapshot(store.tree, '前');
    store.snapshot('前');
    store.move('figure-btn-desc', 'toc', 'child');
    store.snapshot('后');
    expect(store.snapshots).toHaveLength(2);

    const after = takeSnapshot(store.tree, '后');
    const rows = diffLists(before.reading, after.reading);
    expect(rows.find((r) => r.id === 'figure-btn-desc')?.status).toBe('moved');
    // 按钮朗读名不受来源移动影响
    expect(store.names.get('figure-button')!.spoken).toBe('查看大图');
  });

  it('订阅者在每次变更后收到通知', () => {
    const store = new Store();
    const fn = vi.fn();
    store.subscribe(fn);
    store.setVisibility('intro', 'hidden');
    store.setText('intro', '改过的文字');
    expect(fn).toHaveBeenCalledTimes(2);
    expect(store.visibility.get('old-note')?.hiddenBy?.id).toBe('intro-hidden-wrap');
  });

  it('重置示例恢复全部初始节点与快照', () => {
    const store = new Store();
    store.snapshot('临时');
    store.delete('toc-note');
    expect(store.snapshots).toHaveLength(1);
    store.reset();
    expect(store.snapshots).toHaveLength(0);
    expect(store.names.get('share-icon')!.spoken).toBe('更新于本周二');
  });
});
