/* 撤销/重做栈: 保存配置快照(深拷贝), 上限 100 步。 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else root.History = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  class History {
    constructor(initial, cap = 100) {
      this.cap = cap;
      this.stack = [JSON.parse(JSON.stringify(initial))];
      this.index = 0;
    }
    push(state) {
      const next = JSON.parse(JSON.stringify(state));
      // 丢弃重做分支
      this.stack = this.stack.slice(0, this.index + 1);
      this.stack.push(next);
      if (this.stack.length > this.cap) this.stack.shift();
      this.index = this.stack.length - 1;
      return JSON.parse(JSON.stringify(next));
    }
    undo() {
      if (!this.canUndo()) return null;
      this.index--;
      return JSON.parse(JSON.stringify(this.stack[this.index]));
    }
    redo() {
      if (!this.canRedo()) return null;
      this.index++;
      return JSON.parse(JSON.stringify(this.stack[this.index]));
    }
    canUndo() { return this.index > 0; }
    canRedo() { return this.index < this.stack.length - 1; }
  }

  return { History };
});
