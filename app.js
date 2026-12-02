/* 手轮演示板应用层: 状态、持久化、渲染、交互 */
(function () {
  'use strict';
  const E = window.HWEngine;
  const STORE_KEY = 'handwheel-demo-v1';

  /* ---------------- 状态 ---------------- */

  const defaultState = () => ({
    params: { b: 2, T: 20 },                 // 当前机构参数
    init: { s: 0, H: 0, gap: '+' },         // 已知起点
    actions: [],                            // 主动作线 [{id, delta}]
    head: -1,                               // 已确认到第几步(-1 = 起点)
    branches: [],                           // 分支归档
    zero: { dH: 0, dS: 0 },                 // 显示零点偏移(只影响显示)
    alt: { b: 3, T: 20, on: false },        // 临时试走参数
    nextId: 1
  });

  let S = loadState() || defaultState();
  let inputMode = 'whole';

  function loadState() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.params || !Array.isArray(data.actions)) return null;
      return Object.assign(defaultState(), data);
    } catch (e) { return null; }
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch (e) {}
    }, 120);
  }

  /* ---------------- 派生计算 ---------------- */

  // 起点齿隙选择 -> 引擎 gap 参数(奇数空程时中间态取整到最近格)
  const gapValue = (gap, b) => gap === 'mid' ? Math.round(b / 2) : gap;

  // 当前参数下的起点物理状态
  function initialState() {
    return E.makeInitial({
      backlash: S.params.b,
      travel: S.params.T,
      s0: S.init.s,
      H0: S.init.H,
      gap: gapValue(S.init.gap, S.params.b)
    });
  }

  // 主动作线完整重放快照(0 = 起点)
  function mainSnaps() {
    return E.replay(initialState(), S.actions, S.params.b, S.params.T);
  }

  // 当前 HEAD 处的物理状态
  function headState() {
    return mainSnaps()[S.head + 1];
  }

  // 显示值 = 物理值 + 零点偏移
  const dispH = (H) => H + S.zero.dH;
  const dispS = (s) => s + S.zero.dS;

  /* ---------------- DOM 快捷方式 ---------------- */

  const $ = (id) => document.getElementById(id);
  const fmt = (n) => (n > 0 ? '+' : '') + n;

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  /* ---------------- 渲染 ---------------- */

  function render() {
    const snaps = mainSnaps();
    const cur = snaps[S.head + 1];
    const prev = snaps[S.head] || snaps[0];

    // 读数瓦片
    $('val-H').innerHTML = `${dispH(cur.H)}<span class="unit"> 格</span>`;
    $('val-s').innerHTML = `${dispS(cur.s)}<span class="unit"> 格</span>`;
    const dH = cur.H - prev.H, dS = cur.s - prev.s;
    $('val-H-delta').innerHTML = S.head >= 0
      ? `本步 <span class="${dH >= 0 ? 'up' : 'down'}">${fmt(dH)}</span> · 尝试量` : '起点';
    $('val-s-delta').innerHTML = S.head >= 0
      ? `本步 <span class="${dS >= 0 ? 'up' : 'down'}">${fmt(dS)}</span> · 实际移动` : '起点';

    // 剩余行程
    $('val-rem-plus').innerHTML = `${S.params.T - cur.s}<span class="unit"> 格</span>`;
    $('val-rem-minus').innerHTML = `${cur.s}<span class="unit"> 格</span>`;

    // 状态徽章
    renderBadges(cur);

    // 手轮角度: 每格 30°, 正转顺时针
    const angle = (cur.H % 12) * 30;
    $('wheel-rotor').style.transform = `rotate(${angle}deg)`;
    $('wheel-center-txt').textContent = dispH(cur.H);

    // 位置尺
    const pct = S.params.T === 0 ? 0 : (cur.s / S.params.T) * 100;
    $('ruler-fill').style.width = pct + '%';
    $('ruler-knob').style.left = pct + '%';
    $('ruler-end-label').textContent = S.params.T;
    renderRulerTicks();

    // 齿隙槽: 螺母 x 在 [0, b] 内的相对位置
    const b = S.params.b;
    const nutPct = b === 0 ? 100 : (cur.x / b) * 100;
    $('slot-nut').style.left = `calc(${nutPct}% - 7px)`;
    $('gap-left').textContent = cur.x;
    $('gap-right').textContent = b - cur.x;

    // 动作记录表
    renderLog(snaps);

    // 试走结果
    if (S.alt.on) renderAlt(snaps);
    else $('alt-result').innerHTML = '';

    // 参数输入框同步(不打断正在输入的焦点)
    syncInput('param-b', S.params.b);
    syncInput('param-t', S.params.T);
    syncInput('init-s', S.init.s);
    syncInput('init-h', S.init.H);
    syncInput('alt-b', S.alt.b);
    syncInput('alt-t', S.alt.T);
    $('init-gap').value = S.init.gap;

    $('head-hint').textContent = S.actions.length === 0
      ? '还没有动作。从已知起点开始试转, 整段或逐格都行。'
      : `当前停在第 ${S.head + 1} / ${S.actions.length} 步, 后续 ${S.actions.length - 1 - S.head} 步已被新走向替代(见下方分支归档)。`;
  }

  function syncInput(id, val) {
    const el = $(id);
    if (document.activeElement !== el) el.value = val;
  }

  function renderBadges(cur) {
    const box = $('badges');
    const items = [];
    if (cur.engaged === '+') {
      items.push(['badge plus', '◆', '贴正转壁 · 正转直接带滑块']);
    } else if (cur.engaged === '-') {
      items.push(['badge minus', '◇', '贴反转壁 · 反转直接带滑块']);
    } else {
      const toWall = Math.min(cur.x, cur.backlash - cur.x);
      items.push(['badge float', '◌', `齿隙悬空 · 任一方向再转 ${toWall} 格内仍走空程`]);
    }
    if (cur.hitStop) items.push(['badge stop', '■', `本步 ${cur.blocked} 格顶在止挡(手轮转了, 滑块没动)`]);
    box.innerHTML = items.map(([cls, ico, txt]) =>
      `<span class="badge ${cls}"><span class="ico">${ico}</span>${txt}</span>`).join('');
  }

  function renderRulerTicks() {
    const box = $('ruler-ticks');
    const T = S.params.T;
    const step = T <= 10 ? 1 : T <= 40 ? 5 : T <= 100 ? 10 : Math.ceil(T / 10);
    let html = '';
    for (let v = 0; v <= T; v += step) {
      const pct = (v / T) * 100;
      html += `<span style="left:${pct}%"><i>${dispS(v)}</i></span>`;
    }
    box.innerHTML = html;
  }

  function renderLog(snaps) {
    const body = $('log-body');
    let html = '';

    // 起点行
    const s0 = snaps[0];
    html += `<tr class="row-head ${S.head === -1 ? 'active' : ''}" data-head="-1">
      <td>0</td><td><span class="tag">起点</span></td><td class="num">—</td><td class="num">—</td>
      <td class="num">—</td><td class="num">—</td>
      <td class="num">${dispH(s0.H)}</td><td class="num">${dispS(s0.s)}</td><td></td></tr>`;

    const altSnaps = S.alt.on ? E.replay(initialState(), S.actions, S.alt.b, S.alt.T) : null;
    const divAt = altSnaps ? E.firstDivergence(snaps, altSnaps) : -1;

    S.actions.forEach((a, i) => {
      const p = snaps[i + 1];
      const isHead = S.head === i;
      const isFuture = i > S.head;
      const dirCls = a.delta >= 0 ? 'dir-fwd' : 'dir-rev';
      const dirTxt = a.delta >= 0 ? '正转' : '反转';
      const tags = [];
      if (p.free > 0) tags.push(`<span class="tag free">空程 ${p.free}</span>`);
      if (p.moved > 0) tags.push(`<span class="tag move">实移 ${p.moved}</span>`);
      if (p.blocked > 0) tags.push(`<span class="tag stop">止挡 ${p.blocked}</span>`);
      const diff = altSnaps && divAt > 0 && i + 1 >= divAt;
      html += `<tr class="row-head ${isHead ? 'active' : ''} ${diff ? 'alt-diff' : ''}" data-head="${i}"
          style="${isFuture ? 'opacity:.55' : ''}" title="${isFuture ? '已被替代的旧走向, 点击可回到此步' : '点击回到此步继续'}">
        <td>${i + 1}</td>
        <td><span class="${dirCls}">${dirTxt}</span></td>
        <td class="num"><input type="number" class="delta-input" value="${a.delta}" data-edit="${a.id}" aria-label="修改第 ${i + 1} 笔格数"></td>
        <td class="num">${p.free || ''}</td>
        <td class="num">${p.moved || ''}</td>
        <td class="num">${p.blocked || ''}</td>
        <td class="num">${dispH(p.H)}</td>
        <td class="num">${dispS(p.s)}</td>
        <td>${tags.join(' ')}</td></tr>`;
    });

    body.innerHTML = html;

    // 行点击: 回到该步
    body.querySelectorAll('tr.row-head').forEach((tr) => {
      tr.addEventListener('click', (ev) => {
        if (ev.target.dataset.edit) return;        // 点输入框不触发回退
        const h = +tr.dataset.head;
        if (h === S.head) return;
        branchFrom(h);
      });
    });
    // 行内编辑: 改一笔后从该笔重算
    body.querySelectorAll('input[data-edit]').forEach((inp) => {
      inp.addEventListener('click', (ev) => ev.stopPropagation());
      inp.addEventListener('change', () => {
        const id = +inp.dataset.edit;
        const idx = S.actions.findIndex((a) => a.id === id);
        const v = parseInt(inp.value, 10);
        if (Number.isNaN(v) || v === 0 || idx > S.head) {
          toast('请输入非零整数, 且只能改当前步及之前的记录');
          render();
          return;
        }
        editAction(idx, v);
      });
    });

    renderBranches();
  }

  function renderBranches() {
    const box = $('branch-area');
    if (S.branches.length === 0) { box.innerHTML = ''; return; }
    let html = '<h2 style="margin-bottom:8px"><span class="dot" style="background:var(--orange)"></span>历史分支(改线前测过的点, 只读可回看)</h2>';
    S.branches.forEach((br) => {
      const snaps = E.replay(
        E.makeInitial({ backlash: br.params.b, travel: br.params.T, s0: br.init.s, H0: br.init.H, gap: gapValue(br.init.gap, br.params.b) }),
        br.actions, br.params.b, br.params.T);
      html += `<table class="log-table" style="margin-bottom:10px">
        <thead><tr class="branch-head"><td colspan="9">
          分支「${br.label}」· 从原第 ${br.at + 1} 步处分出 · 空程 ${br.params.b} / 行程 ${br.params.T}
          <button class="small ghost" data-branch-view="${br.id}" style="float:right">查看终点读数</button>
          <button class="small ghost danger" data-branch-del="${br.id}" style="float:right">删除</button>
        </td></tr></thead><tbody>`;
      br.actions.forEach((a, i) => {
        const p = snaps[i + 1];
        const dirCls = a.delta >= 0 ? 'dir-fwd' : 'dir-rev';
        html += `<tr class="branch-row">
          <td>${i + 1}</td>
          <td><span class="${dirCls}">${a.delta >= 0 ? '正转' : '反转'}</span></td>
          <td class="num">${fmt(a.delta)}</td>
          <td class="num">${p.free || ''}</td><td class="num">${p.moved || ''}</td><td class="num">${p.blocked || ''}</td>
          <td class="num">${p.H + br.zero.dH}</td><td class="num">${p.s + br.zero.dS}</td><td></td></tr>`;
      });
      const last = snaps[snaps.length - 1];
      html += `<tr class="branch-row active-branch"><td colspan="6">分支终点</td>
        <td class="num">${last.H + br.zero.dH}</td><td class="num">${last.s + br.zero.dS}</td><td></td></tr>`;
      html += '</tbody></table>';
    });
    box.innerHTML = html;
    box.querySelectorAll('[data-branch-del]').forEach((btn) => btn.addEventListener('click', () => {
      S.branches = S.branches.filter((x) => x.id !== +btn.dataset.branchDel);
      save(); render();
    }));
    box.querySelectorAll('[data-branch-view]').forEach((btn) => btn.addEventListener('click', () => {
      const br = S.branches.find((x) => x.id === +btn.dataset.branchView);
      const snaps = E.replay(
        E.makeInitial({ backlash: br.params.b, travel: br.params.T, s0: br.init.s, H0: br.init.H, gap: gapValue(br.init.gap, br.params.b) }),
        br.actions, br.params.b, br.params.T);
      const last = snaps[snaps.length - 1];
      toast(`分支终点: 手轮 ${last.H + br.zero.dH} 格, 滑块 ${last.s + br.zero.dS} 格`);
    }));
  }

  function renderAlt(mainSnaps) {
    const box = $('alt-result');
    const altSnaps = E.replay(initialState(), S.actions, S.alt.b, S.alt.T);
    const a = altSnaps[altSnaps.length - 1];
    const m = mainSnaps[mainSnaps.length - 1];
    const divAt = E.firstDivergence(mainSnaps, altSnaps);
    let note;
    if (S.actions.length === 0) {
      note = '<div class="hint" style="margin-top:8px">还没有动作, 先在左侧试转再试走。</div>';
    } else if (divAt < 0) {
      note = '<div class="same-note">两套方案读数全程一致, 该组动作区分不出空程差异。</div>';
    } else {
      const act = S.actions[divAt - 1];
      note = `<div class="diverge-note">从第 ${divAt} 笔(${act.delta >= 0 ? '正转' : '反转'} ${Math.abs(act.delta)} 格)开始不同 →</div>`;
    }
    box.innerHTML = `
      <div class="kv">
        <span class="k">试走终点 手轮</span><span class="v">${dispH(a.H)} 格</span>
        <span class="k">试走终点 滑块</span><span class="v">${dispS(a.s)} 格</span>
        <span class="k">当前方案终点</span><span class="v">${dispS(m.s)} 格</span>
        <span class="k">滑块差值</span><span class="v">${fmt(a.s - m.s)} 格</span>
      </div>${note}`;
  }

  /* ---------------- 动作编辑 ---------------- */

  // 把当前 HEAD 之后的旧走向归档为分支
  function branchFrom(newHead) {
    if (newHead < S.head) {
      const cut = S.actions.slice(newHead + 1);
      if (cut.length > 0) {
        S.branches.unshift({
          id: S.nextId++,
          at: newHead,
          label: `回到第 ${newHead + 1} 步 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
          init: JSON.parse(JSON.stringify(S.init)),
          params: JSON.parse(JSON.stringify(S.params)),
          actions: JSON.parse(JSON.stringify(cut)),
          zero: JSON.parse(JSON.stringify(S.zero)),
          created: Date.now()
        });
      }
    }
    S.head = newHead;
    S.actions = S.actions.slice(0, newHead + 1);
    save(); render();
  }

  // 修改中间一笔: 该笔之后全部归档, 从该笔重算
  function editAction(idx, newDelta) {
    branchFrom(idx);                       // 归档 idx 之后的旧线, HEAD 停在 idx
    S.actions[idx] = { id: S.actions[idx].id, delta: newDelta };
    S.head = idx;
    save(); render();
    toast(`第 ${idx + 1} 笔已改为 ${fmt(newDelta)} 格, 之后从该笔重算`);
  }

  function addTurn(delta) {
    if (delta === 0) { toast('转动格数不能为 0'); return; }
    S.actions = S.actions.slice(0, S.head + 1);
    S.actions.push({ id: S.nextId++, delta });
    S.head = S.actions.length - 1;
    save(); render();
    flashRow(S.head, delta >= 0);
  }

  // 逐格: 把一段拆成 |delta| 笔, 每笔 ±1
  function addTurnSegmented(delta) {
    if (delta === 0) { toast('转动格数不能为 0'); return; }
    const unit = delta > 0 ? 1 : -1;
    S.actions = S.actions.slice(0, S.head + 1);
    for (let i = 0; i < Math.abs(delta); i++) {
      S.actions.push({ id: S.nextId++, delta: unit });
    }
    S.head = S.actions.length - 1;
    save(); render();
    flashRow(S.head, delta >= 0);
  }

  function flashRow(idx, fwd) {
    requestAnimationFrame(() => {
      const tr = document.querySelector(`tr.row-head[data-head="${idx}"]`);
      if (tr) tr.classList.add(fwd ? 'flash' : 'flash-rev');
    });
  }

  /* ---------------- 事件绑定 ---------------- */

  document.querySelectorAll('#seg-mode button').forEach((btn) => {
    btn.addEventListener('click', () => {
      inputMode = btn.dataset.mode;
      document.querySelectorAll('#seg-mode button').forEach((b) =>
        b.classList.toggle('on', b === btn));
    });
  });

  document.querySelectorAll('[data-turn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = +btn.dataset.turn;
      if (inputMode === 'steps') addTurnSegmented(d);
      else addTurn(d);
    });
  });

  $('btn-apply').addEventListener('click', () => {
    const v = parseInt($('input-delta').value, 10);
    if (Number.isNaN(v) || v === 0) { toast('请输入非零整数(正数正转, 负数反转)'); return; }
    if (inputMode === 'steps') addTurnSegmented(v);
    else addTurn(v);
  });
  $('input-delta').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-apply').click();
  });

  $('btn-undo').addEventListener('click', () => {
    if (S.head < 0) { toast('已经是起点了'); return; }
    branchFrom(S.head - 1);
  });

  $('btn-reset').addEventListener('click', () => {
    if (!confirm('清空全部动作、分支和零点偏移, 回到初始起点?')) return;
    const keep = { params: S.params, init: S.init, alt: S.alt };
    S = Object.assign(defaultState(), keep);
    save(); render();
    toast('已重置');
  });

  // 机构参数
  $('btn-apply-params').addEventListener('click', () => {
    const b = parseInt($('param-b').value, 10);
    const T = parseInt($('param-t').value, 10);
    if (Number.isNaN(b) || b < 0 || Number.isNaN(T) || T < 1) { toast('参数不合法'); return; }
    if (S.init.s > T) { toast('起点滑块超出新行程, 请先改起点'); return; }
    S.params = { b, T };
    save(); render();
    toast(`已切换为空程 ${b} 格 / 行程 ${T} 格, 动作按相对位移重算`);
  });

  // 起点
  $('btn-apply-init').addEventListener('click', () => {
    const s = parseInt($('init-s').value, 10);
    const H = parseInt($('init-h').value, 10);
    const gap = $('init-gap').value;
    if (Number.isNaN(s) || s < 0 || s > S.params.T || Number.isNaN(H)) { toast('起点不合法'); return; }
    S.init = { s, H, gap };
    save(); render();
    toast('已知起点已更新, 整条动作按相对位移重放');
  });

  // 临时试走
  $('btn-alt-run').addEventListener('click', () => {
    const b = parseInt($('alt-b').value, 10);
    const T = parseInt($('alt-t').value, 10);
    if (Number.isNaN(b) || b < 0 || Number.isNaN(T) || T < 1) { toast('试走参数不合法'); return; }
    S.alt = { b, T, on: true };
    save(); render();
  });
  $('btn-alt-adopt').addEventListener('click', () => {
    if (!S.alt.on) { toast('先试走再采纳'); return; }
    S.params = { b: S.alt.b, T: S.alt.T };
    save(); render();
    toast(`已采纳试走参数: 空程 ${S.params.b} / 行程 ${S.params.T}`);
  });

  // 零点
  $('btn-zero').addEventListener('click', () => {
    $('zero-dh').value = S.zero.dH;
    $('zero-ds').value = S.zero.dS;
    $('modal-zero').classList.add('open');
  });
  $('zero-cancel').addEventListener('click', () => $('modal-zero').classList.remove('open'));
  $('zero-ok').addEventListener('click', () => {
    const dH = parseInt($('zero-dh').value, 10) || 0;
    const dS = parseInt($('zero-ds').value, 10) || 0;
    S.zero = { dH, dS };
    $('modal-zero').classList.remove('open');
    save(); render();
    toast('零点已平移, 各笔相对位移不变');
  });
  $('btn-zero-here').addEventListener('click', () => {
    const cur = headState();
    S.zero = { dH: -cur.H, dS: -cur.s };
    $('modal-zero').classList.remove('open');
    save(); render();
    toast('当前读数已设为零点 0');
  });

  // 主题
  $('btn-theme').addEventListener('click', () => {
    const root = document.documentElement;
    const dark = root.dataset.theme === 'dark';
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('handwheel-demo-theme', root.dataset.theme); } catch (e) {}
  });
  try {
    const th = localStorage.getItem('handwheel-demo-theme');
    if (th) document.documentElement.dataset.theme = th;
  } catch (e) {}

  // 样例载入(需求第 5 条): b=2, 向前贴合, 0 起; +5, -1, -2
  $('btn-sample').addEventListener('click', () => {
    if (S.actions.length && !confirm('载入样例会替换当前动作线(自动归档当前线), 继续?')) return;
    if (S.actions.length) {
      S.branches.unshift({
        id: S.nextId++, at: -1,
        label: `样例载入前存档 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
        init: JSON.parse(JSON.stringify(S.init)),
        params: JSON.parse(JSON.stringify(S.params)),
        actions: JSON.parse(JSON.stringify(S.actions)),
        zero: JSON.parse(JSON.stringify(S.zero)),
        created: Date.now()
      });
    }
    S.params = { b: 2, T: 20 };
    S.init = { s: 0, H: 0, gap: '+' };
    S.zero = { dH: 0, dS: 0 };
    S.actions = [5, -1, -2].map((d) => ({ id: S.nextId++, delta: d }));
    S.head = S.actions.length - 1;
    save(); render();
    toast('样例已载入: +5 → 滑块 5; -1 → 仍 5(空程); -2 → 到 4');
  });

  // 导入导出
  $('btn-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `手轮演示存档_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('btn-import').addEventListener('click', () => $('file-import').click());
  $('file-import').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data.params || !Array.isArray(data.actions)) throw new Error('bad');
        S = Object.assign(defaultState(), data);   // 残缺字段回落到默认值
        S.nextId = S.nextId || (Math.max(0, ...S.actions.map((a) => a.id)) + 1);
        save(); render();
        toast('存档已导入');
      } catch (err) { toast('文件格式不对, 导入失败'); }
      e.target.value = '';
    };
    reader.readAsText(file);
  });

  /* ---------------- 自检面板 ---------------- */

  function renderSelfTest() {
    const r = E.runSelfTest();
    $('selftest-summary').textContent = `引擎物理规则自检 (${r.results.length} 项)`;
    $('selftest-box').innerHTML = r.results.map((x) =>
      `<div class="st-item"><span class="${x.pass ? 'st-pass' : 'st-fail'}">${x.pass ? '✓' : '✗'}</span>
        <span>${x.name}</span>${x.detail ? `<span class="st-detail">(${x.detail})</span>` : ''}</div>`
    ).join('') + `<div class="st-item" style="margin-top:6px;font-weight:650">
      ${r.pass ? '<span class="st-pass">全部通过</span>' : '<span class="st-fail">存在失败</span>'}</div>`;
  }

  /* ---------------- 手轮刻度初始化 ---------------- */

  function buildWheelTicks() {
    const g = $('wheel-ticks');
    const cx = 105, cy = 105, rOut = 96, rIn = 88, rTxt = 78;
    let html = '';
    for (let i = 0; i < 12; i++) {
      const a = (i * 30 - 90) * Math.PI / 180;
      const x1 = cx + rOut * Math.cos(a), y1 = cy + rOut * Math.sin(a);
      const x2 = cx + rIn * Math.cos(a), y2 = cy + rIn * Math.sin(a);
      const xt = cx + rTxt * Math.cos(a), yt = cy + rTxt * Math.sin(a) + 3.5;
      html += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"
        stroke="var(--baseline)" stroke-width="1"></line>
        <text x="${xt.toFixed(1)}" y="${yt.toFixed(1)}" text-anchor="middle">${i}</text>`;
    }
    g.innerHTML = html;
  }

  buildWheelTicks();
  renderSelfTest();
  render();
})();
