/*
 * virtual-list.js —— 可变行高虚拟列表
 *
 * 设计要点：
 * 1. 只渲染视口附近（含 overscan）的行，上万行时 DOM 节点数保持在几十条。
 * 2. 行高不固定：每条行高在首次渲染后由 ResizeObserver 实测并缓存；
 *    未渲染的行使用估算高度，滚到附近时再修正。
 * 3. 锚点保持：任何引起上方位移的变化（行高变化、插入、折叠、筛选）
 *    都先抓住“当前视口里最靠上的可见行 + 它距视口顶的偏移”，
 *    重建位置表后把该行放回原位 —— 视线停在同一条记录上。
 * 4. 锚点行被移走时，按原始全局序号 rank 找最接近的有效行。
 */
(function () {
  'use strict';

  class VirtualList {
    /**
     * @param {object} opts
     * @param {HTMLElement} opts.viewport 滚动容器
     * @param {HTMLElement} opts.layer 绝对定位行的占位层
     * @param {(row: object, el: HTMLElement) => void} opts.renderRow 行内容渲染（元素复用时会再次调用）
     * @param {(row: object, ev: Event) => void} [opts.onRowActivate] 点击行
     * @param {() => void} [opts.onVisibleChange] 可见区变化（用于统计栏）
     */
    constructor(opts) {
      this.viewport = opts.viewport;
      this.layer = opts.layer;
      this.renderRow = opts.renderRow;
      this.applyState = opts.applyState || (() => {});
      this.onRowActivate = opts.onRowActivate || (() => {});
      this.onVisibleChange = opts.onVisibleChange || (() => {});
      this.estH = opts.estimatedRowHeight || 44;
      this.overscan = opts.overscan != null ? opts.overscan : 6;

      this.rows = [];
      this.keyIndex = new Map();
      this.heights = new Map();      // key -> 实测高度（跨筛选/重建保留，同一身份复用）
      this.tops = new Float64Array(0);
      this.totalHeight = 0;
      this.rowEls = new Map();       // key -> 元素
      this.rafPending = false;
      this.roPending = new Map();    // ResizeObserver 本轮收集到的高度
      this.roQueued = false;

      this.ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const el = entry.target;
          if (el.dataset && el.dataset.key) {
            this.roPending.set(el.dataset.key, el.offsetHeight);
          }
        }
        this._scheduleROFlush();
      });
      this.viewportRO = new ResizeObserver(() => this._scheduleRender());
      this.viewportRO.observe(this.viewport);

      this._onScroll = this._onScroll.bind(this);
      this._render = this._render.bind(this);
      this._roFlush = this._roFlush.bind(this);
      this.viewport.addEventListener('scroll', this._onScroll, { passive: true });
      this.viewport.addEventListener('click', this._onClick.bind(this));
    }

    /* ---------------- 数据与位置表 ---------------- */

    /**
     * 更换行集合（筛选 / 排序 / 展开折叠后调用）。
     * @param {Array<{key:string, rank:number}>} rows
     * @param {object|null} anchor getAnchor() 的返回值；为空则保持当前滚动像素
     * @returns {{restored:boolean, nearest:string|null}} 锚点是否原样恢复，或最近邻 key
     */
    setRows(rows, anchor) {
      const fallbackAnchor = anchor || this.getAnchor();
      this.rows = rows;
      this.keyIndex = new Map();
      for (let i = 0; i < rows.length; i++) this.keyIndex.set(rows[i].key, i);
      this._rebuildOffsets();

      // 移除已不存在的行元素，其余复用（由 renderRow 刷新内容）
      for (const [key, el] of Array.from(this.rowEls)) {
        if (!this.keyIndex.has(key)) {
          this.ro.unobserve(el);
          el.remove();
          this.rowEls.delete(key);
        }
      }
      this._render();
      for (const [key, el] of this.rowEls) {
        this.renderRow(this.rows[this.keyIndex.get(key)], el);
      }

      let nearest = null;
      if (fallbackAnchor) {
        nearest = this.restoreAnchor(fallbackAnchor);
      }
      this.onVisibleChange();
      return { restored: nearest === null && !!fallbackAnchor, nearest };
    }

    /** 重新计算所有行的 top 与总高度 */
    _rebuildOffsets() {
      const n = this.rows.length;
      this.tops = new Float64Array(n);
      let y = 0;
      for (let i = 0; i < n; i++) {
        this.tops[i] = y;
        y += this.heights.get(this.rows[i].key) || this.estH;
      }
      this.totalHeight = y;
      this.layer.style.height = y + 'px';
    }

    /** 二分：返回覆盖纵坐标 y 的行下标 */
    findIndexAt(y) {
      const n = this.rows.length;
      if (n === 0) return -1;
      if (y <= 0) return 0;
      if (y >= this.totalHeight) return n - 1;
      let lo = 0, hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.tops[mid] <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }

    _heightAt(i) {
      return this.heights.get(this.rows[i].key) || this.estH;
    }

    /* ---------------- 锚点 ---------------- */

    /**
     * 抓住当前视口最靠上的可见行作为锚点。
     * @returns {{key:string, rank:number, offset:number, index:number}|null}
     */
    getAnchor() {
      if (this.rows.length === 0) return null;
      const scrollTop = this.viewport.scrollTop;
      const index = this.findIndexAt(scrollTop);
      return {
        key: this.rows[index].key,
        rank: this.rows[index].rank,
        index,
        offset: scrollTop - this.tops[index],
      };
    }

    /**
     * 按锚点恢复滚动位置。锚点 key 还在 → 原行原偏移；
     * 不在了 → 按 rank 找最接近的有效行，返回其 key。
     * @returns {string|null} 走了最近邻兜底时返回 nearest key，否则 null
     */
    restoreAnchor(anchor) {
      if (!anchor || this.rows.length === 0) return null;
      let idx = this.keyIndex.has(anchor.key) ? this.keyIndex.get(anchor.key) : -1;
      let nearest = null;
      if (idx === -1) {
        idx = this._nearestIndexByRank(anchor.rank);
        nearest = this.rows[idx].key;
      }
      const maxTop = Math.max(0, this.totalHeight - this.viewport.clientHeight);
      this.viewport.scrollTop = Math.min(
        maxTop,
        Math.max(0, this.tops[idx] + anchor.offset)
      );
      this._scheduleRender();
      return nearest;
    }

    /** rank 最接近的行下标（行集合通常已被筛选到万级以内，线性扫描足够） */
    _nearestIndexByRank(rank) {
      let best = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < this.rows.length; i++) {
        const diff = Math.abs(this.rows[i].rank - rank);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = i;
        }
      }
      return best;
    }

    /* ---------------- 渲染 ---------------- */

    _onScroll() {
      this._scheduleRender();
      this.onVisibleChange();
    }

    _scheduleRender() {
      if (this.rafPending) return;
      this.rafPending = true;
      requestAnimationFrame(this._render);
    }

    _render() {
      this.rafPending = false;
      const n = this.rows.length;
      if (n === 0) {
        for (const [, el] of this.rowEls) {
          this.ro.unobserve(el);
          el.remove();
        }
        this.rowEls.clear();
        this.onVisibleChange();
        return;
      }

      const scrollTop = this.viewport.scrollTop;
      const viewH = this.viewport.clientHeight;
      const first = Math.max(0, this.findIndexAt(scrollTop) - this.overscan);
      const lastIdx = this.findIndexAt(scrollTop + viewH);
      const last = Math.min(n - 1, lastIdx + this.overscan);
      const wanted = new Set();

      for (let i = first; i <= last; i++) {
        const row = this.rows[i];
        wanted.add(row.key);
        let el = this.rowEls.get(row.key);
        if (!el) {
          el = document.createElement('div');
          el.className = 'row ' + row.kind;
          el.dataset.key = row.key;
          this.layer.appendChild(el);
          this.ro.observe(el);
          this.rowEls.set(row.key, el);
          this.renderRow(row, el);
        }
        el.style.top = this.tops[i] + 'px';
        el.style.minHeight = (this.heights.get(row.key) || this.estH) + 'px';
      }

      for (const [key, el] of Array.from(this.rowEls)) {
        if (!wanted.has(key)) {
          this.ro.unobserve(el);
          el.remove();
          this.rowEls.delete(key);
        }
      }
      this.onVisibleChange();
    }

    /* ---------------- 行高实测 / 强制修改 ---------------- */

    _scheduleROFlush() {
      if (this.roQueued) return;
      this.roQueued = true;
      requestAnimationFrame(this._roFlush);
    }

    /** 一帧内批量消化 ResizeObserver 的结果，只重建一次位置表、恢复一次锚点 */
    _roFlush() {
      this.roQueued = false;
      const pending = this.roPending;
      this.roPending = new Map();
      if (pending.size === 0) return;

      let changed = false;
      for (const [key, h] of pending) {
        if (h > 0 && this.heights.get(key) !== h) {
          this.heights.set(key, h);
          changed = true;
        }
      }
      if (!changed) return;
      const anchor = this.getAnchor();
      this._rebuildOffsets();
      this._render();
      this.restoreAnchor(anchor);
      this.onVisibleChange();
    }

    /**
     * 强制设定一条（或一组）行的高度 —— 重放脚本用它模拟“备注导致行变高”，
     * 包括尚未渲染、ResizeObserver 收不到的行。
     */
    applyHeightChanges(changes) {
      let changed = false;
      for (const [key, h] of Object.entries(changes)) {
        if (h > 0 && this.heights.get(key) !== h) {
          this.heights.set(key, h);
          changed = true;
        }
      }
      if (!changed) return;
      const anchor = this.getAnchor();
      this._rebuildOffsets();
      // 同步已渲染元素的最小高度，避免等下一帧 RO
      for (const [key, h] of Object.entries(changes)) {
        const el = this.rowEls.get(key);
        if (el) el.style.minHeight = h + 'px';
      }
      this._render();
      this.restoreAnchor(anchor);
      this.onVisibleChange();
    }

    /* ---------------- 滚动与查询 ---------------- */

    /**
     * 把指定行滚入可见区。
     * @param {string} key
     * @param {'nearest'|'top'|'center'} mode
     */
    scrollToKey(key, mode) {
      const idx = this.keyIndex.get(key);
      if (idx == null) return false;
      const top = this.tops[idx];
      const h = this._heightAt(idx);
      const viewH = this.viewport.clientHeight;
      const cur = this.viewport.scrollTop;
      let target = cur;
      if (mode === 'top') {
        target = top;
      } else if (mode === 'center') {
        target = top - (viewH - h) / 2;
      } else if (top < cur) {
        target = top;
      } else if (top + h > cur + viewH) {
        target = top + h - viewH;
      }
      const maxTop = Math.max(0, this.totalHeight - viewH);
      this.viewport.scrollTop = Math.min(maxTop, Math.max(0, target));
      this._scheduleRender();
      return true;
    }

    /** 行是否至少有一部分在视口内 */
    isKeyVisible(key) {
      const idx = this.keyIndex.get(key);
      if (idx == null) return false;
      const top = this.tops[idx];
      const bottom = top + this._heightAt(idx);
      const cur = this.viewport.scrollTop;
      return bottom > cur && top < cur + this.viewport.clientHeight;
    }

    /** 当前可见区快照（重放核对用） */
    getVisibleSnapshot() {
      if (this.rows.length === 0) {
        return { firstIndex: -1, visibleCount: 0, firstKey: null, rendered: this.rowEls.size };
      }
      const scrollTop = this.viewport.scrollTop;
      const firstIndex = this.findIndexAt(scrollTop);
      const lastIndex = this.findIndexAt(scrollTop + this.viewport.clientHeight);
      return {
        firstIndex,
        firstKey: this.rows[firstIndex].key,
        lastIndex,
        visibleCount: lastIndex - firstIndex + 1,
        rendered: this.rowEls.size,
        total: this.rows.length,
        scrollTop: Math.round(scrollTop),
      };
    }

    getRow(key) {
      const idx = this.keyIndex.get(key);
      return idx == null ? null : this.rows[idx];
    }

    /** 选中 / 焦点状态变化后，刷新所有已渲染行的样式（不重建 DOM） */
    applyStates() {
      for (const [key, el] of this.rowEls) {
        const idx = this.keyIndex.get(key);
        if (idx != null) this.applyState(this.rows[idx], el);
      }
    }

    /** rank 最接近的行 key，记录被筛选/删除时用于定位最近邻 */
    nearestKeyByRank(rank) {
      if (this.rows.length === 0) return null;
      return this.rows[this._nearestIndexByRank(rank)].key;
    }

    _onClick(ev) {
      const el = ev.target.closest('.row');
      if (!el || !this.rowEls.has(el.dataset.key)) return;
      const row = this.getRow(el.dataset.key);
      if (row) this.onRowActivate(row, ev);
    }

    destroy() {
      this.ro.disconnect();
      this.viewportRO.disconnect();
      this.viewport.removeEventListener('scroll', this._onScroll);
    }
  }

  window.VirtualList = VirtualList;
})();
