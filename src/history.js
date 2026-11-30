// 基于结构化深拷贝快照的撤销/重做。
// 快照包含完整文档（含 guideOverrides / elementExceptions / textOverrides /
// templateOverrides），因此撤销批量参考线改动时，例外配置随位置一起恢复（需求 4）。

export class History {
  constructor(limit = 100) {
    this.limit = limit;
    this.stack = [];
    this.index = -1;
  }

  /** 压入一个快照；撤销之后再产生新改动会丢弃 redo 分支 */
  push(snapshot) {
    if (this.index < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.index + 1);
    }
    this.stack.push(snapshot);
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }

  canUndo() {
    return this.index > 0;
  }

  canRedo() {
    return this.index < this.stack.length - 1;
  }

  /** 回退到上一个快照并返回其深拷贝；没有更早快照时返回 null */
  undo() {
    if (!this.canUndo()) return null;
    this.index -= 1;
    return structuredClone(this.stack[this.index]);
  }

  redo() {
    if (!this.canRedo()) return null;
    this.index += 1;
    return structuredClone(this.stack[this.index]);
  }

  size() {
    return this.stack.length;
  }
}

export function takeSnapshot(doc) {
  return structuredClone(doc);
}
