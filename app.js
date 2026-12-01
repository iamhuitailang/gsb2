'use strict';

/* =====================================================================
 * 导览引擎原型
 * 核心原则:步骤完成状态永远从「卡片真实状态」推导,而不是单独记账。
 * 因此撤回动作会自动取消完成标记,切换线路 / 刷新后也能重新对齐。
 * ===================================================================== */

/* ---------- 动作注册表:done() 直接读真实状态 ---------- */
const ACTIONS = {
  favA:     { label: '收藏「Alpha · 新功能发布」',        done: s => s.favA },
  readB:    { label: '把「Beta · 版本说明」标记为已读',    done: s => s.readB },
  reviewed: { label: '在「Gamma · 灰度发布」完成设计评审', done: s => s.reviewed },
  channel:  { label: '为「Gamma · 灰度发布」选择推送渠道', done: s => !!s.channel },
};

/* ---------- 线路定义 ---------- */
const ROUTES = {
  quick: {
    id: 'quick', version: 2, title: '线路 A · 快速浏览',
    steps: [
      { id: 'a-intro', type: 'info', target: '#card-a .card-title',
        title: '这是发布卡片', body: '每张卡片对应一次发布,卡片上的按钮是真实可操作的。' },
      { id: 'a-fav', type: 'action', action: 'favA', target: '#btn-fav-a',
        title: '收藏这张卡片', body: '请点击卡片上的「☆ 收藏」按钮,这是一个真实动作。' },
      { id: 'a-done', type: 'info', target: '#stats',
        title: '完成', body: '顶部统计会随卡片状态实时变化,快速浏览到此结束。' },
    ],
  },
  full: {
    id: 'full', version: 2, title: '线路 B · 完整发布流程',
    steps: [
      { id: 'b-fav', type: 'action', action: 'favA', target: '#btn-fav-a',
        title: '先收藏重点发布', body: '点击 Alpha 卡片上的「☆ 收藏」。' },
      { id: 'b-read', type: 'action', action: 'readB', target: '#btn-read-b',
        title: '读完版本说明', body: '点击 Beta 卡片上的「标记已读」。' },
      { id: 'b-branch', type: 'choice', target: '#card-c .card-title',
        title: '这次发布需要设计评审吗?',
        body: '这是一个可选分支:选择「需要」会多出一个评审步骤;选择「跳过」则直接进入渠道选择。',
        choices: [
          { label: '需要设计评审', set: { needsReview: true } },
          { label: '跳过评审(可选分支)', set: { needsReview: false } },
        ] },
      { id: 'b-review', type: 'action', action: 'reviewed', target: '#btn-review-c',
        when: s => s.needsReview === true,
        title: '完成设计评审', body: '点击 Gamma 卡片上的「完成设计评审」。' },
      { id: 'b-channel', type: 'action', action: 'channel', target: '#channel-picker',
        title: '选择推送渠道', body: '在 Gamma 卡片上选择「微信推送」或「邮件推送」。' },
      { id: 'b-summary', type: 'info', target: '#summary',
        title: '查看发布小结', body: '这里是本次发布的状态汇总,完整流程到此结束。' },
    ],
  },
};

/* 保留 v2 原始定义,便于自检/重置时还原 */
const FULL_V2 = ROUTES.full;

/* 模拟「线路版本升级」:v3 移除了 b-read(标记已读)这一步 */
const FULL_V3 = {
  ...ROUTES.full,
  version: 3,
  steps: ROUTES.full.steps.filter(s => s.id !== 'b-read'),
};

/* ---------- 持久化 ---------- */
const KEY = 'tour-demo.v1';

function freshState() {
  return {
    app: { favA: false, readB: false, needsReview: null, reviewed: false, channel: null },
    tours: {},          // routeId -> { stepId, visited:[], finished, version }
    activeRoute: null,  // 当前线路 id
    open: false,        // 导览层是否打开(刷新后据此恢复)
    upgraded: false,    // 是否已应用模拟升级
  };
}

