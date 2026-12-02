/*
 * app.js — 渲染与交互层（DOM / 路由 / 事件）
 * 依赖：data.js(AB_DATA)、core.js(AB_CORE)、audio.js(AB_AUDIO)
 * 纯静态、零依赖；所有状态变更走 core 的动作函数并立即写入 localStorage。
 */
(function () {
  'use strict';

  const D = window.AB_DATA;
  const C = window.AB_CORE;
  const A = window.AB_AUDIO;

  const storage = C.browserStorage();
  let state = C.loadState(storage);

  const ui = {
    route: 'home',      // home | test | review
    sheetId: null,
    round: 0,
    filter: 'all',
    modal: null,       // { type: 'abandon'|'lock'|'clear' }
    skipConfirm: null,  // 正在确认跳过的轮次 index
    paused: false,
    playingKey: null,
    sessionLogged: new Set()
  };

  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  let toastTimer = null;

  /* ---------------- 小工具 ---------------- */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return esc(iso);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return esc(iso);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function showToast(msg, ms) {
    toastEl.textContent = msg;
    toastEl.classList.add('toast-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('toast-show');
    }, ms || 2800);
  }

  function persist() {
    C.saveState(storage, state);
  }

  function downloadJSON(filename, text) {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function dateStamp() {
    const d = new Date();
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
  }

  const ICON = {
    play: '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    warning: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>',
    stop: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'
  };

  const STATE_BADGE = {
    active: { text: '进行中', cls: 'badge-active' },
    finished: { text: '待锁定', cls: 'badge-finished' },
    abandoned: { text: '已放弃', cls: 'badge-abandoned' },
    locked: { text: '已锁定 · 已揭晓', cls: 'badge-locked' }
  };

  const ROUND_BADGE = {
    pending: { text: '未答', cls: 'badge-pending' },
    answered: { text: '已完成', cls: 'badge-ok' },
    skipped: { text: '主动跳过', cls: 'badge-skip' }
  };

  function badgeForState(sheet) {
    const meta = STATE_BADGE[C.sheetState(sheet)] || STATE_BADGE.active;
    return '<span class="badge ' + meta.cls + '">' + meta.text + '</span>';
  }

  function badgeForRound(status) {
    const meta = ROUND_BADGE[status] || ROUND_BADGE.pending;
    return '<span class="badge ' + meta.cls + '">' + meta.text + '</span>';
  }

  /* ---------------- 路由 ---------------- */

  function parseRoute() {
    const raw = (location.hash || '').replace(/^#/, '');
    const parts = raw.split('/').filter(Boolean);
    if (parts[0] === 'test' && parts[1]) return { name: 'test', id: parts[1] };
    if (parts[0] === 'review' && parts[1]) return { name: 'review', id: parts[1] };
    return { name: 'home', id: null };
  }

  function handleRoute() {
    const route = parseRoute();
    ui.route = route.name;
    ui.sheetId = route.id;
    ui.modal = null;
    ui.skipConfirm = null;
    ui.paused = false;
    ui.playingKey = null;
    A.stopAll();

    if (route.name === 'test') {
      const sheet = C.getSheet(state, route.id);
      if (!sheet) {
        location.hash = '#/';
        return;
      }
      if (sheet.lockedAt) {
        showToast('答卷已锁定，只能在复核视图查看');
        location.hash = '#/review/' + sheet.id;
        return;
      }
      if (sheet.abandonedAt) {
        showToast('该答卷已标记中途放弃，不能继续作答');
        location.hash = '#/review/' + sheet.id;
        return;
      }
      ui.round = Math.max(0, Math.min(sheet.currentIndex || 0, sheet.roundsCount - 1));
      if (!ui.sessionLogged.has(sheet.id)) {
        ui.sessionLogged.add(sheet.id);
        C.addEvent(sheet, 'session_open', {});
        persist();
      }
    } else if (route.name === 'review') {
      if (!C.getSheet(state, route.id)) {
        location.hash = '#/';
        return;
      }
      ui.filter = 'all';
    }
    render();
    window.scrollTo(0, 0);
  }

  window.addEventListener('hashchange', handleRoute);

  /* ---------------- 视图：首页（答卷列表 + 新建） ---------------- */

  function viewHome() {
    const sheets = C.listSheets(state);
    const counts = { active: [], finished: [], abandoned: [], locked: [] };
    sheets.forEach(function (s) {
      counts[C.sheetState(s)].push(s);
    });

    const nameSuggestion = '同事 ' + (sheets.length + 1);

    function sheetCard(s) {
      const c = C.roundCounts(s);
      const st = C.sheetState(s);
      const pct = s.roundsCount ? Math.round((c.resolved / s.roundsCount) * 100) : 0;
      let marker = '';
      if (s.abandonedAt) {
        marker = '<div class="card-marker card-marker--abandon">' + ICON.warning +
          '<span>中途放弃标记：停在第 ' + (s.abandonRound || '?') + ' 轮 · ' + fmtShort(s.abandonedAt) +
          (s.abandonNote ? ' · 备注：' + esc(s.abandonNote) : '') + '</span></div>';
      }
      if (s.lockedAt) {
        marker += '<div class="card-marker card-marker--lock">' + ICON.lock +
          '<span>整张答卷已锁定 · ' + fmtShort(s.lockedAt) + ' · 真实答案已揭晓</span></div>';
      }

      let actions = '';
      if (st === 'active') {
        actions = '<a class="btn btn-primary btn-sm" href="#/test/' + s.id + '">继续作答</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/review/' + s.id + '">复核</a>';
      } else if (st === 'finished') {
        actions = '<a class="btn btn-primary btn-sm" href="#/review/' + s.id + '">去复核锁定</a>' +
          '<a class="btn btn-ghost btn-sm" href="#/test/' + s.id + '">返回修改</a>';
      } else if (st === 'abandoned') {
        actions = '<a class="btn btn-ghost btn-sm" href="#/review/' + s.id + '">查看放弃标记与记录</a>';
      } else {
        actions = '<a class="btn btn-ghost btn-sm" href="#/review/' + s.id + '">查看复核与揭晓</a>';
      }

      return '' +
        '<article class="sheet-card sheet-card--' + st + '" data-sheet="' + s.id + '">' +
          '<div class="sheet-card-head">' +
            '<div class="sheet-who">' +
              '<span class="listener-avatar" aria-hidden="true">' + esc(s.listener.slice(0, 1)) + '</span>' +
              '<div><h3>' + esc(s.listener) + '</h3>' +
              '<div class="sheet-tags">' +
                (s.kind === 'fixed-demo'
                  ? '<span class="tag tag-demo">固定 8 轮演示</span>'
                  : '<span class="tag tag-custom">自定义测试</span>') +
                '<span class="tag tag-seed">种子 ' + s.seed + '</span>' +
              '</div></div>' +
            '</div>' + badgeForState(s) +
          '</div>' +
          '<div class="progress-row"><div class="progress"><div class="progress-bar progress-bar--' + st + '" style="width:' + pct + '%"></div></div>' +
          '<span class="progress-text">' + c.resolved + '/' + s.roundsCount + ' 轮已处理</span></div>' +
          '<div class="sheet-counts"><span class="dot dot-ok"></span>完成 ' + c.answered +
            '<span class="dot dot-skip"></span>跳过 ' + c.skipped +
            '<span class="dot dot-pending"></span>未答 ' + c.pending +
            '<span class="sheet-time">更新于 ' + fmtShort(s.updatedAt) + '</span></div>' +
          marker +
          '<div class="sheet-actions">' + actions + '</div>' +
        '</article>';
    }

    function group(title, list, emptyText) {
      if (!list.length) return '';
      return '<section class="sheet-group"><h2 class="group-title">' + title +
        '<span class="group-count">' + list.length + '</span></h2><div class="sheet-grid">' +
        list.map(sheetCard).join('') + '</div></section>';
    }

    return '' +
      '<div class="home-view">' +
        '<section class="hero panel">' +
          '<div class="hero-copy">' +
            '<h1>两套提示音，盲听匹配</h1>' +
            '<p>' + esc(D.COPY.protocolHint) + '</p>' +
            '<ol class="hero-steps">' +
              '<li><b>听参考</b>：每轮播放 A 版、B 版两个成对提示音，可无限重听。</li>' +
              '<li><b>听未知 X</b>：X 由同一套程序合成，只属于 A 或 B；界面在锁定前不透露来源。</li>' +
              '<li><b>记判断</b>：选择「X 与 A 相同」或「X 与 B 相同」，系统同时记录每次试听顺序。</li>' +
              '<li><b>复核揭晓</b>：复核视图按完成 / 未答 / 主动跳过列出，锁定整张答卷后才显示每轮真相。</li>' +
            '</ol>' +
          '</div>' +
          '<div class="hero-side" aria-hidden="true">' +
            '<div class="hero-wave hero-wave--a"><span>A</span><i></i><i></i><i></i><i></i><i></i></div>' +
            '<div class="hero-wave hero-wave--x"><span>X?</span><i></i><i></i><i></i><i></i><i></i></div>' +
            '<div class="hero-wave hero-wave--b"><span>B</span><i></i><i></i><i></i><i></i><i></i></div>' +
          '</div>' +
        '</section>' +

        '<div class="home-grid">' +
          '<section class="panel new-test-panel" id="new-test">' +
            '<h2>开始一张新测试</h2>' +
            '<p class="panel-desc">同一位同事答一组；换同事时新建一张答卷，答复与种子各自独立。</p>' +
            '<form id="new-test-form" class="new-test-form" autocomplete="off">' +
              '<label class="field"><span>听者称呼</span>' +
                '<input id="listener-name" name="listener" type="text" maxlength="20" placeholder="例如：同事小王" value="' + esc(nameSuggestion) + '">' +
              '</label>' +
              '<div class="field-row">' +
                '<label class="field"><span>轮数</span>' +
                  '<select id="rounds-select" name="rounds">' +
                    D.ROUND_OPTIONS.map(function (n) {
                      return '<option value="' + n + '"' + (n === D.DEFAULT_ROUNDS ? ' selected' : '') + '>' + n + ' 轮（A/B 各 ' + (n / 2) + ' 个 X）</option>';
                    }).join('') +
                  '</select>' +
                '</label>' +
                '<label class="field"><span>种子（可选）</span>' +
                  '<input id="seed-input" name="seed" type="text" inputmode="numeric" maxlength="10" placeholder="留空随机">' +
                '</label>' +
              '</div>' +
              '<p class="field-hint">偶数轮保证 X 中 A、B 数量相等；填写相同种子可得到完全相同的轮次顺序，便于跨人/跨刷新比对。</p>' +
              '<button type="submit" class="btn btn-primary btn-block" id="btn-create-custom">创建新测试并开始</button>' +
            '</form>' +
            '<div class="or-divider"><span>或</span></div>' +
            '<button type="button" class="btn btn-demo btn-block" data-action="start-demo" id="btn-start-demo">' +
              '<span class="btn-demo-title">开始固定 8 轮演示</span>' +
              '<span class="btn-demo-sub">固定种子 ' + D.FIXED_DEMO_SEED + ' · 4A / 4B · 刷新或中断后顺序不变</span>' +
            '</button>' +
            '<button type="button" class="btn btn-link btn-block" data-action="focus-new-listener">模拟换到下一位听者（填入新称呼）</button>' +
          '</section>' +

          '<section class="panel sheets-panel">' +
            '<div class="sheets-head">' +
              '<h2>本机答卷 <span class="group-count">' + sheets.length + '</span></h2>' +
              '<div class="sheets-tools">' +
                '<button type="button" class="btn btn-ghost btn-sm" data-action="export-all">导出全部 JSON</button>' +
                '<button type="button" class="btn btn-danger-ghost btn-sm" data-action="clear-data">清空数据</button>' +
              '</div>' +
            '</div>' +
            (sheets.length === 0
              ? '<div class="empty-state">' +
                  '<div class="empty-icon">' + ICON.play + '</div>' +
                  '<h3>还没有答卷</h3>' +
                  '<p>点左侧「开始固定 8 轮演示」先跑一遍标准流程；<br>也可以填写同事称呼后创建自定义测试。</p>' +
                '</div>'
              : '<div class="sheet-groups">' +
                  group('进行中', counts.active, '') +
                  group('待锁定（已答完/跳完）', counts.finished, '') +
                  group('已锁定 · 已揭晓', counts.locked, '') +
                  group('中途放弃（已留标记）', counts.abandoned, '') +
                '</div>') +
          '</section>' +
        '</div>' +

        '<section class="panel verify-panel">' +
          '<h2>怎么核验「顺序和结果查得回去」</h2>' +
          '<div class="verify-grid">' +
            '<div><b>断点续测</b><p>作答随时自动保存；刷新或关闭页面后回到原轮次，已答判断、重听记录都在，X 身份不会重新抽取。</p></div>' +
            '<div><b>双跑比对</b><p>用同一固定演示种子分别「答 3 轮→刷新→答完」和「一口气跑完」，导出 JSON 或运行 <code>npm run e2e</code>，逐轮比对计划与答案。</p></div>' +
            '<div><b>命令自检</b><p><code>npm test</code> 跑种子/平衡/状态机逻辑测试；<code>npm run serve</code> 后访问 http://localhost:8000 。</p></div>' +
          '</div>' +
        '</section>' +
      '</div>';
  }

  /* ---------------- 视图：答题页 ---------------- */

  function soundCardHTML(clip, sheet, round) {
    const played = round.replayCounts[clip] > 0;
    const playing = ui.playingKey === clip + ':' + ui.round;
    const meta = clip === 'A'
      ? { cls: 'sound-card--a', label: '参考音 A', sub: 'A 版提示音 · 可反复播放' }
      : clip === 'B'
        ? { cls: 'sound-card--b', label: '参考音 B', sub: 'B 版提示音 · 可反复播放' }
        : { cls: 'sound-card--x', label: '未知音 X', sub: '与 A 或 B 同源 · 来源锁定前保密' };

    return '' +
      '<div class="sound-card ' + meta.cls + (playing ? ' is-playing' : '') + '">' +
        '<div class="sound-card-label"><span class="clip-tag clip-tag--' + clip.toLowerCase() + '">' + (clip === 'X' ? 'X' : clip) + '</span>' +
          '<div><h3>' + meta.label + '</h3><p>' + meta.sub + '</p></div></div>' +
        '<button type="button" class="play-btn" data-action="play" data-clip="' + clip + '" ' +
          'aria-label="播放' + meta.label + '" aria-pressed="' + playing + '">' +
          (playing ? ICON.stop : ICON.play) +
          '<span class="play-btn-text">' + (playing ? '播放中' : (played ? '再听一次' : '播放')) + '</span>' +
        '</button>' +
        '<div class="sound-card-foot">' +
          (played
            ? '<span class="played-chip">' + ICON.check + '已试听 · 累计 ' + round.replayCounts[clip] + ' 次</span>'
            : '<span class="played-chip played-chip--none">尚未试听</span>') +
        '</div>' +
      '</div>';
  }

  function viewTest() {
    const sheet = C.getSheet(state, ui.sheetId);
    if (!sheet) return '<div class="panel empty-state"><h3>答卷不存在</h3><a class="btn btn-primary" href="#/">回首页</a></div>';
    const i = Math.max(0, Math.min(ui.round, sheet.roundsCount - 1));
    ui.round = i;
    const round = sheet.rounds[i];
    const c = C.roundCounts(sheet);
    const canAnswer = C.canAnswerRound(round);
    const isLast = i === sheet.roundsCount - 1;
    const allDone = c.pending === 0;

    const dots = sheet.rounds.map(function (r, idx) {
      const cls = 'dot-btn dot-btn--' + r.status + (idx === i ? ' dot-btn--current' : '');
      return '<button type="button" class="' + cls + '" data-action="goto-round" data-index="' + idx +
        '" title="第 ' + (idx + 1) + ' 轮 · ' + (ROUND_BADGE[r.status] ? ROUND_BADGE[r.status].text : '') +
        '" aria-label="跳到第 ' + (idx + 1) + ' 轮"></button>';
    }).join('');

    let body;
    if (ui.paused) {
      body = '' +
        '<div class="pause-panel panel">' +
          '<div class="pause-icon">' + ICON.pause + '</div>' +
          '<h2>测试已暂停</h2>' +
          '<p>当前在第 <b>' + (i + 1) + ' / ' + sheet.roundsCount + '</b> 轮，所有判断与试听记录已自动保存在本机。</p>' +
          '<p class="muted">可以随时关闭页面；刷新后会回到这一轮，未知音身份不会重新抽取。</p>' +
          '<div class="pause-actions">' +
            '<button type="button" class="btn btn-primary btn-lg" data-action="resume">' + ICON.play + '继续测试</button>' +
            '<button type="button" class="btn btn-danger-ghost" data-action="ask-abandon">标记为中途放弃</button>' +
          '</div>' +
        '</div>';
    } else {
      const orderChain = round.firstPlayOrder.length
        ? round.firstPlayOrder.map(function (clip) {
            return '<span class="order-chip order-chip--' + clip.toLowerCase() + '">' + clip + '</span>';
          }).join('<span class="order-arrow">→</span>')
        : '<span class="muted">还没有播放记录</span>';

      let skipArea;
      if (ui.skipConfirm === i) {
        skipArea = '<div class="skip-confirm" role="alertdialog">' +
          '<span>确定把第 ' + (i + 1) + ' 轮记为<b>主动跳过</b>吗？该轮不计判断，复核时归入「主动跳过」。</span>' +
          '<div><button type="button" class="btn btn-warning btn-sm" data-action="skip-confirm">确认跳过</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="skip-cancel">取消</button></div></div>';
      } else if (round.status === D.ROUND_STATUS.SKIPPED) {
        skipArea = '<div class="skip-done">' + badgeForRound(round.status) +
          '<button type="button" class="btn btn-link btn-sm" data-action="undo-skip">撤回跳过，继续作答</button></div>';
      } else {
        skipArea = '<button type="button" class="btn btn-warning-ghost btn-sm" data-action="skip-ask">主动跳过本轮</button>';
      }

      body = '' +
        '<section class="round-card panel">' +
          '<div class="round-head">' +
            '<div><h2>第 ' + (i + 1) + ' 轮 <span class="round-total">/ ' + sheet.roundsCount + '</span></h2>' +
            '<p class="muted">先听完 A、B 两个参考音，再听未知音 X，然后给出判断。</p></div>' +
            badgeForRound(round.status) +
          '</div>' +

          '<div class="sound-grid">' +
            soundCardHTML('A', sheet, round) +
            soundCardHTML('B', sheet, round) +
            soundCardHTML('X', sheet, round) +
          '</div>' +

          '<div class="audition-bar">' +
            '<span class="audition-label">首次试听顺序：</span>' + orderChain +
            '<span class="audition-counts">重听次数 A×' + round.replayCounts.A + ' B×' + round.replayCounts.B + ' X×' + round.replayCounts.X + '</span>' +
          '</div>' +

          '<div class="judge-panel">' +
            '<h3>你认为未知音 X 与哪一版相同？</h3>' +
            (canAnswer
              ? ''
              : '<p class="judge-hint">' + ICON.warning + ' 请先把 A、B、X 各播放至少一次（重听不限），再记录判断。</p>') +
            '<div class="choice-row" role="group" aria-label="X 来源判断">' +
              '<button type="button" class="choice-btn choice-btn--a' + (round.choice === 'A' ? ' is-selected' : '') +
                '" data-action="choose" data-choice="A" aria-pressed="' + (round.choice === 'A') + '"' +
                (canAnswer ? '' : ' disabled') + '><span class="choice-letter">A</span><span>X 与 A 相同</span></button>' +
              '<button type="button" class="choice-btn choice-btn--b' + (round.choice === 'B' ? ' is-selected' : '') +
                '" data-action="choose" data-choice="B" aria-pressed="' + (round.choice === 'B') + '"' +
                (canAnswer ? '' : ' disabled') + '><span class="choice-letter">B</span><span>X 与 B 相同</span></button>' +
            '</div>' +
            (round.choice
              ? '<p class="recorded-note">' + ICON.check +
                '<span>已记录判断：<b>X = ' + round.choice + '</b>' +
                (round.lastAnswerAt ? '（' + fmtTime(round.lastAnswerAt) + '）' : '') +
                '；锁定整张答卷前可以更改。</span></p>'
              : '') +
          '</div>' +

          '<div class="round-footer">' +
            '<div class="round-footer-left">' + skipArea + '</div>' +
            '<div class="round-nav">' +
              '<button type="button" class="btn btn-ghost" data-action="prev-round"' + (i === 0 ? ' disabled' : '') + '>← 上一轮</button>' +
              '<button type="button" class="btn btn-primary" data-action="next-round">' + (isLast ? '查看本轮完成情况' : '下一轮 →') + '</button>' +
            '</div>' +
          '</div>' +
        '</section>' +

        (allDone
          ? '<section class="finish-banner panel">' +
              '<div><h3>本组 ' + sheet.roundsCount + ' 轮都已处理完</h3>' +
              '<p>完成 ' + c.answered + ' 轮 · 主动跳过 ' + c.skipped + ' 轮。请到复核视图核对三类记录并锁定答卷；锁定后才会揭晓每轮真实来源。</p></div>' +
              '<button type="button" class="btn btn-primary btn-lg" data-action="open-review">前往复核视图并锁定 →</button>' +
            '</section>'
          : '');
    }

    return '' +
      '<div class="test-view">' +
        '<div class="test-topbar panel">' +
          '<a class="btn btn-ghost btn-sm" href="#/">← 答卷列表</a>' +
          '<div class="test-title"><strong>' + esc(sheet.listener) + '</strong>' +
            '<span class="tag ' + (sheet.kind === 'fixed-demo' ? 'tag-demo' : 'tag-custom') + '">' +
              (sheet.kind === 'fixed-demo' ? '固定演示' : '自定义') + '</span>' +
            '<span class="test-round-pos">第 ' + (i + 1) + ' / ' + sheet.roundsCount + ' 轮</span>' +
          '</div>' +
          '<div class="test-top-actions">' +
            '<button type="button" class="btn btn-ghost btn-sm" data-action="open-review">复核视图</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-action="pause">' + ICON.pause + '暂停</button>' +
          '</div>' +
        '</div>' +
        '<div class="round-dots" aria-label="轮次跳转">' + dots + '</div>' +
        body +
        modalHTML() +
      '</div>';
  }

  /* ---------------- 视图：复核 ---------------- */

  function viewReview() {
    const sheet = C.getSheet(state, ui.sheetId);
    if (!sheet) return '<div class="panel empty-state"><h3>答卷不存在</h3><a class="btn btn-primary" href="#/">回首页</a></div>';

    const c = C.roundCounts(sheet);
    const score = C.scoreOf(sheet);
    const st = C.sheetState(sheet);
    const conformance = C.demoConformance(sheet);

    const options = C.listSheets(state).map(function (s) {
      return '<option value="' + s.id + '"' + (s.id === sheet.id ? ' selected' : '') + '>' +
        esc(s.listener) + ' · ' + (s.kind === 'fixed-demo' ? '固定演示' : '自定义') + ' · ' + C.roundCounts(s).resolved + '/' + s.roundsCount + '</option>';
    }).join('');

    let banners = '';
    if (sheet.abandonedAt) {
      banners += '<div class="banner banner--abandon">' + ICON.warning +
        '<div><b>该听者已中途放弃（永久标记）</b><br>停在第 ' + (sheet.abandonRound || '?') + ' 轮，时间 ' + fmtTime(sheet.abandonedAt) +
        (sheet.abandonNote ? '；备注：' + esc(sheet.abandonNote) : '') +
        '。已答 ' + c.answered + ' 轮原样保留，但本张答卷不计入完成答卷，也不能由其他人接着填写。</div></div>';
    }
    if (sheet.lockedAt) {
      banners += '<div class="banner banner--locked">' + ICON.lock +
        '<div><b>整张答卷已于 ' + fmtTime(sheet.lockedAt) + ' 锁定</b>，每轮真实答案已揭晓，记录只读；如需继续测试请另开一张新答卷。' +
        (sheet.lockNote ? '<br>锁定备注：' + esc(sheet.lockNote) : '') + '</div></div>';
    } else {
      banners += '<div class="banner banner--sealed">' + ICON.lock +
        '<div><b>真相尚未揭晓</b>：当前视图只展示判断与试听记录；点击下方「锁定整张答卷」后，才会显示每轮 X 的真实来源与对错。</div></div>';
    }

    const statCard = function (key, label, value, cls) {
      return '<div class="stat-card stat-card--' + cls + '" data-count="' + key + '">' +
        '<span class="stat-value">' + value + '</span><span class="stat-label">' + label + '</span></div>';
    };

    const tabs = D.REVIEW_FILTERS.map(function (f) {
      const n = f.id === 'all' ? sheet.roundsCount : c[f.id];
      const active = ui.filter === f.id ? ' is-active' : '';
      return '<button type="button" class="filter-tab' + active + '" data-action="filter" data-filter="' + f.id + '">' +
        f.label + '<span class="filter-count">' + n + '</span></button>';
    }).join('');

    const rows = sheet.rounds
      .map(function (r, i) { return { r: r, i: i }; })
      .filter(function (item) {
        if (ui.filter === 'all') return true;
        return item.r.status === ui.filter;
      })
      .map(function (item) {
        const r = item.r;
        const i = item.i;
        const truth = sheet.plan[i].xSide;

        let judgeCell;
        if (r.choice) {
          judgeCell = '<span class="judge-chip judge-chip--' + r.choice.toLowerCase() + '">你的判断 X → ' + r.choice + '</span>' +
            '<div class="cell-sub">' + fmtTime(r.lastAnswerAt || r.answeredAt) + '</div>';
        } else if (r.status === D.ROUND_STATUS.SKIPPED) {
          judgeCell = '<span class="muted">本轮主动跳过，无判断</span>';
        } else {
          judgeCell = '<span class="muted">未作答</span>';
        }

        const seqChips = r.playEvents.length
          ? '<div class="seq-scroll">' + r.playEvents.map(function (e) {
              return '<span class="seq-chip seq-chip--' + e.clip.toLowerCase() + '" title="' + fmtTime(e.at) + '">' + e.clip + '</span>';
            }).join('<span class="seq-sep">·</span>') + '</div>'
          : '<span class="muted">无播放记录</span>';

        let truthCell;
        if (sheet.lockedAt) {
          let result;
          if (r.status === D.ROUND_STATUS.ANSWERED) {
            result = r.choice === truth
              ? '<span class="result result--ok">' + ICON.check + ' 判断一致</span>'
              : '<span class="result result--bad">' + ICON.warning + ' 判断不一致</span>';
          } else if (r.status === D.ROUND_STATUS.SKIPPED) {
            result = '<span class="result result--skip">主动跳过 · 未判对错</span>';
          } else {
            result = '<span class="result result--pending">未答 · 未判对错</span>';
          }
          truthCell = '<div class="truth-revealed"><span class="truth-badge truth-badge--' + truth.toLowerCase() + '" data-truth="' + truth + '">真实 X = ' + truth + '</span>' + result + '</div>';
        } else {
          truthCell = '<span class="truth-masked">' + ICON.lock + '锁定后显示真实来源</span>';
        }

        const logRows = r.playEvents.map(function (e) {
          return '<tr><td>#' + e.seq + '</td><td><span class="seq-chip seq-chip--' + e.clip.toLowerCase() + '">' + e.clip + '</span></td><td>' + fmtTime(e.at) + '</td></tr>';
        }).join('');
        const historyRows = r.history.length
          ? r.history.map(function (h) {
              return '<tr><td><span class="judge-chip judge-chip--' + h.choice.toLowerCase() + '">' + h.choice + '</span></td><td>' + fmtTime(h.at) + '</td></tr>';
            }).join('')
          : '<tr><td colspan="2" class="muted">无</td></tr>';

        return '' +
          '<article class="review-row panel" data-round="' + i + '" data-status="' + r.status + '">' +
            '<div class="review-row-head">' +
              '<div class="review-round-no">第 ' + (i + 1) + ' 轮</div>' +
              badgeForRound(r.status) +
              (r.abandonedHere ? '<span class="badge badge-abandon">放弃点</span>' : '') +
            '</div>' +
            '<div class="review-grid">' +
              '<div class="review-cell"><div class="cell-label">判断</div>' + judgeCell + '</div>' +
              '<div class="review-cell"><div class="cell-label">试听顺序（共 ' + r.playEvents.length + ' 次播放）</div>' +
                seqChips +
                '<div class="cell-sub">首次顺序：' + (r.firstPlayOrder.length ? r.firstPlayOrder.join(' → ') : '—') +
                '；重听 A×' + r.replayCounts.A + ' / B×' + r.replayCounts.B + ' / X×' + r.replayCounts.X + '</div>' +
              '</div>' +
              '<div class="review-cell review-cell--truth"><div class="cell-label">真实来源</div>' + truthCell + '</div>' +
            '</div>' +
            '<details class="review-details"><summary>查看播放与作答明细</summary>' +
              '<div class="detail-grid">' +
                '<div><h4>播放事件流水</h4><table class="log-table"><thead><tr><th>序号</th><th>片段</th><th>时间</th></tr></thead><tbody>' + logRows + '</tbody></table></div>' +
                '<div><h4>判断变更历史</h4><table class="log-table"><thead><tr><th>选择</th><th>时间</th></tr></thead><tbody>' + historyRows + '</tbody></table>' +
                '<h4>轮次参数</h4><p class="cell-sub">动机种子 ' + sheet.plan[i].motifSeed + '；X 计划身份在锁定后随真相列揭晓。</p></div>' +
              '</div>' +
            '</details>' +
          '</article>';
      })
      .join('');

    let lockPanel;
    if (!sheet.lockedAt) {
      const unresolvedWarning = c.pending > 0
        ? '<p class="lock-warning">' + ICON.warning + ' 还有 <b>' + c.pending + '</b> 轮处于「未答」。锁定后这些轮仍计为未答，且整张答卷不能再修改。</p>'
        : '<p class="lock-ok-note">' + ICON.check + ' 全部轮次均已处理（完成 ' + c.answered + ' · 跳过 ' + c.skipped + '），可以锁定揭晓。</p>';
      lockPanel = '<section class="panel lock-panel">' +
        '<h2>锁定整张答卷</h2>' +
        unresolvedWarning +
        '<p class="muted">锁定是复核动作：锁定后每轮显示 X 的真实 A/B 来源、判断对错，以及 A/B 两套声音的设计说明；记录变为只读，之后只能另开一张新测试。</p>' +
        '<button type="button" class="btn btn-primary btn-lg" data-action="lock-ask">' + ICON.lock + '锁定整张答卷并揭晓答案</button>' +
      '</section>';
    } else {
      const conf = conformance
        ? '<div class="conformance"><h4>固定演示顺序核验</h4><ul>' +
            '<li class="' + (conformance.seedMatches ? 'ok' : 'bad') + '">种子为固定值 ' + D.FIXED_DEMO_SEED + '：' + (conformance.seedMatches ? '一致' : '不一致') + '</li>' +
            '<li class="' + (conformance.lengthMatches ? 'ok' : 'bad') + '">轮数 8：' + (conformance.lengthMatches ? '符合' : '不符') + '</li>' +
            '<li class="' + (conformance.balanced ? 'ok' : 'bad') + '">X 平衡（A×' + conformance.counts.A + ' / B×' + conformance.counts.B + '）：' + (conformance.balanced ? '严格等量' : '不等量') + '</li>' +
            '<li class="' + (conformance.planMatchesCanonical ? 'ok' : 'bad') + '">与标准固定计划逐轮一致（含每轮动机种子）：' + (conformance.planMatchesCanonical ? '一致' : '不一致') + '</li>' +
          '</ul></div>'
        : '';
      lockPanel = '<section class="panel lock-panel lock-panel--done">' +
        '<div class="lock-done-actions">' +
          '<button type="button" class="btn btn-ghost" data-action="export-sheet">导出该答卷 JSON</button>' +
          '<button type="button" class="btn btn-primary btn-lg" data-action="new-from-locked">单独开一张新测试 →</button>' +
        '</div>' +
        conf +
        '<section class="reveal-panel"><h2>揭晓：A / B 是哪两版声音</h2><div class="reveal-grid">' +
          ['A', 'B'].map(function (side) {
            const v = D.VERSIONS[side];
            return '<article class="reveal-card" style="--reveal-color:' + v.color + ';--reveal-soft:' + v.soft + '">' +
              '<h3><span class="reveal-letter">' + side + '</span>' + esc(v.name) + '</h3>' +
              '<p class="reveal-tagline">' + esc(v.tagline) + '</p>' +
              '<p>' + esc(v.revealDesc) + '</p></article>';
          }).join('') +
        '</div>' +
        '<p class="muted">本轮判断成绩：答对 <b>' + score.correct + '</b> / 已判 <b>' + score.judged + '</b> 轮' +
          (score.skipped ? '，主动跳过 ' + score.skipped + ' 轮' : '') + '（跳过不计入分母）。</p>' +
        '</section>' +
      '</section>';
    }

    return '' +
      '<div class="review-view">' +
        '<div class="review-topbar">' +
          '<a class="btn btn-ghost btn-sm" href="#/">← 答卷列表</a>' +
          '<h1>复核视图</h1>' +
          '<label class="sheet-switch">切换答卷：' +
            '<select id="review-sheet-select" aria-label="切换答卷">' + options + '</select>' +
          '</label>' +
        '</div>' +

        '<section class="panel review-meta">' +
          '<div><span class="meta-label">听者</span><strong>' + esc(sheet.listener) + '</strong></div>' +
          '<div><span class="meta-label">类型</span><strong>' + (sheet.kind === 'fixed-demo' ? '固定 8 轮演示' : '自定义测试') + '</strong></div>' +
          '<div><span class="meta-label">种子</span><code>' + sheet.seed + '</code></div>' +
          '<div><span class="meta-label">状态</span>' + badgeForState(sheet) + '</div>' +
          '<div><span class="meta-label">创建</span><span>' + fmtTime(sheet.createdAt) + '</span></div>' +
          '<div><span class="meta-label">最近更新</span><span>' + fmtTime(sheet.updatedAt) + '</span></div>' +
        '</section>' +

        banners +

        '<section class="review-stats">' +
          statCard('answered', '完成（已记录判断）', c.answered, 'ok') +
          statCard('pending', '未答', c.pending, 'pending') +
          statCard('skipped', '主动跳过', c.skipped, 'skip') +
          statCard('total', '总轮数', c.total, 'total') +
          (sheet.lockedAt ? statCard('score', '判断正确 / 已判', score.correct + ' / ' + score.judged, 'score') : '') +
        '</section>' +

        '<div class="filter-tabs" role="tablist" aria-label="按轮次状态筛选">' + tabs + '</div>' +

        '<div class="round-list">' + (rows || '<div class="panel empty-state"><h3>该分类下没有轮次</h3></div>') + '</div>' +

        lockPanel +
        modalHTML() +
      '</div>';
  }

  /* ---------------- 弹窗 ---------------- */

  function modalHTML() {
    if (!ui.modal) return '';
    if (ui.modal.type === 'abandon') {
      return '<div class="modal-overlay" data-action="modal-cancel">' +
        '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title" data-stop>' +
          '<h2 id="modal-title">' + ICON.warning + ' 标记为中途放弃？</h2>' +
          '<p>这会给当前答卷打上<b>永久放弃标记</b>：已答的轮次保留可查，但整张答卷不会计入完成答案，' +
          '也不能由另一位听者接着填写；之后只能在复核视图查看或锁定归档。</p>' +
          '<label class="field"><span>放弃原因（可选，会记入复核记录）</span>' +
            '<textarea id="abandon-note" rows="2" maxlength="500" placeholder="例如：耳机没电了 / 临时有事"></textarea></label>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost" data-action="modal-cancel">继续测试</button>' +
            '<button type="button" class="btn btn-danger" data-action="abandon-confirm">确认标记放弃</button>' +
          '</div>' +
        '</div></div>';
    }
    if (ui.modal.type === 'lock') {
      const sheet = C.getSheet(state, ui.sheetId);
      const c = sheet ? C.roundCounts(sheet) : null;
      return '<div class="modal-overlay" data-action="modal-cancel">' +
        '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title" data-stop>' +
          '<h2 id="modal-title">' + ICON.lock + ' 锁定整张答卷？</h2>' +
          (c ? '<p>当前记录：完成 <b>' + c.answered + '</b> 轮 · 主动跳过 <b>' + c.skipped + '</b> 轮 · 未答 <b>' + c.pending + '</b> 轮。</p>' : '') +
          '<p>锁定后：每轮 X 的真实 A/B 来源、判断对错立即揭晓；所有判断与试听记录变为只读，不能再修改或补填。' +
          '已锁定的答卷只能<b>另开一张新测试</b>。</p>' +
          '<label class="field"><span>锁定备注（可选）</span>' +
            '<input id="lock-note" type="text" maxlength="500" placeholder="例如：复核人 张工 · 2026-12-03"></label>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost" data-action="modal-cancel">再检查一下</button>' +
            '<button type="button" class="btn btn-primary" data-action="lock-confirm">确认锁定并揭晓</button>' +
          '</div>' +
        '</div></div>';
    }
    if (ui.modal.type === 'clear') {
      return '<div class="modal-overlay" data-action="modal-cancel">' +
        '<div class="modal-card" role="dialog" aria-modal="true" aria-modal="true" data-stop>' +
          '<h2>清空本机全部答卷数据？</h2>' +
          '<p>将删除这台浏览器里的所有答卷、判断、试听流水与锁定记录，且不可恢复。建议先「导出全部 JSON」留档。</p>' +
          '<div class="modal-actions">' +
            '<button type="button" class="btn btn-ghost" data-action="modal-cancel">取消</button>' +
            '<button type="button" class="btn btn-danger" data-action="clear-confirm">全部清空</button>' +
          '</div>' +
        '</div></div>';
    }
    return '';
  }

  function render() {
    if (ui.route === 'test') app.innerHTML = viewTest();
    else if (ui.route === 'review') app.innerHTML = viewReview();
    else app.innerHTML = viewHome();
  }

  /* ---------------- 动作处理 ---------------- */

  function currentSheet() {
    return ui.sheetId ? C.getSheet(state, ui.sheetId) : null;
  }

  function createFromForm() {
    const nameEl = document.getElementById('listener-name');
    const roundsEl = document.getElementById('rounds-select');
    const seedEl = document.getElementById('seed-input');
    const name = nameEl ? nameEl.value.trim() : '';
    const rounds = roundsEl ? parseInt(roundsEl.value, 10) : D.DEFAULT_ROUNDS;
    const seedRaw = seedEl ? seedEl.value.trim() : '';
    let seed;
    if (seedRaw) {
      if (!/^\d{1,10}$/.test(seedRaw)) {
        showToast('种子需是 0–4294967295 的整数，或留空随机');
        return;
      }
      seed = Number(seedRaw);
      if (seed > 4294967295) {
        showToast('种子超出范围（最大 4294967295）');
        return;
      }
    }
    const existing = C.listSheets(state).length;
    const sheet = C.createSheet(state, {
      listener: name || ('同事 ' + (existing + 1)),
      rounds: rounds,
      seed: seedRaw ? seed : undefined,
      kind: 'custom'
    });
    persist();
    showToast('已为「' + sheet.listener + '」创建 ' + sheet.roundsCount + ' 轮测试');
    location.hash = '#/test/' + sheet.id;
  }

  document.addEventListener('submit', function (e) {
    if (e.target && e.target.id === 'new-test-form') {
      e.preventDefault();
      createFromForm();
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'review-sheet-select') {
      location.hash = '#/review/' + e.target.value;
    }
  });

  document.addEventListener('click', function (e) {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    // 点弹窗遮罩空白处关闭（点卡片内部不关闭；卡片是遮罩的子节点，
    // closest 会把卡片内点击也归到遮罩动作，所以必须比较 e.target）。
    if (action === 'modal-cancel') {
      if (el.classList.contains('modal-overlay')) {
        if (e.target === el) {
          ui.modal = null;
          render();
        }
      } else {
        ui.modal = null;
        render();
      }
      return;
    }

    switch (action) {
      case 'start-demo': {
        const nameEl = document.getElementById('listener-name');
        const name = nameEl ? nameEl.value.trim() : '';
        const sheet = C.createSheet(state, {
          listener: name || '演示听者',
          rounds: D.DEMO_ROUNDS,
          seed: D.FIXED_DEMO_SEED,
          kind: 'fixed-demo'
        });
        persist();
        showToast('固定演示已开始：种子 ' + D.FIXED_DEMO_SEED + '，8 轮（4A/4B）');
        location.hash = '#/test/' + sheet.id;
        break;
      }

      case 'focus-new-listener': {
        const nameEl = document.getElementById('listener-name');
        if (nameEl) {
          nameEl.value = '同事 ' + (C.listSheets(state).length + 1);
          nameEl.focus();
          document.getElementById('new-test').scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        break;
      }

      case 'export-all': {
        downloadJSON('ab-cue-all-' + dateStamp() + '.json', C.serializeState(state));
        showToast('已导出全部答卷 JSON');
        break;
      }

      case 'clear-data': {
        ui.modal = { type: 'clear' };
        render();
        break;
      }

      case 'clear-confirm': {
        C.wipeState(storage);
        state = C.loadState(storage);
        ui.modal = null;
        ui.sheetId = null;
        ui.route = 'home';
        location.hash = '#/';
        render();
        showToast('本机数据已清空');
        break;
      }

      case 'play': {
        const sheet = currentSheet();
        if (!sheet || ui.route !== 'test' || ui.paused) return;
        const i = ui.round;
        const clip = el.dataset.clip;
        C.recordPlay(sheet, i, clip);
        persist();
        const key = clip + ':' + i;
        ui.playingKey = key;
        render();
        A.playClip(sheet, i, clip).then(function (info) {
          const wait = Math.max(1000, Math.min((info.durationMs || 1500) + 300, 6000));
          setTimeout(function () {
            if (ui.playingKey === key) {
              ui.playingKey = null;
              if (ui.route === 'test') render();
            }
          }, wait);
        }).catch(function (err) {
          ui.playingKey = null;
          showToast('音频播放失败：' + ((err && err.message) || err));
          render();
        });
        break;
      }

      case 'choose': {
        const sheet = currentSheet();
        if (!sheet) return;
        const choice = el.dataset.choice;
        const result = C.recordAnswer(sheet, ui.round, choice);
        if (!result.ok) {
          if (result.reason === 'not_auditioned') showToast('请先把 A、B、X 各听一遍再判断');
          else if (result.reason === 'sheet_terminal') showToast('答卷已锁定或已放弃，不能修改');
          return;
        }
        persist();
        render();
        break;
      }

      case 'skip-ask': {
        ui.skipConfirm = ui.round;
        render();
        break;
      }

      case 'skip-cancel': {
        ui.skipConfirm = null;
        render();
        break;
      }

      case 'skip-confirm': {
        const sheet = currentSheet();
        if (!sheet) return;
        C.recordSkip(sheet, ui.round);
        ui.skipConfirm = null;
        persist();
        render();
        showToast('本轮已记为主动跳过');
        break;
      }

      case 'undo-skip': {
        const sheet = currentSheet();
        if (!sheet) return;
        C.undoSkip(sheet, ui.round);
        persist();
        render();
        break;
      }

      case 'goto-round': {
        const sheet = currentSheet();
        if (!sheet) return;
        const idx = Number(el.dataset.index);
        C.enterRound(sheet, idx, 'dot');
        ui.round = C.getSheet(state, sheet.id).currentIndex;
        persist();
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      }

      case 'prev-round': {
        const sheet = currentSheet();
        if (!sheet || ui.round === 0) return;
        C.enterRound(sheet, ui.round - 1, 'prev');
        ui.round = sheet.currentIndex;
        persist();
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      }

      case 'next-round': {
        const sheet = currentSheet();
        if (!sheet) return;
        if (ui.round >= sheet.roundsCount - 1) {
          location.hash = '#/review/' + sheet.id;
          return;
        }
        C.enterRound(sheet, ui.round + 1, 'next');
        ui.round = sheet.currentIndex;
        persist();
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        break;
      }

      case 'open-review': {
        const sheet = currentSheet();
        if (sheet) location.hash = '#/review/' + sheet.id;
        break;
      }

      case 'pause': {
        const sheet = currentSheet();
        if (!sheet) return;
        A.stopAll();
        ui.playingKey = null;
        ui.paused = true;
        C.markPause(sheet);
        persist();
        render();
        break;
      }

      case 'resume': {
        const sheet = currentSheet();
        if (!sheet) return;
        ui.paused = false;
        C.markResume(sheet);
        persist();
        render();
        break;
      }

      case 'ask-abandon': {
        ui.modal = { type: 'abandon' };
        render();
        break;
      }

      case 'abandon-confirm': {
        const sheet = currentSheet();
        if (!sheet) return;
        const noteEl = document.getElementById('abandon-note');
        const result = C.abandonSheet(sheet, noteEl ? noteEl.value : '');
        if (!result.ok) {
          showToast('该答卷不能标记放弃（可能已锁定或已标记）');
          ui.modal = null;
          render();
          return;
        }
        persist();
        ui.modal = null;
        ui.paused = false;
        A.stopAll();
        showToast('已留下中途放弃标记，该答卷不能继续填写');
        location.hash = '#/review/' + sheet.id;
        break;
      }

      case 'filter': {
        ui.filter = el.dataset.filter || 'all';
        render();
        break;
      }

      case 'lock-ask': {
        ui.modal = { type: 'lock' };
        render();
        break;
      }

      case 'lock-confirm': {
        const sheet = currentSheet();
        if (!sheet) return;
        const noteEl = document.getElementById('lock-note');
        const result = C.lockSheet(sheet, noteEl ? noteEl.value : '');
        if (!result.ok) {
          showToast('答卷已锁定，无需重复操作');
          ui.modal = null;
          render();
          return;
        }
        persist();
        ui.modal = null;
        render();
        showToast('答卷已锁定，每轮真实答案已揭晓');
        break;
      }

      case 'export-sheet': {
        const sheet = currentSheet();
        if (!sheet) return;
        downloadJSON('ab-cue-sheet-' + sheet.id + '.json', C.serializeState(C.sheetExport(sheet)));
        showToast('已导出该答卷 JSON（含真实答案与完整试听流水）');
        break;
      }

      case 'new-from-locked': {
        const sheet = currentSheet();
        if (!sheet) return;
        const next = C.createSheet(state, {
          listener: sheet.listener,
          rounds: sheet.roundsCount,
          kind: sheet.kind === 'fixed-demo' ? 'fixed-demo' : 'custom',
          seed: sheet.kind === 'fixed-demo' ? D.FIXED_DEMO_SEED : undefined
        });
        persist();
        showToast('已单独开一张新测试，与锁定答卷互不影响');
        location.hash = '#/test/' + next.id;
        break;
      }

      default:
        break;
    }
  });

  // 暴露给自动化核验 / 控制台调试（不是界面真相来源，仅读取同一份持久化状态）。
  window.AB_APP = {
    getState: function () { return state; },
    getUI: function () { return ui; },
    render: render,
    handleRoute: handleRoute
  };

  // 启动：默认首页；带 hash 时由 handleRoute 处理。
  handleRoute();
})();
