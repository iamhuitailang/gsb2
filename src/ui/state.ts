import type { DocTree, Visibility } from '../a11y/types';
import { createSampleTree } from '../a11y/sample';
import { evaluateVisibility } from '../a11y/visibility';
import { diagnoseNames, resolveAllNames, type NameIssue, type ResolvedName } from '../a11y/name';
import { moveNode, removeNode } from '../a11y/tree';
import { takeSnapshot, type ListSnapshot } from '../a11y/snapshot';

type Listener = () => void;

let idSeq = 0;
export function nextId(prefix = 'node'): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}`;
}

export class Store {
  tree: DocTree = createSampleTree();
  selectedId: string | null = 'figure-button';
  snapshots: ListSnapshot[] = [];
  /** 对比模式选中的两个快照下标 */
  compareA: number | null = null;
  compareB: number | null = null;

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  // ---- 派生数据（每次渲染重算，数据量是演示级别） ----
  get visibility() {
    return evaluateVisibility(this.tree);
  }
  get names(): Map<string, ResolvedName> {
    return resolveAllNames(this.tree);
  }
  get issues(): NameIssue[] {
    return diagnoseNames(this.tree);
  }
  get selected() {
    return this.flat.find((f) => f.node.id === this.selectedId) ?? null;
  }
  get flat() {
    const out: { node: DocTree[number]; parentId: string | null; depth: number }[] = [];
    const walk = (nodes: DocTree, parentId: string | null, depth: number) => {
      for (const node of nodes) {
        out.push({ node, parentId, depth });
        walk(node.children, node.id, depth + 1);
      }
    };
    walk(this.tree, null, 0);
    return out;
  }

  select(id: string): void {
    this.selectedId = id;
    this.emit();
  }

  setVisibility(id: string, visibility: Visibility): void {
    this.mutateNode(id, (n) => {
      n.visibility = visibility;
    });
  }

  setText(id: string, text: string): void {
    this.mutateNode(id, (n) => {
      n.text = text;
    });
  }

  setTitle(id: string, title: string): void {
    this.mutateNode(id, (n) => {
      n.title = title;
    });
  }

  addRef(ownerId: string, sourceId: string): void {
    this.mutateNode(ownerId, (n) => {
      if (!n.nameRefs.includes(sourceId)) n.nameRefs.push(sourceId);
    });
  }

  removeRefAt(ownerId: string, index: number): void {
    this.mutateNode(ownerId, (n) => {
      n.nameRefs.splice(index, 1);
    });
  }

  moveRef(ownerId: string, index: number, direction: -1 | 1): void {
    this.mutateNode(ownerId, (n) => {
      const target = index + direction;
      if (target < 0 || target >= n.nameRefs.length) return;
      [n.nameRefs[index], n.nameRefs[target]] = [n.nameRefs[target], n.nameRefs[index]];
    });
  }

  move(sourceId: string, targetId: string, position: 'before' | 'after' | 'child'): void {
    const result = moveNode(this.tree, sourceId, targetId, position);
    if (result.moved) {
      this.tree = result.tree;
      this.emit();
    }
  }

  /** 真正删除；返回新产生的问题（主要是失效引用），调用方可强调「受影响的标记」 */
  delete(id: string): NameIssue[] {
    const signature = (i: NameIssue): string => `${i.kind}|${i.ownerId}|${i.targetId ?? ''}|${i.refIndex}`;
    const before = new Set(this.issues.map(signature));
    this.tree = removeNode(this.tree, id);
    if (this.selectedId === id) this.selectedId = null;
    this.emit();
    return this.issues.filter((i) => !before.has(signature(i)));
  }

  addChild(parentId: string | null): void {
    const node: DocTree[number] = {
      id: nextId(),
      title: '新块',
      text: '新块文字',
      visibility: 'normal',
      nameRefs: [],
      children: [],
    };
    if (parentId === null) {
      this.tree.push(node);
    } else {
      this.mutateNode(parentId, (n) => n.children.push(node));
      return;
    }
    this.selectedId = node.id;
    this.emit();
  }

  snapshot(label: string): ListSnapshot {
    const snap = takeSnapshot(this.tree, label);
    this.snapshots.push(snap);
    this.emit();
    return snap;
  }

  removeSnapshot(index: number): void {
    this.snapshots.splice(index, 1);
    if (this.compareA === index || this.compareB === index) {
      this.compareA = null;
      this.compareB = null;
    }
    this.emit();
  }

  reset(): void {
    this.tree = createSampleTree();
    this.selectedId = 'figure-button';
    this.snapshots = [];
    this.compareA = null;
    this.compareB = null;
    this.emit();
  }

  private mutateNode(id: string, fn: (node: DocTree[number]) => void): void {
    const walk = (nodes: DocTree): boolean => {
      for (const node of nodes) {
        if (node.id === id) {
          fn(node);
          return true;
        }
        if (walk(node.children)) return true;
      }
      return false;
    };
    walk(this.tree);
    this.emit();
  }
}