let S = load();
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : freshState();
  } catch { return freshState(); }
}
function persist() { localStorage.setItem(KEY, JSON.stringify(S)); }

/* ---------- 派生状态 ---------- */
const route = () => (S.activeRoute ? ROUTES[S.activeRoute] : null);
const tourOf = rid => S.tours[rid];

/** 当前线路下实际生效的步骤(分支条件不满足的步骤被过滤) */
function activeSteps(r = route()) {
  return r ? r.steps.filter(st => !st.when || st.when(S.app)) : [];
}

/** 某步是否完成:动作/分支步看真实状态,信息步看「已访问且前置全部完成」 */
function stepComplete(r, list, i) {
  const st = list[i];
  if (st.type === 'action') return ACTIONS[st.action].done(S.app);
  if (st.type === 'choice') return S.app.needsReview !== null;
  const t = tourOf(r.id);
  const visited = !!(t && t.visited.includes(st.id));
  return visited && list.slice(0, i).every((_, j) => stepComplete(r, list, j));
}

/** 进度 = 第一个未完成步骤的下标(全部完成时为步骤数) */
function progressOf(r, list) {
  for (let i = 0; i < list.length; i++) if (!stepComplete(r, list, i)) return i;
  return list.length;
}

function currentIndex(r, list) {
  const t = tourOf(r.id);
  const idx = list.findIndex(s => s.id === (t && t.stepId));
  return idx;
}

/* ---------- 日志与提示 ---------- */
const logEl = document.getElementById('log');
function say(msg, kind = 'info') {
  const li = document.createElement('li');
  li.className = kind;
  li.textContent = msg;
  logEl.prepend(li);
}
let noticeTimer = null;
function notice(msg) {
  const bar = document.getElementById('notice-bar');
  bar.textContent = msg;
  bar.hidden = false;
  say('提示:' + msg, 'info');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { bar.hidden = true; }, 6000);
}

/* ---------- 状态变更入口 ---------- */

/**
 * 修改卡片真实状态的唯一入口。
 * 修改后重新对齐:若用户正站在进度前沿,且该步因本次变更完成,则自动前进;
 * 若前置动作被撤回导致当前位置不可进入,则退回到最近可进入步骤。
 */
function mutateApp(fn, logMsg) {
  const r = route();
  let wasFrontier = false;
  if (r && S.open) {
    const list = activeSteps(r);
    wasFrontier = currentIndex(r, list) === progressOf(r, list);
  }
  fn(S.app);
  if (logMsg) say(logMsg);
  realign();
  if (r && S.open && wasFrontier) {
    const list = activeSteps(r);
    const prog = progressOf(r, list);
    const t = tourOf(r.id);
    t.stepId = list[prog] ? list[prog].id : null; // 站在前沿 → 跟随进度前进
  }
  persist();
  render();
}

/** 对齐当前位置:当前步不可进入(被撤回/被过滤)时,退回最近可进入步骤 */
function realign() {
  const r = route();
  if (!r) return;
  ensureTour(r);
  const t = tourOf(r.id);
  const list = activeSteps(r);
  const prog = progressOf(r, list);
  let idx = list.findIndex(s => s.id === t.stepId);
  if (idx === -1 || idx > prog) idx = prog;
  t.stepId = list[idx] ? list[idx].id : null;
  t.finished = list.length > 0 && prog === list.length;
}

function ensureTour(r) {
  if (!S.tours[r.id]) {
    S.tours[r.id] = { stepId: null, visited: [], finished: false, version: r.version };
  }
  return S.tours[r.id];
}

/* ---------- 导览控制 ---------- */
let lastRenderedStep = null;

