/* 入口：视图路由、DOM 渲染辅助、toast、变动记录弹窗、跨标签页重绘 */
(function () {
  'use strict';

  var R = window.PodiumReducer;
  var Store = window.PodiumStore;
  var app = document.getElementById('app');
  var toastEl = document.getElementById('toast');
  var logModal = document.getElementById('log-modal');
  var logTbody = document.getElementById('log-tbody');
  var hideBlockedCb = document.getElementById('log-hide-blocked');
  var toastTimer = null;

  // ---- 极简虚拟 DOM：h(tag, attrs, children) -> HTMLElement ----
  function appendChildDeep(el, child) {
    if (child == null || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (c) { appendChildDeep(el, c); });
    } else if (child.nodeType) {
      el.appendChild(child);
    } else {
      el.appendChild(document.createTextNode(String(child)));
    }
  }

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      if (k === 'class') el.className = attrs[k];
      else if (k === 'selected' || k === 'disabled') { if (attrs[k]) el.setAttribute(k, ''); }
      else el.setAttribute(k, attrs[k]);
    });
    appendChildDeep(el, children);
    return el;
  }

  function toast(msg, isError) {
    toastEl.textContent = msg;
    toastEl.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.className = 'toast'; }, 2600);
  }

  // 统一 dispatch：被拦截的操作会给出醒目提示，但同样写入变动记录
  function dispatch(action) {
    var before = Store.getState();
    var state = Store.dispatch(action);
    if (state.seq !== before.seq) {
      var last = state.log[state.log.length - 1];
      if (last && last.kind === 'blocked') toast(last.text, true);
      else toast(last ? last.text : '已更新');
    }
    return state;
  }

  window.UI = { h: h, toast: toast, dispatch: dispatch, rerender: rerender };

  // ---- 首页 ----
  function renderHome() {
    return [
      h('div', { class: 'home-hero' }, [
        h('h2', null, '本地发言台：举手、插话与顺序演练'),
        h('p', null, '所有数据只保存在本机浏览器（localStorage），不联网、不接麦克风。再开一个浏览器标签页选择另一视图，即可模拟主持与参与者的联动。'),
      ]),
      h('div', { class: 'entry-grid' }, [
        h('button', { class: 'entry-card', 'data-nav': 'host' }, [
          h('div', { class: 'ico' }, '🧭'),
          h('h3', null, '主持人视图'),
          h('p', null, '控制下一位、临时插话并保留原发言人位置、暂停顺序、预览并应用重排，可代虚拟人员举手/撤销。'),
        ]),
        h('button', { class: 'entry-card', 'data-nav': 'participant' }, [
          h('div', { class: 'ico' }, '🙋'),
          h('h3', null, '参与者视图'),
          h('p', null, '以某位虚拟人员身份举手或撤销，查看正在发言的人与接下来的实际顺序，并模拟旧视图的迟到撤销。'),
        ]),
      ]),
      h('div', { class: 'home-tip' }, [
        h('strong', null, '建议用法：'),
        ' 打开两个标签页（直接复制 ',
        h('code', null, 'index.html'),
        ' 的地址），一个进入主持人视图、一个进入参与者视图；主持人视图底部的「固定样例核对」可逐步验证全部规则，结束后点「变动记录」回看。',
      ]),
    ];
  }

  // ---- 路由 ----
  function currentView() {
    return (Store.loadPref().view) || 'home';
  }

  function setView(view) {
    var pref = Store.loadPref();
    pref.view = view;
    if (view !== 'participant') delete pref.personId;
    if (view === 'participant' && !pref.personId) pref.personId = 'p2';
    Store.savePref(pref);
    rerender();
  }

  function rerender() {
    var view = currentView();
    document.querySelectorAll('.nav-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    app.innerHTML = '';
    var state = Store.getState();
    var nodes;
    if (view === 'host') nodes = window.HostView.render(state);
    else if (view === 'participant') nodes = window.ParticipantView.render(state);
    else nodes = renderHome();
    nodes.forEach(function (n) { app.appendChild(n); });
  }

  // 全部脚本加载完成后再首次渲染（视图文件在 app.js 之后载入）
  function boot() { rerender(); }

  // ---- 变动记录弹窗 ----
  function fmtTime(ts) {
    var d = new Date(ts);
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function openLog() {
    var state = Store.getState();
    var hideBlocked = hideBlockedCb.checked;
    logTbody.innerHTML = '';
    state.log
      .filter(function (e) { return !(hideBlocked && e.kind === 'blocked'); })
      .forEach(function (e) {
        var tr = h('tr', { class: e.kind === 'blocked' ? 'blocked-row' : '' }, [
          h('td', { class: 't-seq' }, String(e.seq)),
          h('td', { class: 't-time' }, fmtTime(e.at)),
          h('td', null, e.text),
        ]);
        logTbody.appendChild(tr);
      });
    logModal.classList.remove('hidden');
  }

  function closeLog() { logModal.classList.add('hidden'); }

  // ---- 全局事件 ----
  document.getElementById('view-switch').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-view]');
    if (btn) setView(btn.dataset.view);
  });

  app.addEventListener('click', function (e) {
    var nav = e.target.closest('[data-nav]');
    if (nav) { setView(nav.dataset.nav); return; }
    if (e.target.closest('[data-open-log]')) { openLog(); return; }
    if (currentView() === 'host') window.HostView.onClick(e);
    else if (currentView() === 'participant') window.ParticipantView.onClick(e);
  });

  app.addEventListener('change', function (e) {
    if (currentView() === 'participant') window.ParticipantView.onChange(e);
  });

  logModal.addEventListener('click', function (e) {
    if (e.target === logModal || e.target.closest('[data-close-modal]')) closeLog();
  });
  hideBlockedCb.addEventListener('change', openLog);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeLog();
  });

  // ---- 任何状态更新（本地操作或跨标签页同步）都重绘 ----
  Store.subscribe(function () { rerender(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
