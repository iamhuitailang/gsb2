// 状态仓库:整状态快照的撤销/重做(每次快照覆盖三种屏宽的全部配置),
// 以及 localStorage 持久化。
import { cloneState, deserialize, serialize } from './core.js';

const STORAGE_KEY = 'wall-sample-grid:v1';
const HISTORY_LIMIT = 100;

export class Store {
  constructor(initial) {
    this.present = initial;
    this.past = [];
    this.future = [];
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this.present);
    this.persist();
  }

  /** 记录历史的变更入口。label 用于 toast 反馈。 */
  commit(label, mutator) {
    const prev = cloneState(this.present);
    const next = typeof mutator === 'function' ? mutator(this.present) : mutator;
    if (!next || next === this.present) return;
    this.past.push({ label, state: prev });
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
    this.present = next;
    this.emit();
  }

  /** 不进历史的临时变更(如切换选中、切换屏宽)。 */
  replace(state) {
    this.present = state;
    this.emit();
  }

  undo() {
    const entry = this.past.pop();
    if (!entry) return null;
    this.future.push({ label: entry.label, state: cloneState(this.present) });
    this.present = entry.state; // 快照本身就是完整三屏宽状态
    this.emit();
    return entry.label;
  }

  redo() {
    const entry = this.future.pop();
    if (!entry) return null;
    this.past.push({ label: entry.label, state: cloneState(this.present) });
    this.present = entry.state;
    this.emit();
    return entry.label;
  }

  canUndo() {
    return this.past.length > 0;
  }

  canRedo() {
    return this.future.length > 0;
  }

  historyLabels() {
    return {
      past: this.past.map((e) => e.label),
      future: this.future.map((e) => e.label),
    };
  }

  persist() {
    try {
      localStorage.setItem(STORAGE_KEY, serialize(this.present));
    } catch {
      /* 隐私模式等场景下静默降级 */
    }
  }

  static load(fallback) {
    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text) return fallback;
      return deserialize(text);
    } catch {
      return fallback;
    }
  }

  exportText() {
    return serialize(this.present);
  }

  importText(text) {
    return deserialize(text);
  }
}