function startRoute(rid) {
  S.activeRoute = rid;
  S.open = true;
  const r = ROUTES[rid];
  const t = ensureTour(r);
  if (t.version !== r.version) {
    // 线路在离开期间升过级:提示并按当前状态重新对齐
    const gone = t.stepId && !activeSteps(r).some(s => s.id === t.stepId);
    notice(gone
      ? `线路已更新到 v${r.version},之前的步骤「${t.stepId}」已移除,已回到最近可继续的步骤。`
      : `线路已更新到 v${r.version},已按当前状态重新对齐进度。`);
    t.version = r.version;
  }
  realign();
  persist();
  say(`开始「${r.title}」`);
  render();
}

function exitTour() {
  S.open = false;
  persist();
  say('退出导览,进度已保存,可刷新后继续。');
  render();
}

function goNext() {
  const r = route(); if (!r) return;
  const list = activeSteps(r);
  const t = tourOf(r.id);
  const idx = currentIndex(r, list);
  const st = list[idx];
  if (!st) { exitTour(); return; }
  if (st.type === 'info') {
    if (!t.visited.includes(st.id)) t.visited.push(st.id);
  } else if (!stepComplete(r, list, idx)) {
    // 动作未完成,不允许前进:抖动并解释还差什么
    const pop = document.getElementById('tour-popover');
    pop.classList.remove('shake');
    void pop.offsetWidth;
    pop.classList.add('shake');
    say(`无法前进:${missingText(r, list, idx)}`, 'fail');
    render();
    return;
  }
  realign();
  const prog = progressOf(r, activeSteps(r));
  t.stepId = activeSteps(r)[prog] ? activeSteps(r)[prog].id : null;
  persist();
  render();
}

function goPrev() {
  const r = route(); if (!r) return;
  const list = activeSteps(r);
  let idx = currentIndex(r, list);
  if (idx === -1) idx = list.length; // 已完成状态 → 回到最后一步
  if (idx > 0) {
    tourOf(r.id).stepId = list[idx - 1].id;
    persist();
    render();
  }
}

function goSkip() {
  const r = route(); if (!r) return;
  const list = activeSteps(r);
  const idx = currentIndex(r, list);
  const st = list[idx];
  if (!st) return;
  if (st.type === 'info') { goNext(); return; }
  if (st.type === 'choice') {
    // 跳过 = 走「不需要评审」的可选分支
    mutateApp(s => { s.needsReview = false; }, '跳过分支:按「不需要评审」处理');
    return;
  }
  say('动作步骤不可跳过,需要在卡片上完成真实操作。', 'fail');
}

function chooseBranch(choice) {
  mutateApp(s => Object.assign(s, choice.set), `分支选择:${choice.label}`);
}

/** 跳转到指定步骤(仅允许已开放的步骤) */
function jumpTo(i) {
  const r = route(); if (!r) return;
  const list = activeSteps(r);
  if (i > progressOf(r, list)) {
    say('该步骤尚未开放,需要先完成前面的步骤。', 'fail');
    return;
  }
  tourOf(r.id).stepId = list[i].id;
  persist();
  render();
}

/** 还差什么的解释文案 */
function missingText(r, list, idx) {
  const st = list[idx];
  if (st.type === 'action' && !ACTIONS[st.action].done(S.app)) {
    return `眼下还差:${ACTIONS[st.action].label}`;
  }
  if (st.type === 'choice' && S.app.needsReview === null) {
    return '眼下还差:在上方选择是否需要设计评审';
  }
  return '';
}

/** 已提前完成的后续动作(用于乱序操作时给出解释) */
function earlyDoneText(r, list, idx) {
  const later = list.slice(idx + 1)
    .filter(s => s.type === 'action' && ACTIONS[s.action].done(S.app))
    .map(s => ACTIONS[s.action].label);
  return later.length ? `(已提前完成:${later.join('、')})` : '';
}

/* ---------- 版本升级与恢复 ---------- */

function applyUpgradeIfNeeded() {
  if (S.upgraded && ROUTES.full.version !== 3) {
    ROUTES.full = FULL_V3;
  }
}

