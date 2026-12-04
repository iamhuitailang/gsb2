import type { DocTree } from './types';
import { readingList, visibleList } from './visibility';
import { resolveAllNames } from './name';

export interface ListSnapshotEntry {
  id: string;
  title: string;
  spoken: string;
}

export interface ListSnapshot {
  label: string;
  createdAt: number;
  visual: ListSnapshotEntry[];
  reading: ListSnapshotEntry[];
}

export function takeSnapshot(tree: DocTree, label: string): ListSnapshot {
  const names = resolveAllNames(tree);
  const toEntry = (id: string, title: string): ListSnapshotEntry => ({
    id,
    title,
    spoken: names.get(id)?.spoken ?? title,
  });
  return {
    label,
    createdAt: Date.now(),
    visual: visibleList(tree).map((n) => toEntry(n.id, n.title)),
    reading: readingList(tree).map((n) => toEntry(n.id, n.title)),
  };
}

export type DiffStatus = 'added' | 'removed' | 'moved' | 'same';

export interface DiffRow {
  status: DiffStatus;
  id: string;
  title: string;
  before: string | null;
  after: string | null;
  beforeIndex: number | null;
  afterIndex: number | null;
}

/** 以 id 为锚对比两份清单，区分新增、删除、移动（朗读名变化也在 after 里体现） */
export function diffLists(before: ListSnapshotEntry[], after: ListSnapshotEntry[]): DiffRow[] {
  const beforeMap = new Map(before.map((e, i) => [e.id, { ...e, index: i }]));
  const afterMap = new Map(after.map((e, i) => [e.id, { ...e, index: i }]));
  const rows: DiffRow[] = [];

  for (const entry of after) {
    const old = beforeMap.get(entry.id);
    if (!old) {
      rows.push({ status: 'added', id: entry.id, title: entry.title, before: null, after: entry.spoken, beforeIndex: null, afterIndex: afterMap.get(entry.id)!.index });
    } else {
      const moved = old.index !== afterMap.get(entry.id)!.index;
      rows.push({
        status: moved ? 'moved' : 'same',
        id: entry.id,
        title: entry.title,
        before: old.spoken,
        after: entry.spoken,
        beforeIndex: old.index,
        afterIndex: afterMap.get(entry.id)!.index,
      });
    }
  }
  for (const entry of before) {
    if (!afterMap.has(entry.id)) {
      rows.push({ status: 'removed', id: entry.id, title: entry.title, before: entry.spoken, after: null, beforeIndex: beforeMap.get(entry.id)!.index, afterIndex: null });
    }
  }
  return rows;
}
