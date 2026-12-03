/* 接力圈数核对台 UI 层。纯静态页面, 数据仅存浏览器 localStorage。 */
(function () {
  'use strict';

  const E = window.RelayEngine;
  const STORAGE_KEY = 'relay-check-state-v1';
  const TAB_KEY = 'relay-check-tab';

  let state = loadState();
  let currentTab = localStorage.getItem(TAB_KEY) || 'demo';
  let reviewerSnapshot = null; // URL 带 #snapshot 时载入的只读确认版
  let toastTimer = null;

  // ---------- 持久化 ----------

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.records) && Array.isArray(parsed.teams)) return parsed;
      }
    } catch (err) {
      console.warn('草稿读取失败, 使用初始数据', err);
    }
    return E.createInitialState();
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    const el = document.getElementById('save-state');
    if (el) el.textContent = '已自动保存 ' + new Date().toLocaleTimeString();
  }

  function exportJson(obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function readJsonFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try { resolve(JSON.parse(reader.result)); }
        catch (err) { reject(new Error('文件不是有效 JSON')); }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  // ---------- 小工具 ----------

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function fmt(t) {
    return Number(t).toFixed(2) + 's';
  }

  function recMap() {
    return new Map(state.records.map((r) => [r.id, r]));
  }

  function teamById(teamId) {
    return state.teams.find((t) => t.id === teamId);
  }

  function runnerName(teamId, runnerId) {
    const team = teamById(teamId);
    const r = team && team.runners.find((x) => x.id === runnerId);
    return r ? r.name : '（未知）';
  }

  function pointName(p) {
    return p === 'A' ? '甲点' : '乙点';
  }

  function toast(msg, isError) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 2600);
  }

  function runAction(fn, okMsg) {
    try {
      const r = fn();
      if (r && r.changed === false) { toast('数据没有变化'); return; }
      saveState();
      render();
      if (okMsg) toast(okMsg);
    } catch (err) {
      toast(err.message, true);
    }
  }

  function hasUnconfirmedWork() {
    if (state.records.some((r) => r.correction)) return true;
    if (state.teams.some((t) => t.handovers.some((h) => h.correction))) return true;
    if (Object.values(state.decisions).some((d) => !d.confirmed)) return true;
    return false;
  }

  // ---------- 渲染入口 ----------

  function render() {
    const analysis = E.recompute(state);
    const impact = E.impactOfChanges(state, analysis);

    const tolEl = document.getElementById('tolerance-input');
    if (document.activeElement !== tolEl) tolEl.value = state.tolerance;

    document.querySelectorAll('#tabs button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === currentTab);
    });

    const badge = document.getElementById('badge-pairs');
    const pending = analysis.reviewPairs.length + analysis.unmatched.length;
    badge.textContent = String(pending);
    badge.classList.toggle('hidden', pending === 0);

    const main = document.getElementById('main');
    const view = reviewerSnapshot ? renderReviewer() :
      {
        demo: renderDemo(analysis),
        pairs: renderPairs(analysis, impact),
        handovers: renderHandovers(analysis),
        laps: renderLaps(analysis, impact),
        confirmed: renderConfirmed(analysis),
        history: renderHistory(),
      }[currentTab] || '';

    main.innerHTML = view;
  }

  function bannerForPending(analysis, impact) {
    const parts = [];
    if (analysis.reviewPairs.length) {
      parts.push('<li><b>' + analysis.reviewPairs.length + '</b> 条人工决定已不成立，原决定保留在复核池，相关记录不会被自动改配</li>');
    }
    if (analysis.unmatched.length) {
      parts.push('<li><b>' + analysis.unmatched.length + '</b> 笔过线记录未配上（缺笔/多记）</li>');
    }
    if (impact.affectedRunners.length) {
      parts.push('<li><b>' + impact.affectedRunners.length + '</b> 个圈的生效跑者因交接更正而变化</li>');
    }
    if (!parts.length) return '';
    return '<div class="banner warn"><b>需要关注：</b><ul>' + parts.join('') + '</ul></div>';
  }

  // ---------- 第 5 条样例演示页 ----------

  function renderDemo(analysis) {
    const recs = state.records.filter((r) => r.teamId === 'demo');
    const aRecs = recs.filter((r) => r.point === 'A').sort((x, y) => x.pos - y.pos);
    const bRecs = recs.filter((r) => r.point === 'B').sort((x, y) => x.pos - y.pos);
    const schemes = analysis.schemes.demo.list;
    const review = analysis.reviewPairs.filter((r) => r.teamId === 'demo');
    const locked = Object.keys(state.decisions).filter((k) => k.includes('demo'));

    const recRow = (r) =>
      '<tr' + (r.correction ? ' class="review-row"' : '') + '>' +
      '<td><span class="rec-ref">' + esc(r.id) + '</span></td>' +
      '<td>第 ' + r.pos + ' 次</td>' +
      '<td>' + (r.correction
        ? '<span class="struck">' + fmt(r.correction.from) + '</span> → <span class="corrected">' + fmt(r.time) + '</span>'
        : fmt(r.time)) + '</td>' +
      '<td class="small muted">' + esc(r.correction ? r.correction.reason || '（未填理由）' : '原始模拟数据') + '</td></tr>';

    const schemeRow = (s, idx) => {
      const isDefault = idx === 0;
      const pairs = s.edgeKeys.length
        ? s.edgeKeys.map((k) => '<span class="rec-ref">' + esc(shortKey(k)) + '</span>').join('，')
        : '<span class="muted">空方案</span>';
      return '<tr class="' + (isDefault ? 'is-default' : '') + '">' +
        '<td>' + (isDefault ? '<span class="tag info">默认</span>' : '备选 #' + idx) + '</td>' +
        '<td>' + s.cardinality + ' 对</td>' +
        '<td>' + s.totalDt.toFixed(2) + 's</td>' +
        '<td>' + pairs + '</td>' +
        '<td>' + (s.unmatchedIds.length ? s.unmatchedIds.map((id) => '<span class="rec-ref">' + esc(short(id)) + '</span>').join('，') : '—') + '</td>' +
        '<td class="choice">' +
          '<button class="btn small-btn" data-act="adopt" data-team="demo" data-sig="' + esc(s.signature) + '"' +
            (isDefault ? '' : '') + '>采用并锁定</button>' +
        '</td></tr>';
    };

    const reviewBlock = review.length ? review.map((rv) =>
      '<div class="banner danger"><b>待复核：</b><span class="rec-ref">' + esc(shortKey(rv.key)) + '</span> ' +
      esc(rv.detail) + '。原决定（' + decisionText(rv.decision) + '）已保留，两笔记录均未参与自动配对。' +
      reviewButtons(rv) + '</div>').join('') : '';

    return '' +
      '<div class="panel demo-box">' +
        '<h2>固定样例：同队短时间连过两次（容差 ' + state.tolerance.toFixed(2) + 's）</h2>' +
        '<p class="small muted">甲点 12.0 / 12.4 秒，乙点 12.2 / 12.5 秒。合法配对边要求同队、过线次序相差不超过 1 位、时间差不超过容差；' +
        '每个方案里一笔记录最多用一次。</p>' +
        '<div class="split">' +
          '<div><h3>甲点记录</h3><table><thead><tr><th>记录</th><th>序位</th><th>当前时间</th><th>说明</th></tr></thead>' +
            '<tbody>' + aRecs.map(recRow).join('') + '</tbody></table></div>' +
          '<div><h3>乙点记录</h3><table><thead><tr><th>记录</th><th>序位</th><th>当前时间</th><th>说明</th></tr></thead>' +
            '<tbody>' + bRecs.map(recRow).join('') + '</tbody></table></div>' +
        '</div>' +
        '<h3>全部可行配对方案（按配对数、总时间差排序）</h3>' +
        '<table class="scheme-table"><thead><tr><th>方案</th><th>配对数</th><th>总时间差</th><th>配对</th><th>缺笔记录</th><th>操作</th></tr></thead>' +
          '<tbody>' + schemes.map(schemeRow).join('') + '</tbody></table>' +
        (analysis.schemes.demo.truncated ? '<p class="small muted">方案过多，已截断展示前 ' + E.MAX_SCHEMES + ' 个。</p>' : '') +
      '</div>' +
      reviewBlock +
      '<div class="panel">' +
        '<h2>第 5 条防“换对象掩盖缺笔”演练</h2>' +
        '<p class="small muted">操作顺序：① 锁定下面两笔默认配对 → ② 把甲点第 1 笔更正为 13.0 秒。' +
        '此时 A1–B1 超出容差，系统会把<b>原配对冻结进复核池</b>，而不是把 B1 改配给 A2。缺笔始终可见。</p>' +
        '<p>当前锁定中的样例配对：' + (locked.length
          ? locked.map((k) => '<span class="tag lock">' + esc(shortKey(k)) + '</span>').join(' ')
          : '<span class="muted">无</span>') + '</p>' +
        '<div class="inline-form">' +
          '<button class="btn primary" data-act="demo-lock-default">① 锁定两笔默认配对</button>' +
          '<button class="btn danger" data-act="demo-correct-13">② 把 A1 更正为 13.0s</button>' +
          '<button class="btn" data-act="demo-undo">撤销 A1 更正</button>' +
          '<button class="btn" data-act="demo-reset">重置样例</button>' +
        '</div>' +
        '<p class="small muted" style="margin-top:10px">复核处理在“配对核对”页或上方红色横幅进行：可<b>保留原决定</b>（登记复核意见）或<b>解除</b>（记录才回到自由配对池）。</p>' +
      '</div>';
  }

  function short(id) {
    return id.replace('rec-demo-', '').replace('rec-', '');
  }

  function shortKey(key) {
    return key.split('|').map(short).join(' ↔ ');
  }

  function decisionText(d) {
    if (!d) return '自动配对';
    if (d.confirmed) return '已确认';
    if (d.locked) return '人工锁定';
    return '自动配对';
  }

  function reviewButtons(rv) {
    return '<div class="inline-form" style="margin-top:8px">' +
      '<input type="text" placeholder="复核意见（可选）" id="review-note-' + esc(rv.key) + '">' +
      '<button class="btn small-btn primary" data-act="review-reaffirm" data-key="' + esc(rv.key) + '">保留原决定</button>' +
      '<button class="btn small-btn danger" data-act="review-release" data-key="' + esc(rv.key) + '">解除并回池</button>' +
      '</div>';
  }

  // ---------- 配对核对页 ----------

  function renderPairs(analysis, impact) {
    let html = bannerForPending(analysis, impact);

    for (const team of state.teams) {
      const teamRecs = state.records.filter((r) => r.teamId === team.id);
      const binding = analysis.bindingPairs.filter((p) => p.teamId === team.id);
      const defaults = analysis.defaultPairs.filter((p) => p.teamId === team.id);
      const review = analysis.reviewPairs.filter((p) => p.teamId === team.id);
      const unmatched = analysis.unmatched.filter((r) => r.teamId === team.id);
      const schemes = analysis.schemes[team.id];
      const map = recMap();

      html += '<div class="panel team-card"><div class="team-head"><h2>' + esc(team.name) + '</h2>' +
        '<span class="muted small">' + teamRecs.filter((r) => r.point === 'A').length + ' 笔甲点 / ' +
        teamRecs.filter((r) => r.point === 'B').length + ' 笔乙点记录</span></div>';

      // 已生效配对
      html += '<h3>生效配对（' + binding.length + ' 笔人工决定 + ' + defaults.length + ' 笔自动配对）</h3>' +
        '<table><thead><tr><th>配对</th><th>甲点（序位/时间）</th><th>乙点（序位/时间）</th><th>时间差</th><th>状态</th><th>操作</th></tr></thead><tbody>';
      const pairRow = (p, isAuto) => {
        const a = map.get(p.aId);
        const b = map.get(p.bId);
        const d = p.decision;
        const tag = d && d.confirmed ? '<span class="tag ok">已确认</span>'
          : d && d.locked ? '<span class="tag lock">已锁定</span>'
          : '<span class="tag gray">自动</span>';
        const rowCls = d && d.confirmed ? 'confirmed-row' : d && d.locked ? 'locked-row' : '';
        const ops = isAuto
          ? '<button class="btn small-btn" data-act="lock" data-a="' + p.aId + '" data-b="' + p.bId + '">锁定</button> ' +
            '<button class="btn small-btn primary" data-act="confirm" data-key="' + p.key + '">确认</button>'
          : d.confirmed
            ? '<button class="btn small-btn" data-act="unconfirm" data-key="' + p.key + '">撤销确认</button>'
            : '<button class="btn small-btn" data-act="confirm" data-key="' + p.key + '">确认</button> ' +
              '<button class="btn small-btn danger" data-act="unlock" data-key="' + p.key + '">解锁</button>';
        return '<tr class="' + rowCls + '"><td><span class="rec-ref">' + esc(p.key) + '</span></td>' +
          '<td>' + recCell(a) + '</td><td>' + recCell(b) + '</td>' +
          '<td>' + p.dt.toFixed(2) + 's</td><td>' + tag + '</td><td>' + ops + '</td></tr>';
      };
      html += binding.map((p) => pairRow(p, false)).join('');
      html += defaults.map((p) => pairRow(p, true)).join('');
      html += '</tbody></table>';

      // 复核池
      if (review.length) {
        html += '<h3>待复核（原决定保留，记录冻结，不参与自动配对）</h3>' +
          '<table><thead><tr><th>原配对</th><th>甲点</th><th>乙点</th><th>失效原因</th><th>原决定</th><th>复核</th></tr></thead><tbody>';
        for (const rv of review) {
          const a = map.get(rv.aId);
          const b = map.get(rv.bId);
          html += '<tr class="review-row"><td><span class="rec-ref">' + esc(rv.key) + '</span></td>' +
            '<td>' + (a ? recCell(a) : '<span class="tag danger">记录缺失</span>') + '</td>' +
            '<td>' + (b ? recCell(b) : '<span class="tag danger">记录缺失</span>') + '</td>' +
            '<td><span class="tag danger">' + esc(rv.detail) + '</span>' +
              (rv.decision.reviewNote ? '<div class="small muted">已登记：' + esc(rv.decision.reviewNote.note) + '</div>' : '') + '</td>' +
            '<td>' + decisionText(rv.decision) + '</td><td>' + reviewButtons(rv) + '</td></tr>';
        }
        html += '</tbody></table>';
      }

      // 未配对
      html += '<h3>未配对记录（' + unmatched.length + ' 笔）</h3>';
      if (!unmatched.length) {
        html += '<p class="small muted">无。</p>';
      } else {
        html += '<table><thead><tr><th>记录</th><th>计圈点</th><th>序位</th><th>时间</th><th>更正</th></tr></thead><tbody>' +
          unmatched.map((r) => '<tr><td><span class="rec-ref">' + esc(r.id) + '</span></td><td>' + pointName(r.point) +
            '</td><td>第 ' + r.pos + ' 次</td><td>' + fmt(r.time) + '</td><td>' + correctionCell(r) + '</td></tr>').join('') +
          '</tbody></table>';
      }

      // 替代方案
      html += '<h3>可行配对方案对比（一笔记录最多用一次）</h3>' +
        '<table class="scheme-table"><thead><tr><th>方案</th><th>配对数</th><th>总时间差</th><th>配对内容</th><th>缺笔</th><th>操作</th></tr></thead><tbody>';
      html += schemes.list.map((s, idx) => {
        const isDefault = idx === 0;
        return '<tr class="' + (isDefault ? 'is-default' : '') + '"><td>' +
          (isDefault ? '<span class="tag info">默认</span>' : '备选 #' + idx) + '</td>' +
          '<td>' + s.cardinality + '</td><td>' + s.totalDt.toFixed(2) + 's</td>' +
          '<td>' + (s.edgeKeys.length ? s.edgeKeys.map((k) => '<span class="rec-ref">' + esc(k) + '</span>').join('，') : '<span class="muted">空</span>') + '</td>' +
          '<td>' + (s.unmatchedIds.length ? s.unmatchedIds.map((id) => '<span class="rec-ref">' + esc(id) + '</span>').join('，') : '—') + '</td>' +
          '<td><button class="btn small-btn" data-act="adopt" data-team="' + team.id + '" data-sig="' + esc(s.signature) + '">采用并锁定</button></td></tr>';
      }).join('');
      html += '</tbody></table>';
      if (schemes.truncated) html += '<p class="small muted">方案数量超过上限，仅展示前 ' + E.MAX_SCHEMES + ' 个。</p>';

      // 记录更正入口
      html += '<h3>过线记录与更正</h3>' +
        '<table><thead><tr><th>记录</th><th>点/序位</th><th>原始时间</th><th>当前时间</th><th>更正</th><th>操作</th></tr></thead><tbody>';
      for (const r of teamRecs.slice().sort((x, y) => x.point.localeCompare(y.point) || x.pos - y.pos)) {
        html += '<tr' + (r.correction ? ' class="review-row"' : '') + '>' +
          '<td><span class="rec-ref">' + esc(r.id) + '</span></td>' +
          '<td>' + pointName(r.point) + ' / 第' + r.pos + '次</td>' +
          '<td>' + fmt(r.originalTime) + '</td>' +
          '<td>' + (r.correction ? '<span class="corrected">' + fmt(r.time) + '</span>' : fmt(r.time)) + '</td>' +
          '<td>' + correctionCell(r) + '</td>' +
          '<td>' + recordForm(r) + '</td></tr>';
      }
      html += '</tbody></table></div>';
    }
    return html;
  }

  function recCell(r) {
    if (!r) return '—';
    return '第' + r.pos + '次 / ' +
      (r.correction ? '<span class="struck">' + fmt(r.correction.from) + '</span> <span class="corrected">' + fmt(r.time) + '</span>'
        : fmt(r.time));
  }

  function correctionCell(r) {
    if (!r.correction) return '<span class="muted">—</span>';
    return '<span class="tag warn">已更正</span><div class="small muted">' + fmt(r.correction.from) + ' → ' + fmt(r.correction.to) +
      (r.correction.reason ? '<br>' + esc(r.correction.reason) : '') + '</div>';
  }

  function recordForm(r) {
    return '<div class="inline-form">' +
      '<input type="number" step="0.1" placeholder="新时间(秒)" id="corr-' + r.id + '">' +
      '<input type="text" placeholder="更正理由" id="reason-' + r.id + '">' +
      '<button class="btn small-btn primary" data-act="correct-record" data-id="' + r.id + '">更正</button>' +
      (r.correction ? '<button class="btn small-btn" data-act="undo-record" data-id="' + r.id + '">撤销</button>' : '') +
      '</div>';
  }

  // ---------- 交接与跑者页 ----------

  function renderHandovers(analysis) {
    let html = '<div class="panel"><h2>交接时间与生效跑者</h2>' +
      '<p class="small muted">规则：过线时刻 ≥ 最近一次交接时间时，接棒人为该圈生效跑者。交接附近的圈会标出两个候选跑者，便于核对“当时实际是谁接棒”。</p>';

    for (const team of state.teams) {
      html += '<div class="team-card"><div class="team-head"><h2>' + esc(team.name) + '</h2></div>';
      html += '<table><thead><tr><th>交接</th><th>交棒 → 接棒</th><th>原始时间</th><th>当前时间</th><th>状态</th><th>更正操作</th></tr></thead><tbody>';
      for (const h of team.handovers) {
        html += '<tr' + (h.correction ? ' class="review-row"' : '') + '>' +
          '<td><span class="rec-ref">' + esc(h.id) + '</span></td>' +
          '<td>' + esc(runnerName(team.id, h.fromRunnerId)) + ' → <b>' + esc(runnerName(team.id, h.toRunnerId)) + '</b></td>' +
          '<td>' + fmt(h.correction ? h.correction.from : h.time) + '</td>' +
          '<td>' + (h.correction ? '<span class="corrected">' + fmt(h.time) + '</span>' : fmt(h.time)) + '</td>' +
          '<td>' + (h.correction ? '<span class="tag warn">已更正</span>' +
              (h.correction.reason ? '<div class="small muted">' + esc(h.correction.reason) + '</div>' : '')
            : '<span class="tag ok">生效中</span>') + '</td>' +
          '<td><div class="inline-form">' +
            '<input type="number" step="0.1" placeholder="新时间(秒)" id="hcorr-' + h.id + '">' +
            '<input type="text" placeholder="更正理由" id="hreason-' + h.id + '">' +
            '<button class="btn small-btn primary" data-act="correct-handover" data-id="' + h.id + '">更正</button>' +
            (h.correction ? '<button class="btn small-btn" data-act="undo-handover" data-id="' + h.id + '">撤销</button>' : '') +
            '</div></td></tr>';
      }
      html += '</tbody></table>';

      // 交接附近的圈
      const laps = E.computeLaps(state, analysis).filter((l) => l.teamId === team.id && l.status === 'ok');
      const near = [];
      for (const h of team.handovers) {
        for (const lap of laps) {
          if (Math.abs(lap.crossingTime - h.time) <= Math.max(3, state.tolerance * 4)) {
            near.push({ lap, h, before: E.runnerAt(state, team.id, Math.min(lap.crossingTime, h.time) - 0.01) });
          }
        }
      }
      html += '<h3>交接附近的过线（核对实际接棒人）</h3>';
      if (!near.length) {
        html += '<p class="small muted">交接时间 ±' + Math.max(3, state.tolerance * 4).toFixed(1) + 's 内没有过线。</p>';
      } else {
        html += '<table><thead><tr><th>圈</th><th>过线时刻</th><th>最近交接</th><th>生效跑者</th><th>另一候选</th></tr></thead><tbody>';
        const seen = new Set();
        for (const item of near) {
          if (seen.has(item.lap.lapNo)) continue;
          seen.add(item.lap.lapNo);
          const current = E.runnerAt(state, team.id, item.lap.crossingTime);
          const other = team.runners.find((r) => r.id !== (current && current.id));
          html += '<tr><td>第 ' + item.lap.lapNo + ' 圈</td><td>' + fmt(item.lap.crossingTime) +
            '</td><td>' + fmt(item.h.time) + '（' + esc(runnerName(team.id, item.h.fromRunnerId)) + ' → ' +
            esc(runnerName(team.id, item.h.toRunnerId)) + '）</td>' +
            '<td><span class="tag info">' + esc(current ? current.name : '未知') + '</span></td>' +
            '<td>' + esc(other ? other.name : '—') + ' <span class="small muted">（如归属有误请更正交接时间）</span></td></tr>';
        }
        html += '</tbody></table>';
      }
      html += '</div>';
    }
    return html + '</div>';
  }

  // ---------- 圈数页 ----------

  function renderLaps(analysis, impact) {
    const laps = E.computeLaps(state, analysis);
    let html = bannerForPending(analysis, impact);

    const impactRecs = new Map(impact.affectedLaps.map((x) => [x.recId, x]));
    const runnerHits = new Map(impact.affectedRunners.map((x) => [x.teamId + '#' + x.lapNo, x]));

    html += '<div class="panel"><h2>编辑中预览（实时反映全部未确认更正）</h2>' +
      '<p class="small muted">仅“生效配对”计为确认口径的圈；复核中的原配对单列并标红，每一圈都能展开追到甲、乙两笔原始记录。</p>';
    html += lapTable(laps, impactRecs, runnerHits);
    html += '</div>';

    // 确认版对照
    const snap = state.confirmedSnapshot;
    html += '<div class="panel"><h2>确认版对照</h2>';
    if (!snap) {
      html += '<p class="muted small">还没有生成确认版。在“确认版与复核”页生成后，这里会并排显示两版差异，供另一位同事复核。</p>';
    } else {
      html += '<div class="snapshot-meta">确认版生成于 ' + esc(snap.at) +
        (snap.note ? '，备注：' + esc(snap.note) : '') + '，容差 ' + snap.tolerance.toFixed(2) + 's，共 ' +
        snap.laps.length + ' 圈</div>';
      const diffs = diffLaps(snap.laps, laps);
      if (!diffs.length) {
        html += '<p><span class="tag ok">两版一致</span> <span class="small muted">当前草稿与确认版没有差异。</span></p>';
      } else {
        html += '<table><thead><tr><th>队/圈</th><th>确认版</th><th>当前预览</th><th>差异</th></tr></thead><tbody>';
        for (const d of diffs) {
          html += '<tr class="review-row"><td>' + esc(teamById(d.teamId) ? teamById(d.teamId).name : d.teamId) +
            ' / 第' + (d.lapNo || '?') + '圈</td><td>' + esc(d.confirmed) + '</td><td>' + esc(d.preview) +
            '</td><td><span class="tag warn">' + esc(d.kind) + '</span></td></tr>';
        }
        html += '</tbody></table>';
      }
    }
    html += '</div>';
    return html;
  }

  function lapTable(laps, impactRecs, runnerHits) {
    let html = '<table><thead><tr><th>队</th><th>圈</th><th>过线时刻</th><th>生效跑者</th><th>状态</th><th>甲点记录</th><th>乙点记录</th><th>影响提示</th></tr></thead><tbody>';
    for (const lap of laps) {
      const team = teamById(lap.teamId);
      const runnerHit = runnerHits.get(lap.teamId + '#' + lap.lapNo);
      const hitMarks = [];
      if (lap.a && impactRecs.has(lap.a.recId)) hitMarks.push('甲点记录已更正');
      if (lap.b && impactRecs.has(lap.b.recId)) hitMarks.push('乙点记录已更正');
      if (runnerHit) hitMarks.push('跑者 ' + runnerHit.fromRunner + ' → ' + runnerHit.toRunner);
      if (lap.status === 'review') hitMarks.push('配对失效待复核：' + lap.reviewDetail);

      const statusTag = lap.status === 'review'
        ? '<span class="tag danger">待复核</span>'
        : (lap.decision && lap.decision.confirmed ? '<span class="tag ok">已确认</span>'
          : lap.decision && lap.decision.locked ? '<span class="tag lock">已锁定</span>'
          : '<span class="tag gray">预览</span>');

      html += '<tr class="' + (lap.status === 'review' ? 'review-row' : '') + '">' +
        '<td>' + esc(team ? team.name : lap.teamId) + '</td>' +
        '<td>第 ' + lap.lapNo + ' 圈</td>' +
        '<td>' + (lap.crossingTime != null ? fmt(lap.crossingTime) : '—') + '</td>' +
        '<td>' + esc(lap.runnerName) + '</td>' +
        '<td>' + statusTag + '</td>' +
        '<td>' + lapRefCell(lap.a) + '</td>' +
        '<td>' + lapRefCell(lap.b) + '</td>' +
        '<td class="small">' + (hitMarks.length ? hitMarks.map((m) => '<span class="tag warn">' + esc(m) + '</span>').join(' ') : '—') + '</td>' +
        '</tr>';
    }
    return html + '</tbody></table>';
  }

  function lapRefCell(ref) {
    if (!ref) return '<span class="tag danger">缺笔</span>';
    return '<span class="rec-ref">' + esc(ref.recId) + '</span><div class="small muted">' + pointName(ref.point) +
      ' 第' + ref.pos + '次 / ' + fmt(ref.time) + (ref.correction ? ' <span class="corrected">(已更正)</span>' : '') + '</div>';
  }

  function diffLaps(oldLaps, newLaps) {
    const out = [];
    const keyOf = (l) => l.teamId + '#' + l.lapNo;
    const oldMap = new Map(oldLaps.map((l) => [keyOf(l), l]));
    const newMap = new Map(newLaps.map((l) => [keyOf(l), l]));
    for (const [k, o] of oldMap) {
      const n = newMap.get(k);
      const [teamId, lapNo] = k.split('#');
      if (!n) {
        out.push({ teamId, lapNo, confirmed: descLap(o), preview: '（该圈不存在）', kind: '圈数减少' });
        continue;
      }
      const diffs = [];
      if (o.crossingTime !== n.crossingTime) diffs.push('过线时刻 ' + fmt(o.crossingTime) + '→' + fmt(n.crossingTime));
      if (o.runnerName !== n.runnerName) diffs.push('跑者 ' + o.runnerName + '→' + n.runnerName);
      if (o.status !== n.status) diffs.push('状态 ' + o.status + '→' + n.status);
      const oa = o.a ? o.a.recId : null;
      const na = n.a ? n.a.recId : null;
      const ob = o.b ? o.b.recId : null;
      const nb = n.b ? n.b.recId : null;
      if (oa !== na || ob !== nb) diffs.push('引用记录变化');
      if (diffs.length) out.push({ teamId, lapNo, confirmed: descLap(o), preview: descLap(n), kind: diffs.join('；') });
    }
    for (const [k, n] of newMap) {
      if (!oldMap.has(k)) {
        const [teamId, lapNo] = k.split('#');
        out.push({ teamId, lapNo, confirmed: '（该圈不存在）', preview: descLap(n), kind: '新增圈' });
      }
    }
    return out;
  }

  function descLap(l) {
    const t = l.crossingTime != null ? fmt(l.crossingTime) : '—';
    return t + ' / ' + l.runnerName + ' / ' + (l.a ? l.a.recId : '缺') + '+' + (l.b ? l.b.recId : '缺');
  }

  // ---------- 确认版页 ----------

  function renderConfirmed(analysis) {
    const snap = state.confirmedSnapshot;
    let html = '<div class="panel"><h2>确认版</h2>' +
      '<p class="small muted">确认版是一份带时间戳的只读快照（含每一圈的两笔记录引用、全部更正与复核项），可导出交给另一位同事用“导入确认版复核”打开。草稿继续编辑不会改动它。</p>';

    if (!snap) {
      html += '<div class="inline-form">' +
        '<input type="text" placeholder="版本备注（可选，如：第一轮核对 / 张三）" id="snapshot-note" style="width:300px">' +
        '<button class="btn primary" data-act="make-snapshot">生成确认版</button></div>';
      if (analysis.reviewPairs.length) {
        html += '<p class="small" style="color:var(--warn)"><b>提示：</b>仍有 ' + analysis.reviewPairs.length +
          ' 条待复核决定会原样进入快照，请先处理或在复核意见中说明。</p>';
      }
    } else {
      html += '<div class="snapshot-meta">生成于 <b>' + esc(snap.at) + '</b>' +
        (snap.note ? '，备注：' + esc(snap.note) : '') + '<br>容差 ' + snap.tolerance.toFixed(2) +
        's ｜ 圈数 ' + snap.laps.length + ' ｜ 待复核 ' + snap.review.length + ' ｜ 未配对 ' + snap.unmatched.length + '</div>' +
        '<div class="inline-form">' +
        '<button class="btn primary" data-act="download-snapshot">导出确认版 JSON</button>' +
        '<button class="btn" data-act="regen-snapshot">用当前草稿重新生成</button>' +
        '<button class="btn danger" data-act="clear-snapshot">清除确认版</button></div>' +
        '<h3>确认版圈数（每圈可追溯两笔记录）</h3>' +
        '<table><thead><tr><th>队</th><th>圈</th><th>过线时刻</th><th>跑者</th><th>状态</th><th>甲点</th><th>乙点</th></tr></thead><tbody>';
      for (const lap of snap.laps) {
        const team = state.teams.find((t) => t.id === lap.teamId);
        html += '<tr class="' + (lap.status === 'review' ? 'review-row' : '') + '">' +
          '<td>' + esc(team ? team.name : lap.teamId) + '</td><td>第' + lap.lapNo + '圈</td>' +
          '<td>' + (lap.crossingTime != null ? fmt(lap.crossingTime) : '—') + '</td>' +
          '<td>' + esc(lap.runnerName) + '</td>' +
          '<td>' + (lap.status === 'review' ? '<span class="tag danger">待复核</span>'
            : (lap.decision && lap.decision.confirmed ? '<span class="tag ok">已确认</span>' : '<span class="tag gray">已锁定/自动</span>')) + '</td>' +
          '<td>' + (lap.a ? '<span class="rec-ref">' + esc(lap.a.recId) + '</span> ' + fmt(lap.a.time) : '<span class="tag danger">缺笔</span>') + '</td>' +
          '<td>' + (lap.b ? '<span class="rec-ref">' + esc(lap.b.recId) + '</span> ' + fmt(lap.b.time) : '<span class="tag danger">缺笔</span>') + '</td></tr>';
      }
      html += '</tbody></table>';
    }
    html += '</div>';

    html += '<div class="panel"><h2>导入确认版复核（只读）</h2>' +
      '<p class="small muted">打开别人导出的确认版 JSON，页面切换为只读复核视图；点击“退出只读复核”即回到自己的草稿。</p>' +
      '<label class="btn primary" for="file-import-snapshot">选择确认版文件</label>' +
      (reviewerSnapshot ? ' <button class="btn" data-act="exit-reviewer">退出只读复核</button>' : '') +
      '</div>';
    return html;
  }

  function renderReviewer() {
    const snap = reviewerSnapshot;
    let html = '<div class="banner info"><b>只读复核视图</b>：确认版生成于 ' + esc(snap.at) +
      (snap.note ? '，备注：' + esc(snap.note) : '') + '。此视图下不能编辑；<button class="btn small-btn" data-act="exit-reviewer">退出复核</button></div>';
    html += '<div class="panel"><h2>确认版全部圈数</h2>' +
      '<table><thead><tr><th>队</th><th>圈</th><th>过线时刻</th><th>跑者</th><th>状态</th><th>甲点记录</th><th>乙点记录</th></tr></thead><tbody>';
    for (const lap of snap.laps) {
      const team = snap.teams.find((t) => t.id === lap.teamId);
      html += '<tr class="' + (lap.status === 'review' ? 'review-row' : '') + '">' +
        '<td>' + esc(team ? team.name : lap.teamId) + '</td><td>第' + lap.lapNo + '圈</td>' +
        '<td>' + (lap.crossingTime != null ? fmt(lap.crossingTime) : '—') + '</td><td>' + esc(lap.runnerName) + '</td>' +
        '<td>' + (lap.status === 'review' ? '<span class="tag danger">待复核 ' + esc(lap.reviewDetail || '') + '</span>' : '<span class="tag ok">有效</span>') + '</td>' +
        '<td>' + (lap.a ? '<span class="rec-ref">' + esc(lap.a.recId) + '</span> ' + fmt(lap.a.time) + (lap.a.correction ? ' <span class="corrected">(更正自 ' + fmt(lap.a.correction.from) + ')</span>' : '') : '<span class="tag danger">缺笔</span>') + '</td>' +
        '<td>' + (lap.b ? '<span class="rec-ref">' + esc(lap.b.recId) + '</span> ' + fmt(lap.b.time) + (lap.b.correction ? ' <span class="corrected">(更正自 ' + fmt(lap.b.correction.from) + ')</span>' : '') : '<span class="tag danger">缺笔</span>') + '</td></tr>';
    }
    html += '</tbody></table></div>';
    if (snap.review.length || snap.unmatched.length) {
      html += '<div class="panel"><h2>快照中的遗留问题</h2><ul>';
      for (const rv of snap.review) html += '<li><span class="tag danger">待复核</span> <span class="rec-ref">' + esc(rv.key) + '</span> ' + esc(rv.detail) + '</li>';
      for (const u of snap.unmatched) html += '<li><span class="tag warn">未配对</span> <span class="rec-ref">' + esc(u.id) + '</span> ' + pointName(u.point) + ' ' + fmt(u.time) + '</li>';
      html += '</ul></div>';
    }
    return html;
  }

  // ---------- 历史页 ----------

  function renderHistory() {
    const unconfirmed = hasUnconfirmedWork();
    let html = '<div class="panel"><h2>更正与操作历史</h2>';
    html += '<p class="small muted">' + (unconfirmed
      ? '<span class="tag warn">存在未确认的更正</span> 这些更正已自动保存在本机浏览器，刷新页面后仍在；生成确认版后即固化进快照。'
      : '<span class="tag ok">草稿与确认口径一致</span> 当前没有未确认更正。') + '</p>';
    if (!state.history.length) {
      html += '<p class="muted small">暂无操作记录。</p></div>';
      return html;
    }
    html += state.history.map((h) =>
      '<div class="history-item"><span class="tag gray">' + esc(h.kind) + '</span> ' + esc(h.message) +
      ' <span class="at">' + new Date(h.at).toLocaleString() + '</span></div>').join('');
    return html + '</div>';
  }

  // ---------- 事件处理 ----------

  function inputVal(id) {
    const el = document.getElementById(id);
    return el ? el.value : '';
  }

  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;

    try {
      switch (act) {
        case 'correct-record': {
          const v = Number(inputVal('corr-' + btn.dataset.id));
          runAction(() => E.correctRecord(state, btn.dataset.id, v, inputVal('reason-' + btn.dataset.id)), '过线时间已更正，受影响的圈已标出');
          break;
        }
        case 'undo-record':
          runAction(() => E.undoRecordCorrection(state, btn.dataset.id), '已撤销过线更正');
          break;
        case 'correct-handover': {
          const v = Number(inputVal('hcorr-' + btn.dataset.id));
          runAction(() => E.correctHandover(state, btn.dataset.id, v, inputVal('hreason-' + btn.dataset.id)), '交接时间已更正，跑者归属变化已标出');
          break;
        }
        case 'undo-handover':
          runAction(() => E.undoHandoverCorrection(state, btn.dataset.id), '已撤销交接更正');
          break;
        case 'lock':
          runAction(() => E.lockPair(state, btn.dataset.a, btn.dataset.b), '配对已锁定');
          break;
        case 'unlock':
          runAction(() => E.unlockPair(state, btn.dataset.key), '已解锁');
          break;
        case 'confirm':
          runAction(() => E.confirmPair(state, btn.dataset.key), '配对已确认');
          break;
        case 'unconfirm':
          runAction(() => E.unconfirmPair(state, btn.dataset.key), '已撤销确认（保留为草稿）');
          break;
        case 'adopt':
          runAction(() => E.adoptScheme(state, btn.dataset.team, btn.dataset.sig), '已采用该方案并锁定（已确认的决定未受影响）');
          break;
        case 'review-reaffirm':
          runAction(() => E.resolveReview(state, btn.dataset.key, 'reaffirm', inputVal('review-note-' + btn.dataset.key)), '已登记复核意见并保留原决定');
          break;
        case 'review-release':
          runAction(() => E.resolveReview(state, btn.dataset.key, 'release', inputVal('review-note-' + btn.dataset.key)), '原配对已解除，记录回到自由配对池');
          break;
        case 'make-snapshot':
        case 'regen-snapshot':
          runAction(() => E.buildSnapshot(state, inputVal('snapshot-note')), '确认版已生成/更新');
          break;
        case 'clear-snapshot':
          if (confirm('确认清除确认版？草稿数据不受影响。')) runAction(() => E.clearSnapshot(state), '确认版已清除');
          break;
        case 'download-snapshot':
          if (state.confirmedSnapshot) exportJson(state.confirmedSnapshot, 'relay-confirmed-' + Date.now() + '.json');
          break;
        case 'demo-lock-default':
          runAction(() => {
            E.lockPair(state, 'rec-demo-A-1', 'rec-demo-B-1', '样例演练');
            E.lockPair(state, 'rec-demo-A-2', 'rec-demo-B-2', '样例演练');
          }, '两笔默认配对已锁定');
          break;
        case 'demo-correct-13':
          runAction(() => E.correctRecord(state, 'rec-demo-A-1', 13.0, '样例：手记早了'), 'A1 已更正为 13.0s，原配对进入复核池');
          break;
        case 'demo-undo':
          runAction(() => E.undoRecordCorrection(state, 'rec-demo-A-1'), '已撤销样例更正');
          break;
        case 'demo-reset':
          if (confirm('重置样例队的全部更正与锁定？其他队不受影响。')) resetDemo();
          break;
        case 'exit-reviewer':
          reviewerSnapshot = null;
          history.replaceState(null, '', location.pathname);
          render();
          break;
        default:
          break;
      }
    } catch (err) {
      toast(err.message, true);
    }
  });

  function resetDemo() {
    const fresh = E.createInitialState();
    const freshDemo = fresh.records.filter((r) => r.teamId === 'demo');
    const oldById = new Map(state.records.map((r) => [r.id, r]));
    for (const fr of freshDemo) {
      const old = oldById.get(fr.id);
      if (old) {
        old.time = fr.time;
        old.originalTime = fr.originalTime;
        old.pos = fr.pos;
        old.correction = null;
      }
    }
    for (const key of Object.keys(state.decisions)) {
      if (key.includes('demo')) delete state.decisions[key];
    }
    state.history.unshift({ at: new Date().toISOString(), kind: 'demo-reset', message: '重置样例队的更正与锁定', details: null });
    saveState();
    render();
    toast('样例已重置');
  }

  // 页签
  document.getElementById('tabs').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-tab]');
    if (!btn) return;
    currentTab = btn.dataset.tab;
    localStorage.setItem(TAB_KEY, currentTab);
    render();
  });

  // 容差
  const tolInput = document.getElementById('tolerance-input');
  tolInput.value = state.tolerance;
  tolInput.addEventListener('change', () => {
    runAction(() => E.setTolerance(state, Number(tolInput.value), '界面调整'), '容差已更新，失效的人工决定进入复核池');
    tolInput.value = state.tolerance;
  });

  // 草稿导入导出 / 重置
  document.getElementById('btn-export-state').addEventListener('click', () => {
    exportJson(state, 'relay-draft-' + Date.now() + '.json');
  });

  document.getElementById('file-import-state').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    try {
      const obj = await readJsonFile(file);
      if (!obj || !Array.isArray(obj.records) || !Array.isArray(obj.teams)) throw new Error('不是有效的草稿文件');
      state = obj;
      saveState();
      render();
      toast('草稿已导入');
    } catch (err) {
      toast(err.message, true);
    } finally {
      ev.target.value = '';
    }
  });

  document.getElementById('btn-reset').addEventListener('click', () => {
    if (!confirm('放弃本机全部草稿（更正、锁定、确认版），恢复初始模拟数据？')) return;
    state = E.createInitialState();
    reviewerSnapshot = null;
    saveState();
    render();
    toast('已恢复初始模拟数据');
  });

  document.getElementById('file-import-snapshot').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    try {
      const obj = E.validateSnapshot(await readJsonFile(file));
      reviewerSnapshot = obj;
      currentTab = 'confirmed';
      localStorage.setItem(TAB_KEY, 'confirmed');
      render();
      toast('已进入只读复核视图');
    } catch (err) {
      toast(err.message, true);
    } finally {
      ev.target.value = '';
    }
  });

  // 首次载入提示未确认更正
  if (hasUnconfirmedWork()) {
    setTimeout(() => toast('检测到上次未确认的更正，已从本机恢复'), 400);
  }

  render();
})();