/** 启动 / 刷新恢复:校验版本,步骤消失时退回最近可进入步骤并提示 */
function resumeFromStorage() {
  applyUpgradeIfNeeded();
  const rid = S.activeRoute;
  if (!rid || !S.open) return;
  const r = ROUTES[rid];
  if (!r) { notice('上次使用的线路已不存在。'); S.open = false; return; }
  const t = ensureTour(r);
  if (t.version !== r.version) {
    const list = activeSteps(r);
    const gone = t.stepId && !list.some(s => s.id === t.stepId);
    if (gone) {
      notice(`线路已更新到 v${r.version},之前的步骤「${t.stepId}」已移除,已回到最近可继续的步骤。`);
    } else {
      notice(`线路已更新到 v${r.version},已按当前状态重新对齐进度。`);
    }
    t.version = r.version;
  }
  realign();
}

function simulateUpgrade() {
  if (S.upgraded) { say('已经处于升级后的版本(v3)。'); return; }
  S.upgraded = true;
  ROUTES.full = FULL_V3;
  say('模拟线路升级:线路 B 更新到 v3,步骤「b-read · 读完版本说明」被移除。');
  if (S.activeRoute === 'full' && S.open) {
    const t = tourOf('full');
    const list = activeSteps(ROUTES.full);
    if (t.stepId && !list.some(s => s.id === t.stepId)) {
      notice(`线路已更新到 v3,步骤「${t.stepId}」已移除,已回到最近可继续的步骤。`);
    } else {
      notice('线路已更新到 v3,已按当前状态重新对齐进度。');
    }
    t.version = 3;
    realign();
  }
  persist();
  render();
}

function resetAll() {
  localStorage.removeItem(KEY);
  location.reload();
}

/* ---------- 渲染 ---------- */
const $ = sel => document.querySelector(sel);

function render() {
  renderCards();
  renderRouteInfo();
  renderStepList();
  renderStatus();
  renderTourLayer();
  persist();
}

function renderCards() {
  const a = S.app;
  setToggle('#btn-fav-a', a.favA, a.favA ? '★ 已收藏' : '☆ 收藏');
  setToggle('#btn-read-b', a.readB, a.readB ? '✓ 已读' : '标记已读');
  setToggle('#btn-review-c', a.reviewed, a.reviewed ? '✓ 已评审' : '完成设计评审');
  document.querySelectorAll('#channel-picker .toggle').forEach(btn => {
    const on = a.channel === btn.dataset.channel;
    btn.setAttribute('aria-pressed', String(on));
  });
  $('#review-mode').value = a.needsReview === null ? '' : (a.needsReview ? 'yes' : 'no');
  $('#stats').textContent =
    `收藏 ${a.favA ? 1 : 0} · 已读 ${a.readB ? 1 : 0} · 渠道${a.channel ? (a.channel === 'wechat' ? '微信' : '邮件') : '未选'}`;
  $('#summary-text').textContent =
    `Alpha 收藏:${a.favA ? '是' : '否'};Beta 已读:${a.readB ? '是' : '否'};` +
    `评审:${a.needsReview === null ? '未选择' : a.needsReview ? (a.reviewed ? '已完成' : '待评审') : '已跳过'};` +
    `渠道:${a.channel || '未选'}`;
}

function setToggle(sel, on, text) {
  const btn = $(sel);
  btn.setAttribute('aria-pressed', String(on));
  btn.textContent = text;
}

