/*
 * 配置器界面: 范围 Tab、绑定录入(捕获按键)、冲突面板、
 * 改动预演 + 确认、导入预览、帮助、撤销/重做、导出、localStorage 持久化。
 */
(function (root) {
  'use strict';

  const { SCOPES, SCOPE_MAP, COMMANDS, COMMAND_MAP } = root.DEFAULTS;
  const KB = root.KB;
  const mac = KB.isMac();
  const STORE_KEY = 'rehearsal-kb-config-v2';
  const SEQUENCE_GAP = 1200; // 录入序列时两步之间的最大间隔

  const els = {};
  let config = loadConfig();
  const history = new root.History.History(config);
  let activeScope = 'global';
  let toastTimer = null;

  /* ---------------- 持久化 ---------------- */
  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return root.defaultConfig();
      const parsed = JSON.parse(raw);
      if (!parsed.scopes) return root.defaultConfig();
      // 补齐缺失范围
      const fresh = root.defaultConfig();
      for (const s of SCOPES) {
        if (parsed.scopes[s.id] && parsed.scopes[s.id].bindings) {
          fresh.scopes[s.id].bindings = parsed.scopes[s.id].bindings;
        }
      }
      return fresh;
    } catch (_) {
      return root.defaultConfig();
    }
  }
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch (_) {}
  }

  /* ---------------- 通用工具 ---------------- */
  function kbdHtml(binding) {
    if (!binding) return '<span class="binding-empty">未分配</span>';
    return KB.splitBinding(binding).map(c =>
      '<span class="kbd">' + KB.displayChord(c, mac).replace(/</g, '&lt;') + '</span>'
    ).join('<span class="kbd seq-sep">→</span>');
  }

  const SOURCE_LABEL = {
    default: '默认', custom: '自定义', moved: '位移而来', unknown: '未知命令',
  };

  function showToast(msg, ms) {
    clearTimeout(toastTimer);
    els.toast.textContent = msg;
    els.toast.hidden = false;
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms || 2600);
  }
  function showSeqHint(msg) {
    els.seqHint.textContent = msg;
    els.seqHint.hidden = false;
  }
  function clearSeqHint() { els.seqHint.hidden = true; }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, ch =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  /* ---------------- 渲染 ---------------- */
  function renderTabs() {
    els.scopeTabs.innerHTML = SCOPES.map(s =>
      '<button type="button" class="kb-tab' + (s.id === activeScope ? ' active' : '') +
      '" data-scope="' + s.id + '">' + s.name + '</button>').join('');
    els.scopeTabs.querySelectorAll('.kb-tab').forEach(t =>
      t.addEventListener('click', () => { activeScope = t.dataset.scope; renderAll(); }));
  }

  function renderSummary(analysis) {
    const scope = SCOPE_MAP[activeScope];
    const bound = analysis.scopeViews.find(v => v.scope === activeScope).rows.filter(r => r.binding).length;
    els.scopeSummary.innerHTML =
      scope.desc + ' · 已绑定 <b>' + bound + '</b> 条 · ' +
      '冲突 <b class="err">' + analysis.errorCount + '</b> · 警告 <b class="warn">' +
      analysis.warningCount + '</b> · 未分配命令 ' + analysis.missing.length + ' 个';
  }

  function renderConflicts(analysis) {
    if (!analysis.conflicts.length) {
      els.conflictBox.innerHTML =
        '<div class="kb-conflict" style="border-left-color:var(--ok);background:var(--ok-soft)">' +
        '<div><div class="c-title">✓ 当前配置没有冲突</div>' +
        '<div class="c-detail">重叠范围之间的遮蔽与输入拦截仍会以警告形式列出</div></div></div>';
      return;
    }
    els.conflictBox.innerHTML = analysis.conflicts.map((c, i) => {
      const levelLabel = c.level === 'error' ? '冲突' : '警告';
      const scopeLabel = c.scope ? SCOPE_MAP[c.scope].name : '跨范围';
      const actions = conflictActions(c);
      return '<div class="kb-conflict ' + c.level + '">' +
        '<div><div class="c-title"><span class="tag ' + c.level + '">' + levelLabel +
        '</span><span class="tag">' + scopeLabel + '</span>' + esc(c.title) + '</div>' +
        '<div class="c-detail">' + esc(c.detail) + '</div></div>' +
        '<div class="c-actions">' + actions +
        '<button type="button" class="tiny" data-cfix="help-' + i + '">查看按键</button></div></div>';
    }).join('');

    els.conflictBox.querySelectorAll('[data-cfix]').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.cfix;
        if (key.startsWith('help-')) {
          openHelpFor(analysis.conflicts[Number(key.slice(5))]);
        } else {
          const [type, idx] = key.split('-');
          handleConflictFix(type, Number(idx), analysis, btn.dataset.entry);
        }
      });
    });
  }

  function conflictActions(c) {
    const html = [];
    const e = c.entries && c.entries[0];
    if (!e) return '';
    if (c.type === 'duplicate') {
      c.entries.forEach(en => {
        html.push('<button type="button" class="tiny" data-cfix="duplicate-' + conflictIndex(c) +
          '" data-entry="' + c.entries.indexOf(en) + '">保留「' + esc(en.commandName) + '」</button>');
      });
    } else if (c.type === 'prefix') {
      html.push('<button type="button" class="tiny" data-cfix="prefix-' + conflictIndex(c) +
        '">改绑单键命令</button>');
    } else if (c.type === 'shadow' || c.type === 'typing') {
      const target = c.entries.find(en => en.scope !== 'global') || e;
      if (target) {
        html.push('<button type="button" class="tiny" data-cfix="shadow-' + conflictIndex(c) +
          '">位移「' + esc(target.commandName) + '」</button>');
      }
    } else if (c.type === 'unknown' || c.type === 'invalid') {
      html.push('<button type="button" class="tiny danger" data-cfix="drop-' + conflictIndex(c) +
        '">移除该条</button>');
    }
    if (e.known && COMMAND_MAP[e.commandId]) {
      html.push('<button type="button" class="tiny" data-cfix="reset-' + conflictIndex(c) +
        '">恢复默认</button>');
    }
    return html.join('');
  }

  function conflictIndex(c) {
    return root.__lastAnalysis.conflicts.indexOf(c);
  }

  function handleConflictFix(type, idx, analysisArg, btnEntryIndex) {
    const analysis = analysisArg || root.__lastAnalysis;
    const c = analysis.conflicts[idx];
    if (!c) return;
    if (type === 'duplicate') {
      // 保留用户选中的条目, 清除同组其他条目
      const keep = c.entries[Number(btnEntryIndex)];
      c.entries.filter(en => en !== keep).forEach(en =>
        confirmChange({ type: 'set', scope: en.scope, commandId: en.commandId, binding: null },
          '清除「' + en.commandName + '」的重复绑定'));
    } else if (type === 'prefix') {
      const single = c.entries.find(en => en.chords.length === 1);
      openCapture(single.scope, single.commandId, single.binding);
    } else if (type === 'shadow') {
      const target = c.entries.find(en => en.scope !== 'global') || c.entries[0];
      openMove(target.commandId, target.scope);
    } else if (type === 'drop') {
      const en = c.entries[0];
      confirmChange({ type: 'set', scope: en.scope, commandId: en.commandId, binding: null },
        '移除无效条目「' + en.commandId + '」');
    } else if (type === 'reset') {
      const en = c.entries[0];
      confirmChange({ type: 'reset', scope: en.scope, commandId: en.commandId },
        '恢复「' + en.commandName + '」默认值');
    }
  }

  function renderRows(analysis) {
    const view = analysis.scopeViews.find(v => v.scope === activeScope);
    els.bindingRows.innerHTML = view.rows.map(r => {
      const foreign = r.source === 'moved' || (r.binding && !r.inScope && r.source !== 'moved');
      const src = r.source
        ? '<span class="src ' + r.source + '">' + (SOURCE_LABEL[r.source] || r.source) + '</span>'
        : '<span class="note">—</span>';
      return '<tr class="' + (foreign ? 'row-foreign' : '') + (!r.binding ? ' row-unbound' : '') + '">' +
        '<td class="cmd-name">' + esc(r.commandName) + '</td>' +
        '<td class="cmd-desc">' + esc(r.desc) + '</td>' +
        '<td>' + SCOPE_MAP[r.home].name + (r.inScope ? '' : ' <span class="tag">外来</span>') + '</td>' +
        '<td>' + kbdHtml(r.binding) + '</td>' +
        '<td>' + src + '</td>' +
        '<td><div class="row-actions">' +
        '<button type="button" class="tiny" data-act="capture" data-cmd="' + r.commandId + '">' +
        (r.binding ? '改键' : '录入') + '</button>' +
        (r.binding ? '<button type="button" class="tiny" data-act="clear" data-cmd="' +
          r.commandId + '">清除</button>' : '') +
        '<button type="button" class="tiny" data-act="move" data-cmd="' + r.commandId +
        '" ' + (r.binding ? '' : 'disabled') + '>位移…</button>' +
        '<button type="button" class="tiny" data-act="reset" data-cmd="' + r.commandId +
        '">默认</button>' +
        '</div></td></tr>';
    }).join('');

    els.bindingRows.querySelectorAll('button[data-act]').forEach(btn => {
      btn.addEventListener('click', () => {
        const commandId = btn.dataset.cmd;
        const located = root.locate(config, commandId);
        const here = located.find(l => l.scope === activeScope);
        const current = here ? here.binding : (located[0] && located[0].binding);
        const currentScope = here ? activeScope : (located[0] && located[0].scope);
        if (btn.dataset.act === 'capture') {
          openCapture(activeScope, commandId, current);
        } else if (btn.dataset.act === 'clear') {
          confirmChange({ type: 'set', scope: currentScope || activeScope, commandId, binding: null },
            '清除「' + COMMAND_MAP[commandId].name + '」的绑定');
        } else if (btn.dataset.act === 'move') {
          openMove(commandId, currentScope || activeScope);
        } else if (btn.dataset.act === 'reset') {
          confirmChange({ type: 'reset', scope: currentScope || activeScope, commandId },
            '恢复「' + COMMAND_MAP[commandId].name + '」默认值');
        }
      });
    });
  }

  function renderAll() {
    const analysis = root.analyze(config);
    root.__lastAnalysis = analysis;
    renderTabs();
    renderSummary(analysis);
    renderConflicts(analysis);
    renderRows(analysis);
    els.btnUndo.disabled = !history.canUndo();
    els.btnRedo.disabled = !history.canRedo();
    persist();
  }

  /* ---------------- 改动提交(预演 + 确认) ---------------- */
  function confirmChange(action, title) {
    const result = root.previewChange(config, action);
    if (result.error) { showToast(result.error); return; }
    openModal(buildConfirmModal(title, action, result));
  }

  function buildImpactRows(result) {
    const rows = [];
    for (const r of result.replaced) {
      const cmd = COMMAND_MAP[r.commandId];
      rows.push('<div class="impact-row replace"><span>⚠ 替代命令: <b>' +
        esc(cmd ? cmd.name : r.commandId) + '</b> <span class="impact-why">[' +
        SCOPE_MAP[r.scope].name + '] 原占用 ' + KB.displayBinding(r.binding, mac) +
        '，将被清除</span></span></div>');
    }
    if (!result.replaced.length) {
      rows.push('<div class="impact-row"><span>✓ 没有命令被替代</span></div>');
    }
    const newConflicts = result.after.conflicts;
    if (newConflicts.length) {
      const errs = newConflicts.filter(c => c.level === 'error').length;
      const warns = newConflicts.filter(c => c.level === 'warning').length;
      rows.push('<div class="impact-row ' + (errs ? 'replace' : '') + '"><span>应用后: ' +
        (errs ? '冲突 ' + errs + ' 项、' : '') + '警告 ' + warns + ' 项（见配置区冲突面板）</span></div>');
    } else {
      rows.push('<div class="impact-row"><span>✓ 应用后无冲突无警告</span></div>');
    }
    return rows.join('');
  }

  function buildConfirmModal(title, action, result) {
    return {
      title: '确认改动 · ' + title,
      body:
        (result.notes.length ? '<div class="note">' + result.notes.map(esc).join('<br>') + '</div>' : '') +
        '<div class="impact-list">' + buildImpactRows(result) + '</div>',
      footer: [
        { text: '取消', kind: 'ghost' },
        { text: '确认应用', kind: 'primary', onClick: () => { config = history.push(result.next); renderAll(); } },
      ],
    };
  }

  /* ---------------- 按键捕获录入 ---------------- */
  function openCapture(scope, commandId, currentBinding) {
    let step = [];
    let stepTimer = null;
    let recording = true;

    const modal = openModal({
      title: '录入按键 · ' + COMMAND_MAP[commandId].name + '（' + SCOPE_MAP[scope].name + '）',
      body:
        '<div class="capture recording" id="capturePad">' +
        '<div class="cap-main" id="capMain">请按键…</div>' +
        '<div class="cap-hint">支持单键、组合键(Ctrl/Alt/Shift/Meta+主键)与两步序列(依次按两个和弦)。Esc 取消录入。</div>' +
        '</div>' +
        (currentBinding ? '<div class="note">当前绑定: ' + kbdHtml(currentBinding) + '</div>' : '') +
        '<div class="note" id="capWarn"></div>',
      footer: [
        { text: '清除绑定', kind: 'danger', keepOpen: true, onClick: () => {
            closeModal();
            confirmChange({ type: 'set', scope, commandId, binding: null },
              '清除「' + COMMAND_MAP[commandId].name + '」');
          } },
        { text: '取消', kind: 'ghost' },
      ],
      onKeyDown: handleKey,
      onClose: () => { recording = false; clearTimeout(stepTimer); },
    });

    function refresh() {
      const main = modal.el.querySelector('#capMain');
      const warn = modal.el.querySelector('#capWarn');
      if (!step.length) {
        main.textContent = '请按键…';
      } else {
        main.innerHTML = step.map(c =>
          '<span class="kbd">' + esc(KB.displayChord(c, mac)) + '</span>').join(' 然后 ');
      }
      const candidate = step.join(' ');
      if (step.length) {
        const pre = root.previewChange(config, { type: 'set', scope, commandId, binding: candidate });
        warn.innerHTML = pre.error ? '⚠ ' + esc(pre.error)
          : (pre.replaced.length ? '⚠ 将替代 ' + pre.replaced.map(r =>
              esc(COMMAND_MAP[r.commandId] ? COMMAND_MAP[r.commandId].name : r.commandId)).join('、')
            : '✓ 该按键当前空闲');
      } else {
        warn.textContent = '';
      }
    }

    function handleKey(e) {
      if (!recording) return;
      e.preventDefault();
      e.stopPropagation();
      // Esc 一律取消录入(需要绑定 Esc 请直接在导入/导出文件中书写)
      if (e.key === 'Escape') { closeModal(); return; }

      const norm = KB.normalizeEvent(e);
      if (norm.modOnly) return;
      if (norm.unsupported) { showToast('不支持的按键: ' + (norm.raw || '')); return; }

      step.push(norm.chordId);
      clearTimeout(stepTimer);
      if (step.length === 1) {
        refresh();
        stepTimer = setTimeout(finish, SEQUENCE_GAP);
      } else {
        finish();
      }
    }

    function finish() {
      clearTimeout(stepTimer);
      if (!step.length) return;
      const candidate = step.join(' ');
      const parsed = KB.parseBinding(candidate, mac);
      if (parsed.error) { showToast(parsed.error); step = []; refresh(); return; }
      recording = false;
      closeModal();
      confirmChange({ type: 'set', scope, commandId, binding: parsed.binding },
        '改绑「' + COMMAND_MAP[commandId].name + '」');
    }
  }

  /* ---------------- 位移 ---------------- */
  function openMove(commandId, fromScope) {
    const located = root.locate(config, commandId);
    if (!located.length) { showToast('该命令当前没有绑定, 请先录入'); return; }
    const current = located[0];
    const from = fromScope || current.scope;
    const binding = current.binding;

    openModal({
      title: '位移命令 · ' + COMMAND_MAP[commandId].name,
      body:
        '<label class="field">目标范围' +
        '<select id="moveScope">' + SCOPES.filter(s => s.id !== from).map(s =>
          '<option value="' + s.id + '">' + s.name + ' — ' + esc(s.desc) + '</option>').join('') +
        '</select></label>' +
        '<label class="field">绑定按键（可同时改键, 留空沿用当前）' +
        '<input class="import-textarea" style="min-height:0" id="moveBinding" ' +
        'placeholder="' + esc(KB.displayBinding(binding, mac)) + '" value=""></label>' +
        '<div class="note" id="movePreview"></div>',
      footer: [
        { text: '取消', kind: 'ghost' },
        { text: '预览影响…', kind: 'primary', keepOpen: true, onClick: () => doMove(false) },
        { text: '预览并恢复默认', kind: 'ghost', keepOpen: true, onClick: () => doMove(true) },
      ],
      onOpen(modalEl) {
        const sel = modalEl.querySelector('#moveScope');
        const input = modalEl.querySelector('#moveBinding');
        const update = () => {
          const action = buildAction(sel.value, input.value.trim(), false);
          if (action.error) { modalEl.querySelector('#movePreview').textContent = '⚠ ' + action.error; return; }
          const pre = root.previewChange(config, action);
          modalEl.querySelector('#movePreview').innerHTML = pre.error ? '⚠ ' + esc(pre.error)
            : '将绑定为 <b class="mono">' + esc(KB.displayBinding(
                (pre.next.scopes[sel.value].bindings[commandId]), mac)) + '</b>' +
              (pre.replaced.length ? '；替代 ' + pre.replaced.map(r =>
                esc(COMMAND_MAP[r.commandId] ? COMMAND_MAP[r.commandId].name : r.commandId)).join('、') : '');
        };
        sel.addEventListener('change', update);
        input.addEventListener('input', update);
        update();
      },
    });

    function buildAction(toScope, text, useReset) {
      if (useReset) {
        return { type: 'reset', scope: from, commandId };
      }
      let newBinding = binding;
      if (text) {
        const parsed = KB.parseBinding(text, mac);
        if (parsed.error) return { error: parsed.error };
        newBinding = parsed.binding;
      }
      return { type: 'move', commandId, fromScope: from, toScope, binding: newBinding };
    }

    function doMove(useReset) {
      const modalEl = document.querySelector('.modal-mask .modal');
      const toScope = modalEl.querySelector('#moveScope').value;
      const text = modalEl.querySelector('#moveBinding').value.trim();
      const action = buildAction(toScope, text, useReset);
      if (action.error) { showToast(action.error); return; }
      closeModal();
      confirmChange(action, useReset
        ? '恢复「' + COMMAND_MAP[commandId].name + '」默认值'
        : '位移「' + COMMAND_MAP[commandId].name + '」到' + SCOPE_MAP[action.toScope || action.scope].name);
    }
  }

  /* ---------------- 导入 ---------------- */
  function openImport() {
    const modal = openModal({
      wide: true,
      title: '导入配置（支持 v2 导出格式与 v1 老写法）',
      body:
        '<div class="note">可粘贴 JSON, 或点「载入内置遗留样例」。导入只做解析与预览, 不影响当前配置, 确认后才整体替换。</div>' +
        '<textarea class="import-textarea" id="importText" spellcheck="false"></textarea>' +
        '<div id="importResult"></div>',
      footer: [
        { text: '载入内置遗留样例', kind: 'ghost', keepOpen: true, onClick: () => {
            modal.el.querySelector('#importText').value = root.LEGACY_SAMPLE;
            runParse();
          } },
        { text: '解析预览', kind: 'primary', keepOpen: true, onClick: runParse },
        { text: '关闭', kind: 'ghost' },
      ],
    });

    function runParse() {
      const text = modal.el.querySelector('#importText').value;
      const result = root.Import.importConfig(text);
      const box = modal.el.querySelector('#importResult');
      if (result.fatal) {
        box.innerHTML = '<div class="kb-conflict error"><div><div class="c-title">文件级错误</div>' +
          '<div class="c-detail">' + esc(result.fatal) + '</div></div></div>' +
          '<div class="note">当前配置保持不变, 可修改后重新解析。</div>';
        return;
      }
      const statusName = { ok: '合法', info: '可用·提示', warning: '可用·警告', error: '异常' };
      box.innerHTML =
        '<div class="note">共 ' + result.summary.total + ' 条: 合法 ' + result.summary.ok +
        '、提示 ' + result.summary.info + '、警告 ' + result.summary.warning +
        '、异常 <b style="color:var(--error)">' + result.summary.error + '</b>。异常项不会进入暂存配置。</div>' +
        '<div class="import-items">' + result.items.map(it =>
          '<div class="import-item ' + it.status + '"><div class="ii-status">' + statusName[it.status] + '</div>' +
          '<div><b>' + esc(it.commandId) + '</b> <span class="mono">' +
          esc(it.rawScope || '?') + ' ← ' + esc(it.rawBinding || '(空)') + '</span>' +
          (it.normalized ? ' → <b class="mono">' + esc(KB.displayBinding(it.normalized, mac)) +
            (it.scope ? '（' + SCOPE_MAP[it.scope].name + '）' : '') + '</b>' : '') +
          (it.reasons.length ? '<div class="ii-reasons">' + it.reasons.map(r => '· ' + esc(r)).join('<br>') + '</div>' : '') +
          '</div></div>').join('') + '</div>' +
        (result.staged ? '<div class="note">✓ 暂存配置已生成, 可确认应用; 当前配置在你确认前不会变化。</div>'
          : '<div class="note">没有任何合法条目, 无法应用。</div>');

      if (result.staged) {
        const foot = modal.el.querySelector('.modal-foot');
        if (!foot.querySelector('[data-import-apply]')) {
          const btn = document.createElement('button');
          btn.className = 'primary';
          btn.dataset.importApply = '1';
          btn.textContent = '确认应用暂存配置';
          btn.addEventListener('click', () => {
            closeModal();
            const pre = root.previewChange(config, { type: 'resetAll' });
            const stagedAnalysis = root.analyze(result.staged);
            openModal({
              title: '确认应用导入的配置',
              body: '<div class="note">当前全部绑定将被暂存配置整体替换。应用后: 冲突 ' +
                stagedAnalysis.errorCount + ' 项、警告 ' + stagedAnalysis.warningCount +
                ' 项、未分配命令 ' + stagedAnalysis.missing.length + ' 个。</div>' +
                '<div class="impact-list">' + buildImportImpact(result) + '</div>',
              footer: [
                { text: '取消（保留当前配置）', kind: 'ghost' },
                { text: '确认替换', kind: 'primary', onClick: () => {
                    config = history.push(result.staged);
                    renderAll();
                    showToast('导入配置已应用');
                  } },
              ],
            });
          });
          foot.prepend(btn);
        }
      }
    }
  }

  function buildImportImpact(result) {
    const errors = result.items.filter(i => i.status === 'error');
    const warns = result.items.filter(i => i.status === 'warning' || i.status === 'info');
    return (errors.length ? '<div class="impact-row replace"><span>被排除的异常项: ' +
      errors.map(i => esc(i.commandId)).join('、') + '</span></div>'
      : '<div class="impact-row"><span>✓ 无异常项</span></div>') +
      (warns.length ? '<div class="impact-row"><span>带提示应用: ' +
        warns.map(i => esc(i.commandId)).join('、') + '</span></div>' : '');
  }

  /* ---------------- 帮助 ---------------- */
  function openHelpFor(conflict) {
    openHelp(conflict ? new Set(conflict.entries.map(e => e.commandId)) : null);
  }
  function openHelp(highlight) {
    const analysis = root.analyze(config);
    const cards = analysis.entries.filter(e => e.known).map(e => {
      const cmd = COMMAND_MAP[e.commandId];
      return '<div class="help-card" ' + (highlight && highlight.has(e.commandId) ?
        'style="border-color:var(--accent)"' : '') + '>' +
        '<div><span class="hc-cmd">' + esc(cmd.name) + '</span>' +
        '<span class="hc-scope">[' + SCOPE_MAP[e.scope].name + '] · ' + esc(cmd.desc) + '</span></div>' +
        '<div class="hc-binding">' + kbdHtml(e.binding) + '</div></div>';
    }).join('');
    openModal({
      wide: true,
      title: '当前生效的快捷键清单（F1）',
      body: '<div class="help-grid">' + cards + '</div>' +
        '<div class="note">提示: 编辑区/列表聚焦时局部范围优先于全局; 文本组字期间所有命令暂停。</div>',
      footer: [{ text: '关闭', kind: 'primary' }],
    });
  }

  /* ---------------- 导出 ---------------- */
  function exportConfig() {
    const payload = JSON.stringify({
      version: 2,
      app: 'rehearsal-keyboard-configurator',
      exportedAt: new Date().toISOString(),
      scopes: config.scopes,
    }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'keyboard-config-v2.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast('已导出 keyboard-config-v2.json');
  }

  /* ---------------- 模态框 ---------------- */
  let activeModal = null;

  function openModal(spec) {
    closeModal();
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    const modal = document.createElement('div');
    modal.className = 'modal' + (spec.wide ? ' wide' : '');
    modal.innerHTML =
      '<div class="modal-head"><h3>' + esc(spec.title) + '</h3>' +
      '<button type="button" class="tiny" data-modal="close">✕</button></div>' +
      '<div class="modal-body">' + spec.body + '</div>' +
      (spec.footer && spec.footer.length ?
        '<div class="modal-foot">' + spec.footer.map((f, i) =>
          '<button type="button" class="' + (f.kind || '') + '" data-fi="' + i + '">' +
          esc(f.text) + '</button>').join('') + '</div>' : '');
    mask.appendChild(modal);
    els.modalRoot.appendChild(mask);

    const handle = { el: modal, mask };
    let keyHandler = null;
    if (spec.onKeyDown) {
      // document 捕获阶段拦截, 保证演示区分发器收不到弹窗内按键
      keyHandler = ev => spec.onKeyDown(ev, handle);
      document.addEventListener('keydown', keyHandler, true);
    }
    activeModal = { mask, onClose: spec.onClose || null, keyHandler };

    modal.querySelector('[data-modal="close"]').addEventListener('click', closeModal);
    mask.addEventListener('mousedown', ev => { if (ev.target === mask) closeModal(); });
    if (spec.footer) {
      modal.querySelectorAll('[data-fi]').forEach(b => {
        b.addEventListener('click', () => {
          const f = spec.footer[Number(b.dataset.fi)];
          if (f.onClick) f.onClick(handle);
          if (!f.keepOpen) closeModal();
        });
      });
    }
    if (spec.onOpen) spec.onOpen(modal);
    return handle;
  }

  function closeModal() {
    if (!activeModal) return;
    const { mask, onClose, keyHandler } = activeModal;
    activeModal = null;
    if (keyHandler) document.removeEventListener('keydown', keyHandler, true);
    if (onClose) onClose();
    mask.remove();
  }

  /* ---------------- 撤销/重做 ---------------- */
  function undo() {
    const prev = history.undo();
    if (!prev) { showToast('没有可撤销的改动'); return; }
    config = prev;
    renderAll();
    showToast('已撤销');
  }
  function redo() {
    const next = history.redo();
    if (!next) { showToast('没有可重做的改动'); return; }
    config = next;
    renderAll();
    showToast('已重做');
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    Object.assign(els, {
      btnUndo: document.getElementById('btnUndo'),
      btnRedo: document.getElementById('btnRedo'),
      btnImport: document.getElementById('btnImport'),
      btnExport: document.getElementById('btnExport'),
      btnResetAll: document.getElementById('btnResetAll'),
      scopeTabs: document.getElementById('scopeTabs'),
      scopeSummary: document.getElementById('scopeSummary'),
      conflictBox: document.getElementById('conflictBox'),
      bindingRows: document.getElementById('bindingRows'),
      modalRoot: document.getElementById('modalRoot'),
      toast: document.getElementById('toast'),
      seqHint: document.getElementById('seqHint'),
      cueList: document.getElementById('cueList'),
      editor: document.getElementById('editor'),
      playState: document.getElementById('playState'),
      stageLines: document.getElementById('stageLines'),
      stageControls: document.querySelector('.kb-stage-controls'),
    });

    els.btnUndo.addEventListener('click', undo);
    els.btnRedo.addEventListener('click', redo);
    els.btnImport.addEventListener('click', openImport);
    els.btnExport.addEventListener('click', exportConfig);
    els.btnResetAll.addEventListener('click', () =>
      confirmChange({ type: 'resetAll' }, '恢复全部默认值'));

    // 演示区三个 Tab
    const demoScopes = [
      { id: 'editor', name: '编辑区' }, { id: 'list', name: '列表' }, { id: 'global', name: '全局总控' },
    ];
    document.getElementById('demoTabs').innerHTML = demoScopes.map(s =>
      '<button type="button" class="kb-tab' + (s.id === 'editor' ? ' active' : '') +
      '" data-scope="' + s.id + '">' + s.name + '</button>').join('');

    root.Demo.init({
      cueList: els.cueList, editor: els.editor, playState: els.playState,
      stageLines: els.stageLines, stageControls: els.stageControls,
    }, msg => showToast(msg));
    // 序列等待类提示走独立提示条, 其余走普通 toast
    const dispatcher = root.Demo.dispatcher;
    dispatcher.onToast = msg => {
      if (msg.startsWith('已按')) {
        showSeqHint(msg);
      } else if (msg.startsWith('序列')) {
        showSeqHint(msg);
        setTimeout(clearSeqHint, 1600);
      } else {
        clearSeqHint();
        showToast(msg);
      }
    };

    // 全局撤销/重做(避免在编辑区内劫持浏览器原生撤销)。
    // F1 帮助由演示分发器的 help 命令触发, 这里不再重复监听。
    // undo/redo 同时也是全局命令, 用 handledByDispatcher 标记避免双重撤销。
    document.addEventListener('keydown', ev => {
      if (document.querySelector('.modal-mask')) return;
      if (ev.__kbHandled) return;
      const editable = root.Demo.isEditableTarget(ev.target);
      if (editable) return;
      const mod = (ev.ctrlKey || ev.metaKey);
      if (mod && !ev.altKey && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) redo(); else undo();
      }
    });

    renderAll();
  }

  root.AppUI = {
    init, undo, redo, openHelp,
    getConfig: () => config,
  };

  document.addEventListener('DOMContentLoaded', init);
})(typeof self !== 'undefined' ? self : this);
