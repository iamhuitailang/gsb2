/**
 * measure.js — 用与纸面正文区完全一致的宽度/样式测量每个块的高度。
 *
 * 测量宿主在屏幕外（visibility: hidden，仍占布局），块宽度锁定为
 * geometry.contentWidthPx，因此换行位置与真实页面一致。
 * 结果按 block.id + 内容指纹 + 宽度缓存，避免无谓重排。
 */

import { renderBlockInner } from './blocks.js';

export class MeasureEngine {
  constructor(host) {
    this.host = host;
    this.cache = new Map(); // key -> height
  }

  fingerprint(block) {
    return JSON.stringify([
      block.type, block.text, block.stem, block.options,
      block.caption, block.svg, block.level, block.label, block.answer,
    ]);
  }

  /**
   * @param blocks 文档块
   * @param contentWidthPx 正文区宽度
   * @param signal 调度取消信号
   * @param onProgress 可选进度回调
   */
  async measureAll(blocks, contentWidthPx, signal, onProgress) {
    this.host.style.width = `${contentWidthPx}px`;
    const heights = new Map();
    for (let i = 0; i < blocks.length; i += 1) {
      if (signal.cancelled) return null;
      const b = blocks[i];
      const key = `${b.id}|${contentWidthPx}|${this.fingerprint(b)}`;
      let h = this.cache.get(key);
      if (h == null) {
        const probe = document.createElement('div');
        probe.className = 'block measure-probe';
        probe.style.position = 'relative';
        probe.appendChild(renderBlockInner(b));
        this.host.appendChild(probe);
        h = probe.offsetHeight;
        this.host.removeChild(probe);
        this.cache.set(key, h);
        // 每测量一个块让一次主线程，保证长文档不卡输入
        await new Promise((r) => setTimeout(r, 0));
      }
      heights.set(b.id, h);
      onProgress?.((i + 1) / blocks.length);
      if (signal.cancelled) return null;
    }
    return heights;
  }

  clear() {
    this.cache.clear();
  }
}
