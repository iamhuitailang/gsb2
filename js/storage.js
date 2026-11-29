/** localStorage 持久化：审核状态与两栏视图状态都会在刷新后保留 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZRStorage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEY = 'zone-review-state-v1';

  return {
    load() {
      try {
        const raw = localStorage.getItem(KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !parsed.records) return null;
        return parsed;
      } catch (e) {
        console.warn('本地状态读取失败，将使用预置数据', e);
        return null;
      }
    },
    save(state) {
      try {
        localStorage.setItem(KEY, JSON.stringify(state));
        return true;
      } catch (e) {
        console.warn('本地状态写入失败', e);
        return false;
      }
    },
    clear() {
      localStorage.removeItem(KEY);
    },
  };
});
