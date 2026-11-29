/* 持久化与跨标签页同步：所有视图共享同一份发言台状态 */
(function () {
  'use strict';

  var R = window.PodiumReducer;
  var STORAGE_KEY = 'podium.state.v1';
  var PREF_KEY = 'podium.pref.v1';

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return R.initialState();
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.queue) || typeof parsed.seq !== 'number') {
        console.warn('发现无法识别的旧数据，已重新初始化');
        return R.initialState();
      }
      // 重排草稿未应用不应影响实际顺序；重载后保留草稿可继续调整
      return parsed;
    } catch (e) {
      console.warn('读取存档失败，已重新初始化', e);
      return R.initialState();
    }
  }

  function save(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('写入存档失败', e);
    }
  }

  function loadPref() {
    try {
      return JSON.parse(localStorage.getItem(PREF_KEY)) || { view: 'home' };
    } catch (e) {
      return { view: 'home' };
    }
  }

  function savePref(pref) {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(pref));
    } catch (e) {
      /* 忽略偏好写入失败 */
    }
  }

  var state = load();
  var listeners = [];

  // BroadcastChannel：同浏览器多个标签页即时同步；不支持的浏览器退化为 storage 事件
  var channel = null;
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('podium-sync');
    channel.onmessage = function (ev) {
      if (ev.data && ev.data.type === 'state-updated') handleExternal(ev.data.seq);
    };
  }
  window.addEventListener('storage', function (ev) {
    if (ev.key === STORAGE_KEY) handleExternal(null);
  });

  function handleExternal(seq) {
    var fresh = load();
    if (fresh.seq !== state.seq || seq === null) {
      state = fresh;
      listeners.forEach(function (fn) {
        fn(state, { external: true });
      });
    }
  }

  window.PodiumStore = {
    getState: function () {
      return state;
    },
    dispatch: function (action) {
      state = R.reducer(state, action);
      save(state); // 每次 dispatch（含被拦截的操作）都落盘，重载可继续原进度
      if (channel) channel.postMessage({ type: 'state-updated', seq: state.seq });
      listeners.forEach(function (fn) {
        fn(state, { external: false });
      });
      return state;
    },
    subscribe: function (fn) {
      listeners.push(fn);
      return function () {
        listeners = listeners.filter(function (f) {
          return f !== fn;
        });
      };
    },
    loadPref: loadPref,
    savePref: savePref,
    STORAGE_KEY: STORAGE_KEY,
  };
})();