function renderRouteInfo() {
  const el = $('#route-info');
  const r = route();
  if (!r || !S.open) {
    const parts = Object.values(ROUTES).map(rt => {
      const t = tourOf(rt.id);
      return t && t.finished ? `${rt.title}:已完成` : null;
    }).filter(Boolean);
    el.textContent = parts.length ? `未在导览中(${parts.join(';')})` : '未在导览中';
    $('#resume-tour').hidden = !S.activeRoute;
    return;
  }
  $('#resume-tour').hidden = true;
  const list = activeSteps(r);
  const prog = progressOf(r, list);
  const t = tourOf(r.id);
  el.textContent = t.finished
    ? `${r.title}(v${r.version})· 已完成 ✓`
    : `${r.title}(v${r.version})· 第 ${Math.min(prog + 1, list.length)} / ${list.length} 步`;
}

function renderStepList() {
  const ol = $('#step-list');
  ol.innerHTML = '';
  const r = route();
  if (!r || !S.open) {
    const li = document.createElement('li');
    li.innerHTML = '<button disabled>开始一条线路后,这里会列出可跳转的步骤</button>';
    ol.appendChild(li);
    return;
  }
  const list = activeSteps(r);
  const prog = progressOf(r, list);
  const cur = currentIndex(r, list);
  list.forEach((st, i) => {
    const li = document.createElement('li');
    if (i === cur) li.className = 'current';
    const btn = document.createElement('button');
    const done = stepComplete(r, list, i);
    const enterable = i <= prog;
    btn.disabled = !enterable;
    const icon = done ? '✓' : (i === cur ? '●' : enterable ? '○' : '🔒');
    const tag = st.type === 'action' ? '动作' : st.type === 'choice' ? '分支' : '讲解';
    btn.innerHTML = `<span>${icon}</span><span>${st.title}</span><span class="tag">${tag}</span>`;
    btn.title = enterable ? '点击跳到此步骤' : '未开放:需要先完成前面的步骤';
    btn.addEventListener('click', () => jumpTo(i));
    li.appendChild(btn);
    ol.appendChild(li);
  });
}

function renderStatus() {
  $('#st-focus').textContent = describeEl(document.activeElement);
  const r = route();
  if (r && S.open) {
    const list = activeSteps(r);
    const cur = currentIndex(r, list);
    const t = tourOf(r.id);
    $('#st-step').textContent = list[cur] ? `${list[cur].id}(${list[cur].title})` : '—';
    $('#st-done').textContent = list.filter((_, i) => stepComplete(r, list, i)).map(s => s.id).join(', ') || '(无)';
    $('#st-finished').textContent = t.finished ? '✓ 已完成' : '未完成';
  } else {
    $('#st-step').textContent = '(未在导览中)';
    const parts = Object.values(ROUTES).map(rt => {
      const t = tourOf(rt.id);
      return t ? `${rt.id}:${t.finished ? '已完成' : '进行中'}` : null;
    }).filter(Boolean);
    $('#st-done').textContent = parts.join(';') || '—';
    $('#st-finished').textContent = '—';
  }
  const a = S.app;
  $('#st-app').textContent =
    `favA=${a.favA}, readB=${a.readB}, needsReview=${a.needsReview}, reviewed=${a.reviewed}, channel=${a.channel}`;
}

function describeEl(el) {
  if (!el || el === document.body) return 'body';
  const id = el.id ? `#${el.id}` : el.tagName.toLowerCase();
  const txt = (el.textContent || '').trim().slice(0, 12);
  return txt ? `${id}「${txt}」` : id;
}

