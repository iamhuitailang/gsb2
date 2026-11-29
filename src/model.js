import { clustersOf, clusterOffsets, isWhitespace } from './segment.js';

// 编辑模型:文本 + 以"字组下标"表示的光标/选区 + 撤销栈。
// 所有移动、删除、替换都按字组边界进行,保住基本符号与组合标记的关系。
export class EditorModel {
  constructor(text = '') {
    this.text = text;
    this.anchor = 0; // 选区固定端(字组下标)
    this.head = 0;   // 光标端(字组下标)
    this.undoStack = [];
    this.redoStack = [];
  }

  get clusters() {
    return clustersOf(this.text);
  }

  get selStart() {
    return Math.min(this.anchor, this.head);
  }

  get selEnd() {
    return Math.max(this.anchor, this.head);
  }

  hasSelection() {
    return this.anchor !== this.head;
  }

  _state() {
    return { text: this.text, anchor: this.anchor, head: this.head };
  }

  _restore(s) {
    this.text = s.text;
    this.anchor = s.anchor;
    this.head = s.head;
  }

  _snapshot() {
    this.undoStack.push(this._state());
    this.redoStack.length = 0;
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(this._state());
    this._restore(this.undoStack.pop());
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this._state());
    this._restore(this.redoStack.pop());
    return true;
  }

  // 删除选区(不快照,调用方负责)
  _deleteSelectionRaw() {
    if (!this.hasSelection()) return;
    const offsets = clusterOffsets(this.clusters);
    this.text = this.text.slice(0, offsets[this.selStart]) + this.text.slice(offsets[this.selEnd]);
    this.head = this.anchor = this.selStart;
  }

  // 插入文本:有选区时先替换选区;光标落到插入内容之后(按字组对齐)
  insertText(str) {
    if (!str) return;
    this._snapshot();
    this._deleteSelectionRaw();
    const offsets = clusterOffsets(this.clusters);
    const at = offsets[this.head];
    this.text = this.text.slice(0, at) + str + this.text.slice(at);
    this.head = this.anchor = clustersOf(this.text.slice(0, at + str.length)).length;
  }

  // 把组合标记附加到光标前的字组上
  attachMark(mark) {
    const clusters = this.clusters;
    const i = this.head - 1;
    if (i < 0) return { ok: false, reason: '光标前没有符号' };
    if (isWhitespace(clusters[i])) return { ok: false, reason: '光标前是空格,无法附加' };
    if (clusters[i].includes(mark)) return { ok: false, reason: '该字组已有此标记' };
    this._snapshot();
    const offsets = clusterOffsets(clusters);
    const at = offsets[i] + clusters[i].length;
    this.text = this.text.slice(0, at) + mark + this.text.slice(at);
    this.anchor = this.head; // 光标仍在该字组之后
    return { ok: true };
  }

  backspace() {
    if (this.hasSelection()) {
      this._snapshot();
      this._deleteSelectionRaw();
      return;
    }
    if (this.head === 0) return;
    this._snapshot();
    const offsets = clusterOffsets(this.clusters);
    this.text = this.text.slice(0, offsets[this.head - 1]) + this.text.slice(offsets[this.head]);
    this.head = this.anchor = this.head - 1;
  }

  deleteForward() {
    if (this.hasSelection()) {
      this._snapshot();
      this._deleteSelectionRaw();
      return;
    }
    const clusters = this.clusters;
    if (this.head >= clusters.length) return;
    this._snapshot();
    const offsets = clusterOffsets(clusters);
    this.text = this.text.slice(0, offsets[this.head]) + this.text.slice(offsets[this.head + 1]);
    this.anchor = this.head;
  }

  // dir: -1 左 / +1 右;extend: 是否扩展选区
  move(dir, extend = false) {
    const n = this.clusters.length;
    let h;
    if (!extend && this.hasSelection()) {
      h = dir < 0 ? this.selStart : this.selEnd; // 收起选区到对应端
    } else {
      h = Math.min(n, Math.max(0, this.head + dir));
    }
    this.head = h;
    if (!extend) this.anchor = h;
  }

  moveHome(extend = false) {
    this.head = 0;
    if (!extend) this.anchor = 0;
  }

  moveEnd(extend = false) {
    this.head = this.clusters.length;
    if (!extend) this.anchor = this.head;
  }

  selectAll() {
    this.anchor = 0;
    this.head = this.clusters.length;
  }

  // 批量预览:列出选区内每个字组能否加该标记
  previewBatch(mark) {
    const clusters = this.clusters;
    const items = [];
    for (let i = this.selStart; i < this.selEnd; i++) {
      const c = clusters[i];
      let ok = true, reason = '';
      if (isWhitespace(c)) { ok = false; reason = '空格,跳过'; }
      else if (c.includes(mark)) { ok = false; reason = '已有该标记,跳过'; }
      items.push({ index: i, cluster: c, ok, reason });
    }
    return items;
  }

  // 批量应用:一次快照 => 撤销一次即恢复原文和选区
  applyBatch(mark) {
    const targets = this.previewBatch(mark).filter((it) => it.ok);
    if (!targets.length) return 0;
    this._snapshot();
    const clusters = this.clusters.slice();
    for (const it of targets) clusters[it.index] += mark;
    this.text = clusters.join('');
    // 只在字组内追加,字组数量不变,anchor/head 依然有效 => 选区保留
    return targets.length;
  }

  exportJSON() {
    return JSON.stringify({ app: 'ipa-trainer', version: 1, text: this.text }, null, 2);
  }

  importJSON(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data || typeof data.text !== 'string') throw new Error('导入数据缺少 text 字段');
    this._snapshot();
    this.text = data.text;
    this.head = this.anchor = this.clusters.length;
    return this.verify();
  }

  // 校验:字组拼接应还原可见文本
  verify() {
    const clusters = this.clusters;
    return {
      clusterCount: clusters.length,
      joinsBack: clusters.join('') === this.text,
      nfcStable: this.text.normalize('NFC') === this.text,
    };
  }
}
