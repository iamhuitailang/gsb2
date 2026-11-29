/*
 * UI 渲染与交互。所有 DOM 操作集中在此，数据逻辑走 NameplateEngine / NameplateStore。
 */
(function (global) {
  'use strict';

  const { store } = global.NameplateStore;
  const E = global.NameplateEngine;
  const D = global.NameplateData;

  const STATUS_LABEL = {
    auto: '自动替换',
    manual: '手工决定',
    conflict: '多条冲突',
    protected: '例外保留'
  };

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fieldLabel(key) {
    const f = D.FIELDS.find((x) => x.key === key);
    return f ? f.label : key;
  }

  function langLabel(key) {
    const l = D.LANGS.find((x) => x.key === key);
    return l ? l.label : key;
  }

  function fieldOptions(selectAny) {
    const opts = selectAny ? [`<option value="${D.FIELD_ANY}">全部字段</option>`] : [];
    for (const f of D.FIELDS) opts.push(`<option value="${f.key}">${f.label}</option>`);
    return opts.join('');
  }

  function langOptions() {
    return D.LANGS.map((l) => `<option value="${l.key}">${l.label}</option>`).join('');
  }

  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, 2400);
  }

  /* ---------- 高亮片段渲染 ---------- */
  function segmentsHTML(segments, showProjected) {
    return segments.map((seg) => {
      if (seg.type === 'text') return esc(seg.text);
      const cls = 'hl hl-' + seg.status;
      if (showProjected) {
        const changed = seg.finalText !== seg.text;
        return `<span class="${cls}" title="${esc(STATUS_LABEL[seg.status])}">`
          + esc(seg.text)
          + (changed ? `<span class="arrow">→</span><span class="projected-result">${esc(seg.finalText)}</span>` : '')
          + '</span>';
      }
      return `<span class="${cls}" title="${esc(STATUS_LABEL[seg.status])}">${esc(seg.text)}</span>`;
    }).join('');
  }

  function fieldHTML(analysis, text, showProjected) {
    return segmentsHTML(analysis.segments, showProjected);
  }

  /* ---------- 统计 ---------- */
  function badgeCountsMap(analysisAll) {
    const map = new Map();
    for (const b of analysisAll.badges) map.set(b.badgeId, b.counts);
    return map;
  }

  function renderStats(analysisAll) {
    const t = analysisAll.totals;
    const pending = analysisAll.badges
      .filter((b) => !store.state.appliedBadgeIds.includes(b.badgeId)).length;
    const html = [
      `<span class="stat-chip">名牌 <b>${store.state.badges.length}</b> 张</span>`,
      `<span class="stat-chip chip-auto">将自动替换 <b>${t.auto + t.manual}</b> 处</span>`,
      `<span class="stat-chip chip-conflict">待决定冲突 <b>${t.conflict}</b> 处</span>`,
      `<span class="stat-chip chip-protected">例外保留 <b>${t.protected}</b> 处</span>`,
      `<span class="stat-chip">待处理名牌 <b>${pending}</b> 张 / 已应用 <b>${store.state.appliedBadgeIds.length}</b> 张</span>`
    ].join('');
    document.getElementById('statsBar').innerHTML = html;
  }

  function badgeDotClass(counts, applied) {
    if (applied) return 'dot-applied';
    if (counts.conflict > 0) return 'dot-conflict';
    if (counts.auto > 0 || counts.manual > 0) return 'dot-auto';
    if (counts.protected > 0) return 'dot-protected';
    return 'dot-clean';
  }

  /* ---------- 单张视图 ---------- */
  function renderSingle(analysisAll) {
    const s = store.state;
    const countsMap = badgeCountsMap(analysisAll);
    const tabs = s.badges.map((b) => {
      const active = b.id === s.selectedBadgeId ? 'active' : '';
      const dot = badgeDotClass(countsMap.get(b.id) || E.baseCounts(), s.appliedBadgeIds.includes(b.id));
      return `<button class="badge-tab ${active}" data-badge="${b.id}"><span class="tab-dot ${dot}"></span>${esc(b.id)}</button>`;
    }).join('');

    const badge = s.badges.find((b) => b.id === s.selectedBadgeId) || s.badges[0];
    const analysis = analysisAll.badges.find((b) => b.badgeId === badge.id);
    const applied = s.appliedBadgeIds.includes(badge.id);

    const rows = D.FIELDS.map((f) => {
      const cells = D.LANGS.map((l) => {
        const a = analysis.fields[f.key][l.key];
        return `
          <div class="field-row">
            <div class="field-label"><span class="lang-tag">${l.label}</span></div>
            <div class="field-text" data-badge="${badge.id}" data-field="${f.key}" data-lang="${l.key}"
                 contenteditable="${global.NameplateUI.editMode ? 'true' : 'false'}"
                 spellcheck="false">${fieldHTML(a, badge[f.key][l.key], s.showProjected)}</div>
          </div>`;
      }).join('');
      return `<div class="field-block"><div class="field-label">${f.label}</div>${cells}</div>`;
    }).join('');

    document.getElementById('badgeArea').innerHTML = `
      <div class="badge-tabs">${tabs}</div>
      <div class="edit-toggle-row">
        <label><input type="checkbox" id="editModeToggle" ${global.NameplateUI.editMode ? 'checked' : ''} />
          编辑原文（修改后该字段旧的区间决定自动失效，其余决定保留）</label>
      </div>
      <div class="badge-card ${applied ? 'applied' : ''}">
        <div class="badge-ribbon">
          <span>名牌 ${esc(badge.id)}</span>
          ${applied ? '<span class="applied-tag">已应用</span>' : '<span>待处理</span>'}
        </div>
        <div class="badge-body">${rows}</div>
      </div>`;
  }

  /* ---------- 整批视图 ---------- */
  function renderBatch(analysisAll) {
    const s = store.state;
    const countsMap = badgeCountsMap(analysisAll);
    const cards = s.badges.map((badge) => {
      const analysis = analysisAll.badges.find((b) => b.badgeId === badge.id);
      const applied = s.appliedBadgeIds.includes(badge.id);
      const selected = s.selectedBadgeIds.includes(badge.id);
      const counts = countsMap.get(badge.id);
      const rows = D.FIELDS.map((f) => D.LANGS.map((l) => {
        const a = analysis.fields[f.key][l.key];
        const projected = E.projectedText(badge[f.key][l.key], a.groups);
        return `
          <tr>
            <th>${f.label}</th>
            <td class="lang-cell">${l.label}</td>
            <td class="source-cell">${fieldHTML(a, badge[f.key][l.key], false)}</td>
            <td class="projected-cell">${esc(projected)}${projected === badge[f.key][l.key] ? '<span class="hint">（无变化）</span>' : ''}</td>
          </tr>`;
      }).join('')).join('');
      return `
        <div class="batch-card ${selected ? 'selected' : ''} ${applied ? 'applied' : ''}">
          <div class="batch-card-head">
            <input type="checkbox" class="batch-check" data-badge="${badge.id}" ${selected ? 'checked' : ''}
              ${applied ? 'disabled' : ''} />
            <span>名牌 <b>${esc(badge.id)}</b></span>
            <span class="badge-id">冲突 ${counts.conflict} · 替换 ${counts.auto + counts.manual} · 例外 ${counts.protected}</span>
            <span class="spacer"></span>
            ${applied ? '<span class="applied-tag" style="background:var(--green-soft);color:var(--green);border-radius:999px;padding:2px 10px;font-size:11.5px;">已应用</span>' : ''}
          </div>
          <table class="batch-table"><tbody>${rows}</tbody></table>
        </div>`;
    }).join('');

    document.getElementById('badgeArea').innerHTML = `
      <div class="batch-toolbar">
        <label class="check-label" style="font-size:13px;color:var(--text-soft)">
          <input type="checkbox" id="projectedToggleBatch" ${s.showProjected ? 'checked' : ''} />
          显示应用后文本（与实际执行结果一致）
        </label>
        <button class="btn btn-primary" id="applySelectedBtn"
          ${s.selectedBadgeIds.length ? '' : 'disabled'}>
          应用所选 ${s.selectedBadgeIds.length} 张
        </button>
      </div>
      <div class="batch-badges ${s.showProjected ? 'show-projected' : ''}">${cards}</div>`;
  }

  /* ---------- 规则列表 ---------- */
  function renderRules() {
    const s = store.state;
    document.getElementById('ruleList').innerHTML = s.rules.map((r) => `
      <li class="rule-item ${r.enabled ? '' : 'off'}" data-rule="${r.id}">
        <div class="rule-main">
          <code>${esc(r.find)}</code>
          <span class="rule-arrow">→</span>
          <span class="rule-target"><code>${esc(r.replace)}</code></span>
          <span class="rule-actions">
            <button class="btn btn-sm" data-act="toggle">${r.enabled ? '停用' : '启用'}</button>
            <button class="btn btn-sm" data-act="edit">编辑</button>
            <button class="btn btn-sm btn-danger" data-act="delete">删除</button>
          </span>
        </div>
        <div class="rule-meta">
          <span class="tag">${r.field === D.FIELD_ANY ? '全部字段' : fieldLabel(r.field)}</span>
          <span class="tag">${langLabel(r.lang)}</span>
          <span class="tag">${r.wholeWord ? '完整词匹配' : '包含即匹配'}</span>
          <span class="tag">${r.id}</span>
        </div>
      </li>`).join('');
  }

  function ruleEditorHTML(r) {
    return `
      <div class="inline-edit" data-edit-rule="${r.id}">
        <input type="text" value="${esc(r.find)}" data-k="find" placeholder="查找" />
        <input type="text" value="${esc(r.replace)}" data-k="replace" placeholder="替换为" />
        <select data-k="field">
          ${D.FIELDS.map((f) => `<option value="${f.key}" ${r.field === f.key ? 'selected' : ''}>${f.label}</option>`).join('')}
          <option value="${D.FIELD_ANY}" ${r.field === D.FIELD_ANY ? 'selected' : ''}>全部字段</option>
        </select>
        <select data-k="lang">
          ${D.LANGS.map((l) => `<option value="${l.key}" ${r.lang === l.key ? 'selected' : ''}>${l.label}</option>`).join('')}
        </select>
        <label class="check-label" style="font-size:12px;color:var(--text-soft)">
          <input type="checkbox" data-k="wholeWord" ${r.wholeWord ? 'checked' : ''} />完整词
        </label>
        <button class="btn btn-sm btn-primary" data-act="save">保存</button>
        <button class="btn btn-sm" data-act="cancel">取消</button>
      </div>`;
  }

  /* ---------- 例外列表 ---------- */
  function renderProtected() {
    const s = store.state;
    document.getElementById('protectedList').innerHTML = s.protected.map((p) => `
      <li class="prot-item">
        <div class="rule-main">
          <code>${esc(p.text)}</code>
          <span class="rule-meta" style="margin:0">
            <span class="tag">${p.field === D.FIELD_ANY ? '全部字段' : fieldLabel(p.field)}</span>
            <span class="tag">${langLabel(p.lang)}</span>
            ${p.note ? `<span class="prot-note">${esc(p.note)}</span>` : ''}
          </span>
          <span class="rule-actions">
            <button class="btn btn-sm btn-danger" data-prot-del="${p.id}">移除</button>
          </span>
        </div>
      </li>`).join('');
  }

  /* ---------- 右栏替换清单 ---------- */
  function collectGroups(analysisAll) {
    const out = [];
    for (const b of analysisAll.badges) {
      for (const f of D.FIELDS) {
        for (const l of D.LANGS) {
          const a = b.fields[f.key][l.key];
          for (const g of a.groups) {
            out.push({ badgeId: b.badgeId, field: f.key, lang: l.key, group: g });
          }
        }
      }
    }
    const order = { conflict: 0, manual: 1, auto: 2, protected: 3 };
    out.sort((x, y) => order[x.group.status] - order[y.group.status]);
    return out;
  }

  function renderPreview(analysisAll) {
    const s = store.state;
    const all = collectGroups(analysisAll);
    const hint = document.getElementById('previewScopeHint');
    hint.textContent = `共 ${all.length} 处命中，覆盖 ${new Set(all.map((x) => x.badgeId)).size} 张名牌`;

    if (!all.length) {
      document.getElementById('previewArea').innerHTML =
        '<div class="preview-empty">当前规则没有任何命中。添加规则或调整「完整词 / 字段 / 语言」限定后，这里会实时列出实际替换范围。</div>';
      return;
    }

    const html = all.map(({ badgeId, field, lang, group }) => {
      const badge = s.badges.find((b) => b.id === badgeId);
      const source = badge[field][lang].slice(group.start, group.end);
      const options = group.candidates.map((c) => {
        const checked = group.resolution && group.resolution.type === 'rule'
          && group.resolution.candidate && group.resolution.candidate.ruleId === c.ruleId ? 'checked' : '';
        return `
          <label class="pg-option">
            <input type="radio" name="dec-${esc(group.key)}" data-key="${esc(group.key)}"
              data-type="rule" data-rule="${c.ruleId}" ${checked} />
            <span>执行 <b>${esc(c.replace)}</b>
              <span class="opt-rule-id">规则 ${c.ruleId}：${esc(c.find)} → ${esc(c.replace)}</span>
            </span>
          </label>`;
      }).join('');
      const keepChecked = group.resolution && group.resolution.type === 'keep' ? 'checked' : '';
      const keepOption = `
        <label class="pg-option opt-keep">
          <input type="radio" name="dec-${esc(group.key)}" data-key="${esc(group.key)}"
            data-type="keep" ${keepChecked} />
          <span>保留原样（不替换）</span>
        </label>`;
      const protectedNotice = group.protected.length
        ? `<div class="pg-protected-notice">🔒 命中例外：${group.protected.map((p) => esc(p.text) + (p.note ? '（' + esc(p.note) + '）' : '')).join('、')}，强制保留</div>`
        : '';
      return `
        <div class="preview-group gs-${group.status}">
          <div class="pg-head">
            <span>名牌 <b>${esc(badgeId)}</b> · ${fieldLabel(field)} · ${langLabel(lang)}</span>
            <span class="pg-status st-${group.status}">${STATUS_LABEL[group.status]}</span>
          </div>
          <div class="pg-source">命中片段：<span class="src-word">「${esc(source)}」</span></div>
          ${protectedNotice}
          <div class="pg-options">${options}${keepOption}</div>
        </div>`;
    }).join('');
    document.getElementById('previewArea').innerHTML = html;
  }

  /* ---------- 变更日志 ---------- */
  function renderChangelog() {
    const s = store.state;
    const entries = s.changeLog.slice().reverse();
    document.getElementById('changelogCount').textContent =
      String(s.changeLog.reduce((n, e) => n + e.changes.length, 0));
    const body = document.getElementById('changelogBody');
    if (!entries.length) {
      body.innerHTML = '<tr><td colspan="8" class="empty-log">还没有应用记录。在「整批对照」中勾选名牌并应用后，每条实际替换都会记录在此。</td></tr>';
      return;
    }
    body.innerHTML = entries.map((entry) => entry.changes.map((c) => `
      <tr>
        <td>${esc(entry.time.replace('T', ' ').slice(0, 19))}</td>
        <td>${esc(entry.badgeId)}</td>
        <td>${fieldLabel(c.field)}</td>
        <td>${langLabel(c.lang)}</td>
        <td class="wrap-cell old">${esc(c.source)}</td>
        <td class="wrap-cell new">${esc(c.target)}</td>
        <td>${esc(c.ruleId)}</td>
        <td>${c.status === 'manual' ? '手工决定' : (c.status === 'auto' ? '自动' : c.status)}</td>
      </tr>`).join('')).join('');
  }

  /* ---------- 总渲染 ---------- */
  function render() {
    const s = store.state;
    const analysisAll = E.analyzeAll(s);
    renderStats(analysisAll);
    document.getElementById('viewSingle').classList.toggle('active', s.view === 'single');
    document.getElementById('viewBatch').classList.toggle('active', s.view === 'batch');
    document.getElementById('badgesPanelTitle').textContent = s.view === 'single' ? '单张预览' : '整批对照';
    document.getElementById('projectedToggleWrap').hidden = s.view !== 'single';
    document.getElementById('projectedToggle').checked = s.showProjected;
    if (s.view === 'single') renderSingle(analysisAll);
    else renderBatch(analysisAll);
    renderRules();
    renderProtected();
    renderPreview(analysisAll);
    renderChangelog();
    const undoBtn = document.getElementById('undoBtn');
    undoBtn.disabled = !store.canUndo();
    undoBtn.textContent = store.canUndo() ? `↶ 撤销（${store.undoLabel()}）` : '↶ 撤销';
  }

  global.NameplateUI = {
    render,
    toast,
    esc,
    fieldLabel,
    langLabel,
    fieldOptions,
    langOptions,
    ruleEditorHTML,
    editMode: false
  };
})(typeof window !== 'undefined' ? window : globalThis);