/* ---- 导览层:局部遮罩 + 气泡 ---- */
function renderTourLayer() {
  const layer = $('#tour-layer');
  const r = route();
  if (!r || !S.open) {
    layer.hidden = true;
    lastRenderedStep = null;
    return;
  }
  layer.hidden = false;
  const list = activeSteps(r);
  const t = tourOf(r.id);
  const idx = currentIndex(r, list);
  const st = list[idx];

  if (!st) {
    // 全部完成
    showPopover(null, {
      kicker: `${r.title} · 完成`,
      title: '🎉 导览已完成',
      body: '所有步骤均已完成,完成状态已保存。刷新页面也不会丢失。',
      hint: '', choices: null,
      prev: list.length > 0, next: false, skip: false, exit: true,
    });
    if (lastRenderedStep !== '__done__') {
      lastRenderedStep = '__done__';
      $('#tour-popover').focus();
    }
    return;
  }

  const target = document.querySelector(st.target);
  if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });

  const done = stepComplete(r, list, idx);
  let hint = '';
  if (st.type === 'action' && !done) {
    hint = `${missingText(r, list, idx)}${earlyDoneText(r, list, idx)}`;
  } else if (st.type === 'choice' && S.app.needsReview === null) {
    hint = missingText(r, list, idx);
  }

  showPopover(target, {
    kicker: `${r.title} · 第 ${idx + 1} / ${list.length} 步`,
    title: st.title,
    body: st.body,
    hint,
    choices: st.type === 'choice' ? st.choices : null,
    prev: idx > 0,
    next: st.type !== 'choice',
    nextLabel: idx === list.length - 1 ? '完成' : '下一步 →',
    nextDisabled: st.type === 'action' && !done,
    skip: st.type !== 'action',
    exit: true,
  });

  // 步骤变化时把焦点移入气泡,保证键盘可操作
  if (lastRenderedStep !== st.id) {
    lastRenderedStep = st.id;
    focusPopoverPrimary();
  }
}

/** 焦点落点:分支步 → 第一个选项;普通步 → 可用的「下一步」;否则 → 气泡本身 */
function focusPopoverPrimary() {
  const choiceBtn = document.querySelector('#tp-choices:not([hidden]) button');
  const next = $('#tp-next');
  const target = choiceBtn
    || (!next.hidden && !next.disabled ? next : null)
    || $('#tour-popover');
  target.focus();
}

function showPopover(target, cfg) {
  const pop = $('#tour-popover');
  $('#tp-kicker').textContent = cfg.kicker;
  $('#tp-title').textContent = cfg.title;
  $('#tp-body').textContent = cfg.body;
  const hintEl = $('#tp-hint');
  hintEl.hidden = !cfg.hint;
  hintEl.textContent = cfg.hint || '';

  const ch = $('#tp-choices');
  ch.innerHTML = '';
  ch.hidden = !cfg.choices;
  if (cfg.choices) {
    cfg.choices.forEach(c => {
      const b = document.createElement('button');
      b.className = 'btn';
      b.textContent = c.label;
      b.addEventListener('click', () => chooseBranch(c));
      ch.appendChild(b);
    });
  }

  const prev = $('#tp-prev'), next = $('#tp-next'), skip = $('#tp-skip'), exit = $('#tp-exit');
  prev.hidden = !cfg.prev;
  next.hidden = cfg.next === false;
  skip.hidden = !cfg.skip;
  exit.hidden = !cfg.exit;
  next.textContent = cfg.nextLabel || '下一步 →';
  next.disabled = !!cfg.nextDisabled;

  // 遮罩与气泡定位
  positionMask(target);
  positionPopover(pop, target);
}

function positionMask(target) {
  const svg = $('#tour-mask');
  const w = innerWidth, h = innerHeight;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  let hole = '';
  if (target) {
    const r = target.getBoundingClientRect();
    const p = 8;
    const x = r.left - p, y = r.top - p, rw = r.width + p * 2, rh = r.height + p * 2;
    hole = `M${x},${y} h${rw} v${rh} h${-rw} Z`;
    svg.innerHTML =
      `<path d="M0,0 H${w} V${h} H0 Z ${hole}" fill="rgba(15,20,30,.55)" fill-rule="evenodd"></path>` +
      `<rect x="${x}" y="${y}" width="${rw}" height="${rh}" rx="8" fill="none" stroke="#2f6fed" stroke-width="2"></rect>`;
  } else {
    svg.innerHTML = `<rect x="0" y="0" width="${w}" height="${h}" fill="rgba(15,20,30,.55)"></rect>`;
  }
}

