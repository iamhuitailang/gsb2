/*
 * 应用层：渲染界面、处理交互、串联引擎与持久化。
 * 依赖 data.js / engine.js / storage.js（均通过全局对象挂载，可直接以 file:// 打开）。
 */
(function () {
  'use strict';

  var D = window.GRData;
  var E = window.GREngine;
  var S = window.GRStorage;

  // ---------------- 状态 ----------------
  var draftState = S.loadDraft();
  var appState = S.loadAppState();
  if (!D.SAMPLES.some(function (s) { return s.id === appState.selectedSampleId; })) {
    appState.selectedSampleId = D.SAMPLES[0].id;
  }
  var freezes = S.loadFreezes();
  var expandedRows = {};
  var expandedDetails = {};

  // ---------------- 工具 ----------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function currentSample() {
    return D.SAMPLES.filter(function (s) { return s.id === appState.selectedSampleId; })[0];
  }

  function referenceRules() {
    return D.REFERENCE_RULES.map(function (r) { return E.clone(r); });
  }

  function computeAll() {
    var ref = E.scoreAll(D.SAMPLES, referenceRules());
    var draft = E.scoreAll(D.SAMPLES, draftState.rules);
    var diffs = {};
    D.SAMPLES.forEach(function (s) {
      diffs[s.id] = E.diffResults(ref[s.id], draft[s.id]);
    });
    return { ref: ref, draft: draft, diffs: diffs };
  }

  function persistAppState() {
    S.saveAppState(appState);
  }

  function markDirty() {
    draftState.meta.dirty = true;
    renderMeta();
    renderAllResults();
    renderFreezes();
  }

  function toast(msg, kind) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.hidden = true; }, 2400);
  }

  function typeClass(type) {
    return {
      wrong_char: 'mk-wrong',
      missing_char: 'mk-missing',
      extra_char: 'mk-extra',
      wrong_punct: 'mk-punct',
      wrong_tone: 'mk-tone'
    }[type] || 'mk-wrong';
  }

  /* 把带错误标注的文本渲染成带角标的片段。
   * wrong_*：answer/response 同位置替换，各自显示自己的字；
   * missing_char：仅答案侧有字，学生侧在插入位置显示虚线占位；
   * extra_char：仅学生侧有字，答案侧在插入位置显示浅色占位。 */
  function renderMarkedText(text, errors, kind) {
    if (!errors.length) { return esc(text); }
    var sorted = errors.slice().sort(function (a, b) { return a.index - b.index; });
    var html = '';
    var pos = 0;
    sorted.forEach(function (err, i) {
      var idx = err.index;
      var shown;
      var pureInsert = false;
      if (err.type === 'extra_char') {
        if (kind === 'answer') {
          shown = '·';
          pureInsert = true;
        } else {
          shown = err.responseChar || '·';
        }
      } else if (err.type === 'missing_char' && kind === 'response') {
        shown = '·';
        pureInsert = true;
      } else {
        shown = kind === 'answer'
          ? (err.answerChar || err.answerToken || '·')
          : (err.responseChar || err.responseToken || '·');
      }
      if (idx > pos) { html += esc(text.slice(pos, idx)); }
      html += '<span class="mk ' + typeClass(err.type) + (pureInsert ? ' mk-insert' : '') +
        '" data-idx="' + (i + 1) + '">' + esc(shown) + '</span>';
      pos = pureInsert ? idx : idx + 1;
    });
    if (pos < text.length) { html += esc(text.slice(pos)); }
    return html;
  }

  function renderMarkedTokens(sample, kind) {
    var text = kind === 'answer' ? sample.answer : kind === 'response' ? sample.response : sample.answer;
    if (!sample.tokenized) {
      return renderMarkedText(text, sample.errors, kind);
    }
    var tokens = text.split(/\s+/);
    var sortedErrors = sample.errors.slice().sort(function (a, b) { return a.index - b.index; });
    var html = '';
    var pos = 0;
    sortedErrors.forEach(function (err, sortedIndex) {
      var idx = err.index;
      while (pos < idx && pos < tokens.length) { html += esc(tokens[pos]) + ' '; pos += 1; }
      if (err.type === 'extra_char' && kind === 'answer') {
        html += '<span class="mk mk-extra mk-insert" data-idx="' + (sortedIndex + 1) + '">·</span> ';
        // 答案侧没有这个 token，位置指针不前移
        return;
      }
      var shown = kind === 'answer'
        ? (err.answerToken || err.answerChar || tokens[idx] || '·')
        : (err.responseToken || err.responseChar || tokens[idx] || '·');
      html += '<span class="mk ' + typeClass(err.type) + '" data-idx="' + (sortedIndex + 1) + '">' +
        esc(shown) + '</span> ';
      pos = idx + 1;
    });
    while (pos < tokens.length) { html += esc(tokens[pos]) + (pos < tokens.length - 1 ? ' ' : ''); pos += 1; }
    return html.trim();
  }

  // ---------------- 样本面板 ----------------
  function renderSampleTabs() {
    $('#sample-tabs').innerHTML = D.SAMPLES.map(function (s) {
      return '<button class="sample-tab' + (s.id === appState.selectedSampleId ? ' active' : '') +
        '" data-sample="' + s.id + '" type="button">' + esc(s.title) + '</button>';
    }).join('');
  }

  function renderSamplePanel() {
    var sample = currentSample();
    var errorsHtml = sample.errors.map(function (err, i) {
      return '<div class="error-item">' +
        '<span class="error-badge">' + (i + 1) + '</span>' +
        '<span class="error-type-tag">' + esc(E.errorTypeLabel(err.type)) + '</span>' +
        '<span class="error-note">' + esc(err.note) + '</span>' +
        '</div>';
    }).join('');

    $('#sample-panel').innerHTML =
      '<div class="question-text"><span class="label">题目</span>' + esc(sample.question) + '</div>' +
      '<div class="text-line"><span class="line-label">标准答案</span><span class="marked-text">' +
      renderMarkedTokens(sample, 'answer') + '</span></div>' +
      '<div class="text-line"><span class="line-label">学生答案</span><span class="marked-text">' +
      renderMarkedTokens(sample, 'response') + '</span></div>' +
      '<div class="error-list"><h3>错误清单（共 ' + sample.errors.length + ' 处，角标与上方文本对应）</h3>' +
      errorsHtml + '</div>';
  }

  // ---------------- 结果区 ----------------
  function renderResultTabs() {
    $all('#result-tabs .tab-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === appState.activeTab);
    });
  }

  function selectedRowsFor(sampleId) {
    var map = appState.selectedDiffRows[sampleId] || [];
    var set = {};
    map.forEach(function (k) { set[k] = true; });
    return set;
  }

  function deltaClass(v) {
    return v > 0 ? 'neg' : (v < 0 ? 'pos' : 'zero');
  }

  function renderScoreStrip(diff) {
    var dClass = diff.totalDelta > 0 ? 'neg' : (diff.totalDelta < 0 ? 'pos' : 'zero');
    var sign = diff.totalDelta > 0 ? '+' : '';
    return '<div class="score-strip">' +
      '<div class="score-box ref"><div class="sb-label">参考规则得分</div>' +
      '<div class="sb-value">' + diff.refScore + '</div><div>扣分 ' + diff.refDeduction + '</div></div>' +
      '<div class="score-box draft"><div class="sb-label">草稿规则得分</div>' +
      '<div class="sb-value">' + diff.draftScore + '</div><div>扣分 ' + diff.draftDeduction + '</div></div>' +
      '<div class="score-box delta"><div class="sb-label">总分差额（草稿-参考）</div>' +
      '<div class="sb-value ' + dClass + '">' + sign + diff.totalDelta + ' 分</div>' +
      '<div>得分差 ' + (diff.draftScore - diff.refScore) + '</div></div>' +
      '</div>';
  }

  function renderCheckLine(diff) {
    if (diff.consistent) {
      return '<div class="check-line ok">✓ 核对一致：各分项扣分差合计（' + formatSigned(diff.rowSum) +
        '）= 总分差额（' + formatSigned(diff.totalDelta) + '）</div>';
    }
    return '<div class="check-line fail">✗ 核对失败：分项差合计 ' + diff.rowSum +
      ' ≠ 总分差额 ' + diff.totalDelta + '</div>';
  }

  function formatSigned(v) {
    return (v > 0 ? '+' : '') + v;
  }

  function modeText(mode) {
    return mode === 'independent' ? '独立扣分' : '同组只扣一次';
  }

  function renderCharge(item) {
    var groupNote = item.mode === 'grouped'
      ? '（分组：' + esc(D.GROUP_KEYS[item.groupKey].label) + ' = ' + esc(item.groupLabel) + '）'
      : '';
    return '<div class="charge-line"><span class="mode-tag">' + modeText(item.mode) + '</span>' +
      esc(item.ruleName) + groupNote +
      '<span class="pen">−' + item.penalty + ' 分</span></div>';
  }

  /* 分支选择明细：每条错误实际命中的规则 + 落选规则原因 */
  function renderBranchBox(items) {
    if (!items.length) { return ''; }
    var lines = [];
    items.forEach(function (item) {
      item.errors.forEach(function (em) {
        var err = em.error;
        var match = em.match;
        var picked = match.selected
          ? '<span class="pick-name">' + esc(match.selected.name) + '</span>（扣 ' +
            match.selected.penalty + ' 分，' + modeText(match.selected.mode) + '）'
          : '<span class="pick-name">无规则命中，不扣分</span>';
        var alts = (match.alternatives || []).map(function (a) {
          return '<div class="branch-alt' + (a.active ? '' : ' off') + '">' +
            esc(a.ruleName) + '：' + esc(a.reason) + '</div>';
        }).join('');
        lines.push('<div class="branch-pick"><span class="error-badge">·</span>' +
          esc(E.errorTypeLabel(err.type)) + '「' + esc(err.note) + '」→ ' + picked + alts + '</div>');
      });
    });
    return '<div class="branch-box"><h4>实际选择的分支与冲突落选原因</h4>' + lines.join('') + '</div>';
  }

  function rowErrorNames(diffRow) {
    var sample = currentSample();
    return diffRow.errorIds.map(function (id) {
      var err = sample.errors.filter(function (e) { return e.id === id; })[0];
      return err ? err.note : id;
    }).join('；');
  }

  function renderDiffRow(diff, row, selectedSet) {
    var expanded = !!expandedRows[row.rowKey];
    var selected = !!selectedSet[row.rowKey];
    var badges = '';
    if (row.kind === 'added') { badges += '<span class="badge badge-added">新增扣分</span>'; }
    if (row.kind === 'removed') { badges += '<span class="badge badge-removed">取消扣分</span>'; }
    if (row.branchChanged) { badges += '<span class="badge badge-branch">分支切换</span>'; }
    if (row.groupChanged) { badges += '<span class="badge badge-group">独立/分组变化</span>'; }
    if (row.delta !== 0 && !badges) { badges += '<span class="badge badge-changed">分值变化</span>'; }

    var body = '';
    if (expanded) {
      body = '<div class="diff-row-body">' +
        '<div class="side-by-side">' +
        '<div class="side-panel ref"><h4>参考规则（保持只读）</h4>' +
        (row.refItems.length ? row.refItems.map(renderCharge).join('') : '<div class="empty-note">本侧无扣分</div>') +
        renderBranchBox(row.refItems) +
        '</div>' +
        '<div class="side-panel draft"><h4>草稿规则</h4>' +
        (row.draftItems.length ? row.draftItems.map(renderCharge).join('') : '<div class="empty-note">本侧无扣分</div>') +
        renderBranchBox(row.draftItems) +
        '</div>' +
        '</div></div>';
    }

    return '<div class="diff-row' + (selected ? ' selected' : '') + '" data-rowkey="' + esc(row.rowKey) + '">' +
      '<div class="diff-row-head" data-toggle="' + esc(row.rowKey) + '">' +
      '<input type="checkbox" class="row-check" data-rowkey="' + esc(row.rowKey) + '"' +
      (selected ? ' checked' : '') + ' aria-label="选择比较项">' +
      '<div class="row-title"><div>' + badges + ' ' + esc(rowErrorNames(row)) + '</div>' +
      '<div class="row-errors">错误 id：' + esc(row.errorIds.join(', ')) + '</div></div>' +
      '<div class="penalty-cell"><span class="pc-label">参考扣分</span><span class="pc-value">' +
      row.refPenalty + '</span></div>' +
      '<div class="penalty-cell"><span class="pc-label">草稿扣分</span><span class="pc-value">' +
      row.draftPenalty + '</span></div>' +
      '<span class="delta-chip ' + deltaClass(row.delta) + '">' + formatSigned(row.delta) + '</span>' +
      '</div>' + body + '</div>';
  }

  function renderDetailList(result, sideName) {
    if (!result.items.length) {
      return '<div class="empty-note">该样本在' + sideName + '下没有产生扣分。</div>';
    }
    return result.items.map(function (item) {
      var key = sideName + '|' + item.itemKey;
      var expanded = !!expandedDetails[key];
      var errLines = item.errors.map(function (em) {
        return '<div class="di-err">' + esc(em.error.note) + '</div>';
      }).join('');
      var groupNote = item.mode === 'grouped'
        ? ' · 同组「' + esc(item.groupLabel) + '」共 ' + item.errors.length + ' 处只扣一次'
        : ' · 每处独立扣分';
      return '<div class="detail-item"><div class="detail-head" data-detail-toggle="' + esc(key) + '">' +
        '<span class="di-rule">' + esc(item.ruleName) + groupNote + '</span>' +
        '<span class="di-pen">−' + item.penalty + ' 分</span></div>' +
        (expanded ? '<div class="detail-body">' + errLines + renderBranchBox([item]) +
          '</div>' : '') +
        '</div>';
    }).join('');
  }

  function renderResults() {
    var computed = computeAll();
    var sample = currentSample();
    var diff = computed.diffs[sample.id];
    var panel = $('#result-panel');

    if (appState.activeTab === 'diff') {
      var selectedSet = selectedRowsFor(sample.id);
      var rowsHtml = diff.rows.map(function (row) {
        return renderDiffRow(diff, row, selectedSet);
      }).join('');
      var unchargedHtml = diff.unchargedBoth.length
        ? '<div class="uncharged-line">以下错误在两套规则下均未命中任何启用规则，不参与扣分：' +
          diff.unchargedBoth.map(function (e) { return esc(e.note); }).join('；') + '</div>'
        : '';
      panel.innerHTML = renderScoreStrip(diff) + renderCheckLine(diff) +
        '<p class="hint">勾选分项可固定比较项（切换样本或重新加载页面后自动恢复）；点击行展开查看双方扣分明细与分支选择。</p>' +
        rowsHtml + unchargedHtml;
      bindDiffEvents();
    } else if (appState.activeTab === 'ref') {
      var refResult = computed.ref[sample.id];
      panel.innerHTML = renderSingleHeader('参考规则评分明细（只读基线）', refResult) +
        renderDetailList(refResult, 'ref') + renderUnchargedBlock(refResult);
      bindDetailEvents();
    } else {
      var draftResult = computed.draft[sample.id];
      panel.innerHTML = renderSingleHeader('草稿规则评分明细', draftResult) +
        renderDetailList(draftResult, 'draft') + renderUnchargedBlock(draftResult);
      bindDetailEvents();
    }
  }

  function renderAllResults() {
    renderResults();
  }

  function renderSingleHeader(title, result) {
    return '<h3 style="margin:0 0 10px;font-size:14px;">' + esc(title) + '</h3>' +
      '<div class="score-strip">' +
      '<div class="score-box"><div class="sb-label">满分</div><div class="sb-value">' + result.fullScore + '</div></div>' +
      '<div class="score-box"><div class="sb-label">扣分合计</div><div class="sb-value">' +
      result.deduction + '</div></div>' +
      '<div class="score-box"><div class="sb-label">最终得分</div><div class="sb-value">' +
      result.score + '</div></div></div>';
  }

  function renderUnchargedBlock(result) {
    if (!result.uncharged.length) { return ''; }
    return '<div class="uncharged-line">未扣分错误：' +
      result.uncharged.map(function (u) {
        return esc(u.error.note) + '（' + esc(u.reason) + '）';
      }).join('；') + '</div>';
  }

  function bindDiffEvents() {
    $all('.row-check').forEach(function (cb) {
      cb.addEventListener('click', function (ev) { ev.stopPropagation(); });
      cb.addEventListener('change', function () {
        var sampleId = appState.selectedSampleId;
        var list = appState.selectedDiffRows[sampleId] || [];
        var key = cb.dataset.rowkey;
        if (cb.checked) {
          if (list.indexOf(key) === -1) { list.push(key); }
        } else {
          list = list.filter(function (k) { return k !== key; });
        }
        appState.selectedDiffRows[sampleId] = list;
        persistAppState();
        renderResults();
      });
    });
    $all('[data-toggle]').forEach(function (head) {
      head.addEventListener('click', function () {
        var key = head.dataset.toggle;
        expandedRows[key] = !expandedRows[key];
        renderResults();
      });
    });
  }

  function bindDetailEvents() {
    $all('[data-detail-toggle]').forEach(function (head) {
      head.addEventListener('click', function () {
        var key = head.dataset.detailToggle;
        expandedDetails[key] = !expandedDetails[key];
        renderResults();
      });
    });
  }

  // ---------------- 规则编辑器 ----------------
  function renderMeta() {
    var meta = draftState.meta;
    var savedText = meta.savedAt ? '已保存：' + new Date(meta.savedAt).toLocaleString() : '尚未保存';
    $('#draft-meta').innerHTML =
      '<span><span class="dirty-dot ' + (meta.dirty ? 'on' : 'off') + '"></span>' +
      (meta.dirty ? '有未保存的修改' : savedText) + '</span>' +
      '<div class="pending-box"><label>保存时标记一项仍待确认：</label>' +
      '<select id="pending-rule-select">' +
      '<option value="">（不标记）</option>' +
      draftState.rules.map(function (r) {
        return '<option value="' + esc(r.id) + '"' + (meta.pendingRuleId === r.id ? ' selected' : '') +
          '>' + esc(r.name) + '</option>';
      }).join('') +
      '</select><input id="pending-note" type="text" placeholder="待确认说明，例如：分值调整需教研组复核" value="' +
      esc(meta.pendingNote || '') + '"></div>';

    $('#pending-rule-select').addEventListener('change', function () {
      draftState.meta.pendingRuleId = this.value || null;
      draftState.meta.dirty = true;
      renderMeta();
      renderRuleEditor();
    });
    $('#pending-note').addEventListener('input', function () {
      draftState.meta.pendingNote = this.value;
      draftState.meta.dirty = true;
      renderMetaKeepFocus('pending-note');
    });
  }

  function renderMetaKeepFocus(focusId) {
    var el = document.getElementById(focusId);
    var pos = el ? el.selectionStart : null;
    renderMeta();
    if (el) {
      var next = document.getElementById(focusId);
      if (next && pos !== null) { next.focus(); next.setSelectionRange(pos, pos); }
    }
  }

  function renderRuleEditor() {
    var pendingId = draftState.meta.pendingRuleId;
    var topRules = draftState.rules.filter(function (r) { return !r.parentId; });

    function renderRule(rule, depth) {
      var children = draftState.rules.filter(function (r) { return r.parentId === rule.id; });
      var isPending = pendingId === rule.id;
      var parent = rule.parentId
        ? draftState.rules.filter(function (r) { return r.id === rule.parentId; })[0]
        : null;

      var html = '<div class="rule-card' + (isPending ? ' pending' : '') + (rule.active ? '' : ' disabled') + '">' +
        '<div class="rule-card-inner' + (depth ? ' child' : '') + '">' +
        '<div class="rule-title-row">' +
        '<span class="rt-name">' + esc(rule.name) + '</span>' +
        '<span class="rt-id mono">' + esc(rule.id) + '</span>' +
        (isPending ? '<span class="badge badge-pending">待确认</span>' : '') +
        (!rule.active ? '<span class="badge badge-off">已停用</span>' : '') +
        '<label class="rule-toggle field-inline"><input type="checkbox" data-field="active" data-id="' +
        esc(rule.id) + '"' + (rule.active ? ' checked' : '') + '> 启用</label>' +
        '</div>' +
        '<div class="rule-grid">' +
        '<div class="field"><label>每次扣分（分）</label><input type="number" min="0" step="1" ' +
        'data-field="penalty" data-id="' + esc(rule.id) + '" value="' + rule.penalty + '"></div>' +
        '<div class="field"><label>扣分方式</label><select data-field="mode" data-id="' + esc(rule.id) + '">' +
        '<option value="independent"' + (rule.mode === 'independent' ? ' selected' : '') +
        '>每处错误独立扣分</option>' +
        '<option value="grouped"' + (rule.mode === 'grouped' ? ' selected' : '') +
        '>同一次扣分（分组）</option></select></div>' +
        '<div class="field"><label>分组依据（分组模式生效）</label><select data-field="groupKey" data-id="' +
        esc(rule.id) + '">' +
        Object.keys(D.GROUP_KEYS).map(function (key) {
          return '<option value="' + key + '"' + (rule.groupKey === key ? ' selected' : '') + '>' +
            esc(D.GROUP_KEYS[key].label) + '</option>';
        }).join('') +
        '</select></div>' +
        '<div class="field"><label>适用错误类型</label><input type="text" disabled value="' +
        rule.types.map(E.errorTypeLabel).join('、') + '"></div>' +
        '<div class="field"><label>附加条件</label><input type="text" disabled value="' +
        esc(E.describeConditions(rule)) + '"></div>' +
        '<div class="field"><label>优先级（同深度时数字大者胜）</label><input type="number" step="1" ' +
        'data-field="priority" data-id="' + esc(rule.id) + '" value="' + rule.priority + '"></div>' +
        '</div>';

      if (parent) {
        html += '<div class="nesting-note">嵌套子规则：父规则「' + esc(parent.name) +
          '」与本规则同时命中时，本规则因嵌套深度更大而生效；父规则作为落选分支保留在扣分明细中。</div>';
      }
      if (children.length) {
        html += '<div class="nesting-note">含 ' + children.length +
          ' 条子规则；子规则条件满足时优先于本规则，条件不满足或停用时回退到本规则。</div>';
      }
      html += '</div></div>';
      children.forEach(function (c) { html += renderRule(c, depth + 1); });
      return html;
    }

    $('#rule-editor').innerHTML = topRules.map(function (r) { return renderRule(r, 0); }).join('');

    $all('#rule-editor [data-field]').forEach(function (input) {
      input.addEventListener('change', function () {
        var rule = draftState.rules.filter(function (r) { return r.id === input.dataset.id; })[0];
        var field = input.dataset.field;
        if (field === 'penalty' || field === 'priority') {
          rule[field] = Math.max(0, parseInt(input.value, 10) || 0);
        } else if (field === 'active') {
          rule[field] = input.checked;
        } else {
          rule[field] = input.value;
        }
        markDirty();
        renderRuleEditor();
      });
    });
  }

  // ---------------- 冻结与导出 ----------------
  function buildSnapshot(name) {
    var computed = computeAll();
    var now = Date.now();
    return {
      format: 'gr-freeze',
      version: D.VERSION,
      id: 'fz-' + now + '-' + Math.random().toString(36).slice(2, 7),
      name: name || ('冻结于 ' + new Date(now).toLocaleString()),
      createdAt: now,
      refRuleHash: E.ruleHash(referenceRules()),
      draftRuleHash: E.ruleHash(draftState.rules),
      draftMeta: E.clone(draftState.meta),
      selectedDiffRows: E.clone(appState.selectedDiffRows),
      samples: D.SAMPLES.map(function (s) { return E.clone(s); }),
      results: D.SAMPLES.map(function (s) {
        return {
          sampleId: s.id,
          ref: computed.ref[s.id],
          draft: computed.draft[s.id],
          diff: computed.diffs[s.id]
        };
      })
    };
  }

  function downloadJson(obj, filename) {
    var blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderFreezes() {
    var panel = $('#freeze-panel');
    if (!freezes.length) {
      panel.innerHTML = '<div class="freeze-empty">还没有冻结结果。修改规则前先冻结一份，后续对比可保留当时的分数。</div>';
      return;
    }
    var currentDraftHash = E.ruleHash(draftState.rules);
    panel.innerHTML = freezes.map(function (fz) {
      var sameHash = fz.draftRuleHash === currentDraftHash;
      var pendingText = '';
      if (fz.draftMeta && fz.draftMeta.pendingRuleId) {
        var rule = fz.results
          .map(function (r) { return r.draft.items.concat(r.ref.items); })
          .reduce(function (a, b) { return a.concat(b); }, [])
          .filter(function (it) { return it.ruleId === fz.draftMeta.pendingRuleId; })[0];
        var name = rule ? rule.ruleName : fz.draftMeta.pendingRuleId;
        pendingText = ' · 待确认项：' + esc(name) +
          (fz.draftMeta.pendingNote ? '（' + esc(fz.draftMeta.pendingNote) + '）' : '');
      }
      var rows = fz.results.map(function (r) {
        var sample = fz.samples.filter(function (s) { return s.id === r.sampleId; })[0];
        return '<tr><td>' + esc(sample ? sample.title : r.sampleId) + '</td>' +
          '<td>' + r.diff.refScore + '</td><td>' + r.diff.draftScore + '</td>' +
          '<td>' + r.diff.refDeduction + '</td><td>' + r.diff.draftDeduction + '</td>' +
          '<td class="' + (r.diff.consistent ? 'hash-same' : 'hash-mismatch') + '">' +
          (r.diff.consistent ? '✓ 一致' : '✗ 不一致') + '</td></tr>';
      }).join('');
      return '<div class="freeze-item">' +
        '<div class="freeze-head"><span class="fz-name">' + esc(fz.name) + '</span>' +
        '<span><button class="btn btn-small" data-export="' + esc(fz.id) + '">导出 JSON</button> ' +
        '<button class="btn btn-small btn-danger" data-remove="' + esc(fz.id) + '">删除</button></span></div>' +
        '<div class="freeze-meta">' + new Date(fz.createdAt).toLocaleString() +
        ' · 规则指纹 <span class="hash-tag">' + esc(fz.draftRuleHash) + '</span> ' +
        (sameHash
          ? '<span class="hash-same">与当前草稿一致</span>'
          : '<span class="hash-mismatch">草稿规则已变更，快照分数不受影响</span>') +
        pendingText + '</div>' +
        '<table class="freeze-table"><thead><tr><th>样例</th><th>参考得分</th><th>草稿得分</th>' +
        '<th>参考扣分</th><th>草稿扣分</th><th>明细核对</th></tr></thead><tbody>' +
        rows + '</tbody></table></div>';
    }).join('');

    $all('[data-export]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var fz = freezes.filter(function (x) { return x.id === btn.dataset.export; })[0];
        if (fz) {
          downloadJson(fz, 'dictation-scoring-freeze-' + fz.id + '.json');
          toast('已导出冻结快照');
        }
      });
    });
    $all('[data-remove]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        freezes = S.removeFreeze(btn.dataset.remove);
        renderFreezes();
        toast('已删除该冻结快照');
      });
    });
  }

  function validateSnapshot(obj) {
    if (!obj || obj.format !== 'gr-freeze' || !Array.isArray(obj.results) || !obj.id) {
      throw new Error('文件不是本工具导出的冻结快照');
    }
    obj.results.forEach(function (r) {
      if (!r.diff || typeof r.diff.totalDelta !== 'number' || typeof r.diff.rowSum !== 'number') {
        throw new Error('快照缺少评分差异数据');
      }
    });
  }

  // ---------------- 全局事件 ----------------
  function bindGlobalEvents() {
    $('#sample-tabs').addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-sample]');
      if (!btn) { return; }
      appState.selectedSampleId = btn.dataset.sample;
      persistAppState();
      renderSampleTabs();
      renderSamplePanel();
      renderResults();
    });

    $('#result-tabs').addEventListener('click', function (ev) {
      var btn = ev.target.closest('.tab-btn');
      if (!btn) { return; }
      appState.activeTab = btn.dataset.tab;
      persistAppState();
      renderResultTabs();
      renderResults();
    });

    $('#btn-save-draft').addEventListener('click', function () {
      draftState.meta.savedAt = Date.now();
      draftState.meta.dirty = false;
      S.saveDraft(draftState);
      renderMeta();
      toast('草稿已保存' + (draftState.meta.pendingRuleId ? '，并已标记待确认项' : ''), 'ok');
    });

    $('#btn-reset-draft').addEventListener('click', function () {
      if (!window.confirm('确定用参考规则覆盖当前草稿？待确认标记也会重置。')) { return; }
      var fresh = S.defaultDraftState();
      // “恢复为参考规则”语义：完全回到参考规则，不预置修改
      fresh.rules = referenceRules();
      fresh.meta.pendingRuleId = null;
      fresh.meta.pendingNote = '';
      draftState.rules = fresh.rules;
      draftState.meta = fresh.meta;
      S.saveDraft(draftState);
      renderMeta();
      renderRuleEditor();
      renderResults();
      renderFreezes();
      toast('草稿已恢复为参考规则');
    });

    $('#btn-freeze').addEventListener('click', function () {
      var snapshot = buildSnapshot();
      freezes = S.addFreeze(snapshot);
      renderFreezes();
      toast('已冻结当前全部样例的评分结果', 'ok');
    });

    $('#btn-import').addEventListener('click', function () {
      $('#import-file').click();
    });
    $('#import-file').addEventListener('change', function () {
      var file = this.files[0];
      this.value = '';
      if (!file) { return; }
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var obj = JSON.parse(reader.result);
          validateSnapshot(obj);
          var res = S.mergeImportedFreezes([obj]);
          freezes = res.list;
          renderFreezes();
          toast('导入成功，新增 ' + res.added + ' 份快照（重复 id 自动跳过）', 'ok');
        } catch (err) {
          toast('导入失败：' + err.message, 'error');
        }
      };
      reader.readAsText(file);
    });
  }

  // ---------------- 启动 ----------------
  function init() {
    renderSampleTabs();
    renderSamplePanel();
    renderResultTabs();
    renderMeta();
    renderRuleEditor();
    renderResults();
    renderFreezes();
    bindGlobalEvents();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
