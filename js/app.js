/*
 * 读数板刻度反推 —— 页面状态、渲染与交互
 * 依赖 js/math.js (window.RB.math)
 */
(function () {
  'use strict';
  const M = window.RB.math;
  const STORAGE_KEY = 'reading-board-calibration-v1';
  const BOARDS = ['A', 'B'];
  const PARAM_LABELS = ['偏移量 c', '主口倍率 a', '辅助口倍率 b'];
  const RESID_ALERT = 1e-6;

  // ---------- 初始示例（对应需求第 5 条） ----------
  function initialState() {
    const samples = [
      { id: 's1', x1: 0, x2: 0, y: 5, boards: { A: true, B: true }, holdout: false },
      { id: 's2', x1: 1, x2: 0, y: 7, boards: { A: true, B: true }, holdout: false },
      { id: 's3', x1: 0, x2: 1, y: 8, boards: { A: true, B: true }, holdout: false },
      { id: 's4', x1: 2, x2: 1, y: 12, boards: { A: true, B: true }, holdout: true },
    ];
    return {
      seq: 5,
      samples,
      activeBoard: 'A',
      boards: {
        A: { lock: null, excluded: [] },
        B: { lock: null, excluded: ['s3'] }, // B 板默认演示"少一组数据"
      },
    };
  }

  let state = load() || initialState();

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !Array.isArray(s.samples) || !s.boards) return null;
      return s;
    } catch (e) { return null; }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 隐私模式等 */ }
  }

  // ---------- 派生数据 ----------
  function boardRows(boardId) {
    const excluded = new Set(state.boards[boardId].excluded);
    return state.samples.filter(s =>
      !s.holdout && s.boards[boardId] && !excluded.has(s.id));
  }
  function boardAnalysis(boardId) {
    const rows = boardRows(boardId).map(s => ({ id: s.id, x1: s.x1, x2: s.x2, y: s.y }));
    return M.analyze(rows, state.boards[boardId].lock);
  }
  function activeRowBuilder(boardId) {
    const lock = state.boards[boardId].lock;
    const lockedIdx = lock ? (lock.kind === 'a' ? 1 : 2) : -1;
    const activeCols = [0, 1, 2].filter(j => j !== lockedIdx);
    return pair => {
      const full = [1, pair[0], pair[1]];
      return activeCols.map(j => full[j]);
    };
  }
  function residualMap(an) {
    const map = new Map();
    an.residuals.forEach(r => map.set(r.id, r));
    return map;
  }

  // ---------- 工具 ----------
  const $ = id => document.getElementById(id);
  function esc(v) {
    return String(v).replace(/[&<>"']/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function signed(v) {
    const t = M.fmt(v);
    return t.startsWith('-') ? t : (t === '0' ? '0' : '+' + t);
  }
  function describeConstraint(s) {
    // 一条样本给出方程 c + x1·a + x2·b = y, 说明它约束了哪些参数
    const active = ['c'];
    if (s.x1 !== 0) active.push('a');
    if (s.x2 !== 0) active.push('b');
    if (active.length === 1) return '只约束偏移量 c';
    return '约束参数：' + active.join('、');
  }

  // ---------- 渲染 ----------
  function render() {
    renderTabs();
    renderConflict();
    renderTable();
    renderParams();
    renderLock();
    renderRelationsAndSuggestions();
    renderPrediction();
    renderHoldout();
    save();
  }

  function renderTabs() {
    BOARDS.forEach(b => {
      const tab = $('tab-' + b);
      tab.classList.toggle('active', state.activeBoard === b);
    });
    $('th-boardA').textContent = 'A 板：回算示值 / 差值';
    $('th-boardB').textContent = 'B 板：回算示值 / 差值';
    $('th-hold-board').textContent = state.activeBoard + ' 板预测 / 差值';
  }

  function residualCell(sample, boardId, analyses) {
    if (sample.holdout || !sample.boards[boardId]) {
      return '<span class="resid-na">—</span>';
    }
    const an = analyses[boardId];
    const excluded = state.boards[boardId].excluded.includes(sample.id);
    if (excluded) return '<span class="resid-na">已排除</span>';
    const r = residualMap(an).get(sample.id);
    if (!r) return '<span class="resid-na">—</span>';
    const cls = Math.abs(r.residual) > RESID_ALERT ? 'resid-bad' : 'resid-ok';
    return M.fmt(r.yhat) + ' <span class="' + cls + '">(' + signed(r.residual) + ')</span>';
  }

  function renderTable() {
    const analyses = { A: boardAnalysis('A'), B: boardAnalysis('B') };
    const tbody = $('sample-tbody');
    if (state.samples.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="resid-na" style="text-align:center;padding:18px">还没有样本，先在上方录入一组读数</td></tr>';
      return;
    }
    tbody.innerHTML = state.samples.map((s, i) => {
      const excludedHere = state.boards[state.activeBoard].excluded.includes(s.id);
      const rowCls = [
        s.holdout ? 'holdout-row' : '',
        excludedHere ? 'excluded' : '',
      ].join(' ');
      const usage = s.holdout
        ? '<span class="tag tag-hold">复测</span>'
        : '<span class="tag tag-cal">校准</span>'
          + (s.boards.A && s.boards.B ? '' : '（仅 ' + (s.boards.A ? 'A' : 'B') + ' 板）');
      const canToggle = !s.holdout && s.boards[state.activeBoard];
      const toggleBtn = canToggle
        ? '<button class="btn btn-mini ' + (excludedHere ? 'on' : '') +
          '" data-act="toggle-exclude" data-id="' + s.id + '">' +
          (excludedHere ? '恢复' : '排除') + '</button>'
        : '';
      return '<tr class="' + rowCls + '" data-id="' + s.id + '">' +
        '<td>' + (i + 1) + '</td>' +
        '<td>' + M.fmt(s.x1) + '</td>' +
        '<td>' + M.fmt(s.x2) + '</td>' +
        '<td>' + M.fmt(s.y) + '</td>' +
        '<td>' + usage + '</td>' +
        '<td>' + residualCell(s, 'A', analyses) + '</td>' +
        '<td>' + residualCell(s, 'B', analyses) + '</td>' +
        '<td style="display:flex;gap:6px">' + toggleBtn +
        '<button class="btn btn-mini danger" data-act="delete" data-id="' + s.id + '">删除</button></td>' +
        '</tr>';
    }).join('');
  }

  function renderConflict() {
    const an = boardAnalysis(state.activeBoard);
    const panel = $('conflict-panel');
    if (an.consistent || an.conflicts.length === 0) {
      panel.hidden = true;
      panel.innerHTML = '';
      return;
    }
    const direct = an.conflicts.filter(c => c.pairClash);
    const others = an.conflicts.filter(c => !c.pairClash);
    const head = direct.length
      ? '发现同读数对、示值不一致的硬冲突，下列记录至少有一条录错（复测矛盾时通常排除后录入的一条）：'
      : '方程组矛盾：任意一条都可能是误录（没有复测时无法唯一指认），按可疑程度列出。可暂时排除一条后继续比较。';

    const rowHtml = c => {
      const s = state.samples.find(x => x.id === c.id);
      const tag = c.pairClash ? ' <span class="tag tag-hold">同点冲突</span>' : '';
      const excluded = state.boards[state.activeBoard].excluded.includes(c.id);
      return '<li>样本 (' + M.fmt(s.x1) + ', ' + M.fmt(s.x2) + ') → ' + M.fmt(s.y) + tag +
        ' <button class="btn btn-mini" data-act="toggle-exclude" data-id="' + c.id + '">' +
        (excluded ? '恢复该记录' : '暂时排除该记录') + '</button></li>';
    };

    panel.innerHTML =
      '<h3>⚠ ' + (an.lsUsed ? '数据互相矛盾' : '数据互相矛盾且参数仍欠定') + '</h3>' +
      '<div>' + head + '</div>' +
      '<ul>' + direct.map(rowHtml).join('') + '</ul>' +
      (others.length
        ? '<details><summary class="hint">其余 ' + others.length +
          ' 条记录在数学上也无法洗清嫌疑（点击展开逐条排除）</summary><ul>' +
          others.map(rowHtml).join('') + '</ul></details>'
        : '') +
      (an.lsUsed ? '<p class="note">参数卡显示的是最小二乘参考解（误差被各样本分摊），不代表真实刻度；排除可疑记录后会重新严格求解。</p>' :
        '<p class="note">当前参数仍有未确定项，先处理矛盾、再补足独立样本。</p>');
    panel.hidden = false;
  }

  function renderParams() {
    const an = boardAnalysis(state.activeBoard);
    const badge = $('rank-badge');
    badge.textContent = '有效样本 ' + an.rank + ' 个独立方程 / ' + an.totalCols + ' 个待求量';
    badge.className = 'rank-badge ' + (!an.consistent ? 'bad'
      : (an.rank === an.totalCols ? 'full' : ''));

    for (let j = 0; j < 3; j++) {
      const box = $('box-' + M.PARAM_NAMES[j]);
      const val = $('val-' + M.PARAM_NAMES[j]);
      const status = $('status-' + M.PARAM_NAMES[j]);
      box.classList.remove('known', 'unknown', 'locked', 'conflict');

      if (an.lockedIdx === j) {
        box.classList.add('locked');
        val.textContent = M.fmt(state.boards[state.activeBoard].lock.value);
        status.textContent = '已锁定（板上刻值）';
        continue;
      }
      if (!an.consistent) {
        box.classList.add('conflict');
        val.textContent = an.params[j] == null ? '无法确定' : M.fmt(an.params[j]);
        if (an.params[j] == null) status.textContent = '矛盾且欠定';
        else status.textContent = an.lsUsed ? '最小二乘参考值' : '特解参考值（不唯一）';
        continue;
      }
      if (an.determined[j]) {
        box.classList.add('known');
        val.textContent = M.fmt(an.params[j]);
        status.textContent = '已由数据确定';
      } else {
        box.classList.add('unknown');
        val.textContent = '无法确定';
        status.textContent = '现有样本不含该方向';
      }
    }
  }

  function renderLock() {
    const lock = state.boards[state.activeBoard].lock;
    const radios = document.querySelectorAll('input[name="lock-kind"]');
    // 已有锁定 -> 对应 radio; 无锁定 -> “不锁定”
    radios.forEach(r => { r.checked = (lock ? lock.kind : '') === r.value; });
    $('lock-a-val').disabled = !(lock && lock.kind === 'a');
    $('lock-b-val').disabled = !(lock && lock.kind === 'b');
    if (lock && lock.kind === 'a') $('lock-a-val').value = lock.value;
    if (lock && lock.kind === 'b') $('lock-b-val').value = lock.value;
  }

  function renderRelationsAndSuggestions() {
    const boardId = state.activeBoard;
    const an = boardAnalysis(boardId);
    const relBox = $('relations-box');
    const relList = $('relations-list');

    if (an.relations.length) {
      relBox.hidden = false;
      relList.innerHTML = an.relations
        .map(r => '<li>' + esc(M.formatRelation(r.coeffs, r.rhs)) + '</li>').join('');
    } else {
      relBox.hidden = true;
    }

    const sugBox = $('suggest-box');
    const sugText = $('suggest-text');
    const sugChips = $('suggest-chips');
    if (an.consistent && an.rank < an.totalCols) {
      sugBox.hidden = false;
      const missing = [0, 1, 2].filter(j => !an.determined[j])
        .map(j => PARAM_LABELS[j]).join('、');
      sugText.textContent = '仍无法确定：' + missing + '。每补一条带来新方向的样本，可消去一个自由度。建议补测以下读数对（点击直接按建议值录入）：';
      const rows = boardRows(boardId);
      const activeRows = rows.map(r => {
        const full = [1, r.x1, r.x2];
        const lock = state.boards[boardId].lock;
        const lockedIdx = lock ? (lock.kind === 'a' ? 1 : 2) : -1;
        return [0, 1, 2].filter(j => j !== lockedIdx).map(j => full[j]);
      });
      const suggestions = M.suggestSamples(
        activeRows,
        rows.map(r => [r.x1, r.x2]),
        activeRowBuilder(boardId));
      sugChips.innerHTML = suggestions.length
        ? suggestions.map(p =>
            '<span class="chip">(x₁, x₂) = (' + p[0] + ', ' + p[1] + ') ' +
            '<button data-act="prefill" data-x1="' + p[0] + '" data-x2="' + p[1] + '">填入录入框</button></span>').join('')
        : '<span class="chip">现有读数对已无法提供新方向，请尝试更大或带负值的读数</span>';
    } else {
      sugBox.hidden = true;
    }
  }

  function renderPrediction() {
    const an = boardAnalysis(state.activeBoard);
    const x1 = parseFloat($('pred-x1').value);
    const x2 = parseFloat($('pred-x2').value);
    const out = $('pred-output');
    if (Number.isNaN(x1) || Number.isNaN(x2)) {
      out.textContent = '请输入有效的读数';
      out.classList.add('undetermined');
      return;
    }
    const p = M.predict(an, x1, x2);
    if (p.determined) {
      out.classList.remove('undetermined');
      out.textContent = 'ŷ = ' + M.fmt(p.value);
    } else {
      out.classList.add('undetermined');
      out.innerHTML = '无法确定（不编造数值）。' + esc(M.formatFreedom(p.base, p.coeffs));
    }
  }

  function renderHoldout() {
    const tbody = $('holdout-tbody');
    const an = boardAnalysis(state.activeBoard);
    const holdouts = state.samples.filter(s => s.holdout);
    $('holdout-empty').hidden = holdouts.length > 0;
    if (!holdouts.length) {
      tbody.innerHTML = '';
      return;
    }
    tbody.innerHTML = holdouts.map(s => {
      const p = M.predict(an, s.x1, s.x2);
      let predCell, verdict;
      if (!p.determined) {
        predCell = '<span class="resid-na">' + esc(M.formatFreedom(p.base, p.coeffs)) + '</span>';
        verdict = '<span class="verdict-na">参数不足，暂不能验证</span>';
      } else {
        const d = p.value - s.y;
        const cls = Math.abs(d) > RESID_ALERT ? 'resid-bad' : 'resid-ok';
        predCell = M.fmt(p.value) + ' <span class="' + cls + '">(' + signed(d) + ')</span>';
        verdict = Math.abs(d) > RESID_ALERT
          ? '<span class="verdict-fail">超出模型，需复核</span>'
          : '<span class="verdict-pass">吻合</span>';
      }
      return '<tr><td>(' + M.fmt(s.x1) + ', ' + M.fmt(s.x2) + '）</td><td>' +
        M.fmt(s.y) + '</td><td>' + predCell + '</td><td>' + verdict + '</td></tr>';
    }).join('');
  }

  // ---------- 交互 ----------
  $('entry-form').addEventListener('submit', function (e) {
    e.preventDefault();
    const x1 = parseFloat($('in-x1').value);
    const x2 = parseFloat($('in-x2').value);
    const y = parseFloat($('in-y').value);
    const errEl = $('entry-error');
    errEl.textContent = '';
    if ([x1, x2, y].some(Number.isNaN)) {
      errEl.textContent = '请把三个数值都填完整。';
      return;
    }
    if (!$('in-boardA').checked && !$('in-boardB').checked) {
      errEl.textContent = '至少选择一块板使用该样本。';
      return;
    }
    const sample = {
      id: 's' + (state.seq++),
      x1, x2, y,
      boards: { A: $('in-boardA').checked, B: $('in-boardB').checked },
      holdout: $('in-holdout').checked,
    };
    state.samples.push(sample);
    $('entry-constraint-hint').textContent =
      '刚添加的样本对应方程 ' + M.formatRelation([1, x1, x2], y) + '，' + describeConstraint(sample) + '。';
    this.reset();
    $('in-boardA').checked = true;
    $('in-boardB').checked = true;
    render();
  });

  // 输入过程中实时提示该组读数会约束什么
  ['in-x1', 'in-x2'].forEach(id => $(id).addEventListener('input', function () {
    const x1 = parseFloat($('in-x1').value);
    const x2 = parseFloat($('in-x2').value);
    const hint = $('entry-constraint-hint');
    if (Number.isNaN(x1) || Number.isNaN(x2)) { hint.textContent = ''; return; }
    const parts = ['c'];
    if (x1 !== 0) parts.push('a');
    if (x2 !== 0) parts.push('b');
    hint.textContent = '该样本将给出方程 c' +
      (x1 ? ' + ' + M.fmt(x1) + '·a' : '') +
      (x2 ? ' + ' + M.fmt(x2) + '·b' : '') + ' = y，约束参数：' + parts.join('、') + '。';
  }));

  // 板切换
  document.querySelectorAll('.tab').forEach(tab => tab.addEventListener('click', function () {
    state.activeBoard = this.dataset.board;
    render();
  }));

  // 表格内按钮（排除/恢复、删除、建议预填）
  document.addEventListener('click', function (e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const boardId = state.activeBoard;

    if (act === 'toggle-exclude') {
      const id = btn.dataset.id;
      const list = state.boards[boardId].excluded;
      const i = list.indexOf(id);
      if (i >= 0) list.splice(i, 1); else list.push(id);
      render();
    } else if (act === 'delete') {
      const id = btn.dataset.id;
      state.samples = state.samples.filter(s => s.id !== id);
      BOARDS.forEach(b => {
        state.boards[b].excluded = state.boards[b].excluded.filter(x => x !== id);
      });
      render();
    } else if (act === 'prefill') {
      $('in-x1').value = btn.dataset.x1;
      $('in-x2').value = btn.dataset.x2;
      $('in-y').focus();
    }
  });

  // 锁定倍率
  let pendingLockKind = null; // 已选 radio 但数值尚未有效
  document.querySelectorAll('input[name="lock-kind"]').forEach(radio =>
    radio.addEventListener('change', function () {
      const boardId = state.activeBoard;
      if (!this.value) {
        pendingLockKind = null;
        state.boards[boardId].lock = null;
        render();
        return;
      }
      pendingLockKind = this.value;
      const valInput = $(this.value === 'a' ? 'lock-a-val' : 'lock-b-val');
      const v = parseFloat(valInput.value);
      if (Number.isNaN(v)) {
        // 先启用输入框并聚焦, 数值有效后建立锁定
        valInput.disabled = false;
        valInput.focus();
        return;
      }
      pendingLockKind = null;
      state.boards[boardId].lock = { kind: this.value, value: v };
      render();
    }));
  ['lock-a-val', 'lock-b-val'].forEach(id => $(id).addEventListener('change', function () {
    const boardId = state.activeBoard;
    const v = parseFloat(this.value);
    if (Number.isNaN(v)) return;
    const kind = id === 'lock-a-val' ? 'a' : 'b';
    const lock = state.boards[boardId].lock;
    if (lock && lock.kind === kind) {
      lock.value = v;
    } else if (pendingLockKind === kind) {
      pendingLockKind = null;
      state.boards[boardId].lock = { kind, value: v };
    } else {
      return;
    }
    render();
  }));

  // 预测输入实时更新
  ['pred-x1', 'pred-x2'].forEach(id => $(id).addEventListener('input', renderPrediction));

  // 恢复示例
  $('btn-reset').addEventListener('click', function () {
    if (state.samples.length &&
        !confirm('将清空当前全部样本与各板设置，恢复为课堂示例。确定吗？')) return;
    state = initialState();
    $('entry-constraint-hint').textContent = '';
    render();
  });

  render();
})();
