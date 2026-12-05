/**
 * store.js — 应用状态与撤销栈。
 *
 * 关键设计：编辑意图（keepWithNext 开关、强制分页）全部按块 ID 存储，
 * 不与任何具体纸张/页码耦合，因此切换纸张尺寸后意图仍可复用；
 * 无法定位的意图由布局引擎诊断为 break-stale / 冲突。
 */

const MAX_HISTORY = 50;

export class Store {
  constructor(initial) {
    this.state = structuredClone(initial);
    this.undoStack = [];
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(meta = {}) {
    for (const fn of this.listeners) fn(this.state, meta);
  }

  snapshot() {
    return structuredClone(this.state);
  }

  /** 记录撤销点并执行一次变更 */
  commit(label, mutator) {
    const before = this.snapshot();
    mutator(this.state);
    this.undoStack.push({ label, before });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.emit({ label });
  }

  undo() {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.state = entry.before;
    this.emit({ label: `撤销：${entry.label}`, undo: true });
    return entry.label;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  // ---- 编辑意图操作 ----

  toggleKeep(blockId) {
    this.commit(`切换「与下段同页」`, (s) => {
      const b = s.blocks.find((x) => x.id === blockId);
      if (b) b.keepWithNext = !b.keepWithNext;
    });
  }

  addBreak(afterBlockId) {
    this.commit(`在「${afterBlockId}」后强制分页`, (s) => {
      if (!s.manualBreaks.some((br) => br.afterBlockId === afterBlockId)) {
        s.manualBreaks.push({
          id: `br-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          afterBlockId,
          createdAt: Date.now(),
        });
      }
    });
  }

  removeBreak(afterBlockId) {
    this.commit(`撤销「${afterBlockId}」后的强制分页`, (s) => {
      s.manualBreaks = s.manualBreaks.filter((br) => br.afterBlockId !== afterBlockId);
    });
  }

  setGeometry(patch) {
    // 几何调整整体作为一个撤销点
    this.commit('调整纸张或页边距', (s) => {
      Object.assign(s.geometry, patch);
    });
  }

  replaceAll(state, label = '载入状态') {
    this.commit(label, (s) => {
      const next = structuredClone(state);
      s.blocks = next.blocks;
      s.manualBreaks = next.manualBreaks;
      if (next.geometry) s.geometry = next.geometry;
    });
  }
}
