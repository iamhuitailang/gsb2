/**
 * 文档状态仓库：所有修改走命令对象，支持撤销/重做。
 * 裁切以"组"为单位入栈，整组可一次撤销；变换与接续编辑同样可撤销。
 *
 * 命令采用「前/后快照对」：apply 与 undo 都是整体替换后重建几何，
 * 重建时通过格子签名继承碎片 id 与桌面变换，因此撤销整组裁线后，
 * 未受影响的碎片仍保持原来的位置与翻转状态。
 */
import { Seg } from '../geometry/primitives';
import { subdivide } from '../geometry/subdivision';
import { validateCuts } from './cuts';
import { exampleHeadLine, exampleYJunction } from './examples';
import { rebuildFragments } from './fragments';
import {
  Fragment,
  PaperDocument,
  SequenceEntry,
  Transform,
} from './types';

interface Command {
  label: string;
  before: PaperDocument;
  after: PaperDocument;
}

export interface StoreSnapshot {
  doc: PaperDocument;
  selectedFragmentId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
}

type Listener = (snap: StoreSnapshot) => void;

const clone = (d: PaperDocument): PaperDocument => JSON.parse(JSON.stringify(d)) as PaperDocument;

export class Store {
  private doc: PaperDocument;
  private idCounter = { next: 1 };
  private groupCounter = 1;
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private listeners = new Set<Listener>();
  selectedFragmentId: string | null = null;

  constructor(doc: PaperDocument) {
    this.doc = doc;
    this.rebuild(undefined);
  }

  static loadExample(kind: 'y' | 'head'): Store {
    const doc = kind === 'y' ? exampleYJunction() : exampleHeadLine();
    return new Store(doc);
  }

  get state(): StoreSnapshot {
    return {
      doc: this.doc,
      selectedFragmentId: this.selectedFragmentId,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack.at(-1)?.label ?? null,
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.state;
    this.listeners.forEach((fn) => fn(snap));
  }

  /** 重算碎片；old 提供 id/变换继承。 */
  private rebuild(old: Fragment[] | undefined): void {
    const allCuts = this.doc.cutGroups.flatMap((g) => g.segments);
    const sub = subdivide(this.doc.paper, allCuts);
    this.doc.fragments = rebuildFragments(this.doc, sub, old, this.idCounter);
    const liveIds = new Set(this.doc.fragments.map((f) => f.id));
    this.doc.sequence = this.doc.sequence.filter((e) => liveIds.has(e.fragmentId));
    if (this.selectedFragmentId && !liveIds.has(this.selectedFragmentId)) {
      this.selectedFragmentId = null;
    }
  }

  /**
   * 在 doc 副本上执行修改，作为一条命令入栈。
   * - 裁切类（rebuildGeometry=true）：mutate 改裁线后，用旧碎片做身份继承重算，
   *   未受影响碎片的 id 与桌面变换通过签名/质心匹配保留；
   * - 变换/接续类（false）：几何不变，跳过重算，修改直接落在克隆对象上。
   */
  private commit(
    label: string,
    mutate: (d: PaperDocument) => void,
    rebuildGeometry = false,
  ): void {
    const before = clone(this.doc);
    const working = clone(this.doc);
    mutate(working);
    this.doc = working;
    if (rebuildGeometry) this.rebuild(before.fragments);
    this.undoStack.push({ label, before, after: clone(this.doc) });
    this.redoStack = [];
    this.emit();
  }

  private restore(snap: PaperDocument): void {
    // 快照里已含当时重建好的碎片（含 id 与桌面变换），直接作为身份继承来源，
    // 再按当前裁线重算一遍几何，保证多边形与格子结果一致。
    const identitySource = snap.fragments;
    this.doc = clone(snap);
    this.rebuild(identitySource);
  }

  undo(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    this.restore(cmd.before);
    this.redoStack.push(cmd);
    this.emit();
  }

  redo(): void {
    const cmd = this.redoStack.pop();
    if (!cmd) return;
    this.restore(cmd.after);
    this.undoStack.push(cmd);
    this.emit();
  }

  /**
   * 新增一组裁线（纸样视图或再裁）。校验失败返回错误信息；
   * 成功返回裁切前后的碎片数，便于上层判断这条线是否真的切开了新面。
   */
  addCutGroup(
    label: string,
    segments: Seg[],
  ): { errors: string[] } | { facesBefore: number; facesAfter: number } {
    const existing = this.doc.cutGroups.flatMap((g) => g.segments);
    const validation = validateCuts(this.doc.paper, existing, segments);
    if (!validation.ok) return { errors: validation.errors };

    const facesBefore = this.doc.fragments.length;
    const group = { id: `G${this.groupCounter++}`, label, segments: segments.map((s) => ({ ...s })) };
    this.commit(
      `裁切：${label}`,
      (d) => {
        d.cutGroups.push(group);
      },
      true,
    );
    return { facesBefore, facesAfter: this.doc.fragments.length };
  }

  /** 删除一整组裁线（显式入口，同样进入撤销栈）。 */
  removeCutGroup(groupId: string): void {
    const target = this.doc.cutGroups.find((g) => g.id === groupId);
    if (!target) return;
    this.commit(
      `移除裁线组：${target.label}`,
      (d) => {
        d.cutGroups = d.cutGroups.filter((g) => g.id !== groupId);
      },
      true,
    );
  }

  select(id: string | null): void {
    this.selectedFragmentId = id;
    this.emit();
  }

  /** 平移碎片（拖动结束时一次性提交）。 */
  moveFragment(id: string, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    this.commit(`移动 ${id}`, (d) => {
      const f = d.fragments.find((x) => x.id === id);
      if (f) {
        f.transform.dx += dx;
        f.transform.dy += dy;
      }
    });
  }

  /** 直接设定变换（翻转按钮用）。 */
  setFragmentTransform(id: string, transform: Transform): void {
    this.commit(`变换 ${id}`, (d) => {
      const f = d.fragments.find((x) => x.id === id);
      if (f) f.transform = { ...transform };
    });
  }

  /**
   * 接续顺序：追加一条。
   * 同一段内按段内编号（ordinal）插入到正确位置，保证链默认就是阅读顺序；
   * 用户仍可用上移/下移手工调整，顺序校验会拦下颠倒的排列。
   */
  appendSequence(entry: SequenceEntry): void {
    this.commit('加入接续', (d) => {
      let insertAt = d.sequence.length;
      for (let i = 0; i < d.sequence.length; i++) {
        const cur = d.sequence[i];
        if (cur.segmentId === entry.segmentId && cur.ordinal > entry.ordinal) {
          insertAt = i;
          break;
        }
      }
      d.sequence.splice(insertAt, 0, { ...entry });
    });
  }

  /** 接续顺序：删除指定位置。 */
  removeSequenceAt(index: number): void {
    this.commit('移除接续', (d) => {
      d.sequence = d.sequence.filter((_, i) => i !== index);
    });
  }

  /** 接续顺序：上移/下移。 */
  moveSequence(index: number, dir: -1 | 1): void {
    this.commit('调整接续顺序', (d) => {
      const target = index + dir;
      if (target < 0 || target >= d.sequence.length) return;
      [d.sequence[index], d.sequence[target]] = [d.sequence[target], d.sequence[index]];
    });
  }

  clearSequence(segmentId: string): void {
    this.commit('清空接续', (d) => {
      d.sequence = d.sequence.filter((e) => e.segmentId !== segmentId);
    });
  }
}