function positionPopover(pop, target) {
  if (!target) {
    pop.style.left = '50%';
    pop.style.top = '50%';
    pop.style.transform = 'translate(-50%,-50%)';
    return;
  }
  pop.style.transform = '';
  const r = target.getBoundingClientRect();
  const pw = 320, ph = pop.offsetHeight || 220;
  let top = r.bottom + 12;
  if (top + ph > innerHeight - 12) top = Math.max(12, r.top - ph - 12);
  let left = Math.min(Math.max(12, r.left), innerWidth - pw - 12);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}

/* ---------- 事件绑定 ---------- */
function bind() {
  $('#start-quick').addEventListener('click', () => startRoute('quick'));
  $('#start-full').addEventListener('click', () => startRoute('full'));
  $('#resume-tour').addEventListener('click', () => { S.open = true; resumeFromStorage(); persist(); render(); });
  $('#btn-upgrade').addEventListener('click', simulateUpgrade);
  $('#btn-reset').addEventListener('click', resetAll);
  $('#btn-selfcheck').addEventListener('click', runSelfCheck);

  // 卡片上的真实动作
  $('#btn-fav-a').addEventListener('click', () =>
    mutateApp(s => { s.favA = !s.favA; }));
  $('#btn-read-b').addEventListener('click', () =>
    mutateApp(s => { s.readB = !s.readB; }));
  $('#btn-review-c').addEventListener('click', () =>
    mutateApp(s => { s.reviewed = !s.reviewed; }));
  document.querySelectorAll('#channel-picker .toggle').forEach(btn =>
    btn.addEventListener('click', () =>
      mutateApp(s => { s.channel = s.channel === btn.dataset.channel ? null : btn.dataset.channel; })));
  $('#review-mode').addEventListener('change', e =>
    mutateApp(s => {
      s.needsReview = e.target.value === '' ? null : e.target.value === 'yes';
      if (s.needsReview !== true) s.reviewed = false;
    }, '评审流程变更,步骤已重新对齐'));

  // 气泡按钮
  $('#tp-prev').addEventListener('click', goPrev);
  $('#tp-next').addEventListener('click', goNext);
  $('#tp-skip').addEventListener('click', goSkip);
  $('#tp-exit').addEventListener('click', exitTour);

  // 键盘:Esc 退出,←/→ 翻步
  document.addEventListener('keydown', e => {
    if (!S.open || $('#tour-layer').hidden) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === 'Escape') exitTour();
    else if (e.key === 'ArrowLeft') { goPrev(); e.preventDefault(); }
    else if (e.key === 'ArrowRight') {
      if (!$('#tp-next').disabled && !$('#tp-next').hidden) goNext();
      e.preventDefault();
    }
  });

  document.addEventListener('focusin', () => {
    $('#st-focus').textContent = describeEl(document.activeElement);
  });

  addEventListener('resize', () => renderTourLayer());
}

/* ---------- 自检:跳过 / 回退 / 刷新重放 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));

function expect(cond, label) {
  say(`${cond ? '✓' : '✗'} ${label}`, cond ? 'ok' : 'fail');
  return cond;
}
function curStepId() {
  const r = route();
  if (!r) return null;
  return tourOf(r.id).stepId;
}
function focusInPopover() {
  return $('#tour-popover').contains(document.activeElement);
}
function simulateRefresh() {
  persist();
  S = load();
  resumeFromStorage();
  lastRenderedStep = null;
  render();
}

async function runSelfCheck() {
  say('—— 自检开始:可选分支 + 跳过/回退/刷新重放 ——');
  localStorage.removeItem(KEY);
  S = freshState();
  ROUTES.full = FULL_V2; // 还原到 v2 原始线路
  render();
  await sleep(50);

  startRoute('full');
  await sleep(50);
  expect(curStepId() === 'b-fav', '起点为 b-fav');
  expect(focusInPopover(), '焦点落在导览气泡内');

  // 乱序:先做后面的动作
  $('#btn-read-b').click();
  await sleep(30);
  expect(curStepId() === 'b-fav', '乱序点「标记已读」后仍停在 b-fav');
  expect(!$('#tp-hint').hidden && $('#tp-hint').textContent.includes('收藏'), '气泡解释了眼下还差收藏');

  // 完成当前动作 → 自动前进,且提前完成的 readB 被直接认可
  $('#btn-fav-a').click();
  await sleep(30);
  expect(curStepId() === 'b-branch', '收藏后自动前进到分支步(已读被提前认可)→ b-branch');

  // 可选分支:跳过评审
  goSkip();
  await sleep(30);
  const ids = activeSteps().map(s => s.id);
  expect(!ids.includes('b-review'), '选择跳过后,评审步骤从线路中移除');
  expect(curStepId() === 'b-channel', '进入渠道选择 b-channel');

  // 回退:上一步应回到分支步
  goPrev();
  await sleep(30);
  expect(curStepId() === 'b-branch', '回退到 b-branch');
  goNext(); // 分支已完成,直接前进
  await sleep(30);
  expect(curStepId() === 'b-channel', '再次前进到 b-channel');

  document.querySelector('[data-channel="wechat"]').click();
  await sleep(30);
  expect(curStepId() === 'b-summary', '选渠道后到 b-summary');

  // 撤回动作:取消收藏 → 进度退回 b-fav,后续信息步的完成标记被取消
  $('#btn-fav-a').click();
  await sleep(30);
  expect(curStepId() === 'b-fav', '撤回收藏后退回 b-fav');
  {
    const r = route(); const list = activeSteps(r);
    const sumIdx = list.findIndex(s => s.id === 'b-summary');
    expect(progressOf(r, list) === 0, '进度回退到 0(收藏步骤)');
    // b-summary 此前未「访问通过」,这里验证信息步标记规则:前置不全完成则不记完成
    tourOf(r.id).visited.push('b-summary');
    expect(!stepComplete(r, list, sumIdx), 'b-summary 的完成标记因前置撤回而取消');
    tourOf(r.id).visited = tourOf(r.id).visited.filter(id => id !== 'b-summary');
  }

  // 重做收藏,应回到进度前沿
  $('#btn-fav-a').click();
  await sleep(30);
  expect(curStepId() === 'b-summary', '重做收藏后回到进度前沿 b-summary');

  // 刷新重放
  simulateRefresh();
  await sleep(50);
  expect(curStepId() === 'b-summary', '刷新后从上次位置 b-summary 继续');
  expect(S.open === true, '刷新后导览仍处于打开状态');
  expect(focusInPopover(), '刷新后焦点落在导览气泡内');

  // 完成最后一步
  goNext();
  await sleep(30);
  expect(tourOf('full').finished === true, '导览完成状态为已完成');

  // 版本升级:步骤消失 → 恢复 + 提示
  localStorage.removeItem(KEY);
  S = freshState();
  render();
  startRoute('full');
  $('#btn-fav-a').click();
  await sleep(30);
  expect(curStepId() === 'b-read', '升级前:停在 b-read');
  simulateUpgrade();
  await sleep(30);
  expect(ROUTES.full.version === 3, '线路 B 已升级到 v3');
  expect(curStepId() === 'b-branch', 'b-read 被移除后,恢复到最近可进入步骤 b-branch');
  simulateRefresh();
  await sleep(50);
  expect(curStepId() === 'b-branch', '升级后刷新仍停留在 b-branch');
  expect(S.upgraded === true, '升级标记已持久化');

  say('—— 自检结束 ——');
  render();
}

/* ---------- 启动 ---------- */
bind();
resumeFromStorage();
render();

// 自动化验证入口:以 ?selfcheck=1 打开页面时自动跑自检(结果写入事件日志)
if (location.search.includes('selfcheck=1')) {
  runSelfCheck();
}
