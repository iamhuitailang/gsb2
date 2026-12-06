/* LabSheet UI 层:依赖 core.js 的 window.LabCore */
(function () {
  'use strict';
  const C = window.LabCore;
  const STORAGE_KEY = 'lab-sheet-autosave-v1';
  const GROUPS = ['A', 'B'];

  /* ---------------- 状态 ---------------- */
  let model = loadInitial();
  let history = new C.History();
  let computed = C.computeAll(model);
  let selectedId = model.rows[0] ? model.rows[0].id : null;
  let impactedIds = new Set();        // 最近一次修改影响的行(高亮)
  let flashIds = new Set();
  let pendingCompare = null;          // {before, after, label} 用于受影响明细
  let verifyData = null;              // 重开核对数据
  let renderQueued = false;

  function loadInitial() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const v = C.validateModel(parsed.model);
        if (v.ok) return C.repairModel(parsed.model);
      }
    } catch (e) { /* 忽略损坏的本地缓存 */ }
    return C.sampleModel();
  }

  /* ---------------- DOM 快捷方式 ---------------- */
  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  /* ---------------- 渲染调度 ---------------- */
  // 用宏任务合并同一轮事件循环内的多次渲染请求;setTimeout 在无头/虚拟时间下也稳定触发
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(() => {
      renderQueued = false;
      render();
    }, 0);
  }

  function render() {
    computed = C.computeAll(model);
    renderGroupHeader();
    renderBody();
    renderImpact();
    renderRefs();
    renderVerify();
    renderUndoButtons();
    autosave();
  }

  function renderGroupHeader() {
    $('#th-A').textContent = model.groupNames.A || '样品组 A';
    $('#th-B').textContent = model.groupNames.B || '样品组 B';
    const gh = $('#group-header');
    gh.innerHTML = '';
    const widths = ['', '', '', '', '', '', 'gh', 'gh', ''];
    widths.forEach((w) => gh.appendChild(el('div', w)));
    gh.children[6].textContent = model.groupNames.A || '样品组 A';
    gh.children[7].textContent = model.groupNames.B || '样品组 B';
  }

  /* ---------------- 公式分段渲染(错误高亮) ---------------- */
  function formulaHTML(row) {
    const formula = row.formula;
    if (!formula.trim()) {
      return '<span class="tok-op">点击输入公式,如 C1/C2</span>';
    }
    const t = C.tokenize(formula);
    if (t.error) {
      const { start, end } = t.error;
      return esc(formula.slice(0, start)) +
        '<span class="tok-bad">' + esc(formula.slice(start, end)) + '</span>' +
        esc(formula.slice(end));
    }
    // 解析错误:高亮解析报错区间;引用缺失/求值错误:高亮对应引用 token
    const p = C.parseFormula(formula);
    const badRanges = [];
    if (p.error) badRanges.push([p.error.start, p.error.end]);
    const resA = computed.results[row.id] && computed.results[row.id].A;
    if (!p.error && resA && !resA.ok && resA.error.span) {
      badRanges.push(resA.error.span);
    }
    const knownCodes = new Set(model.rows.map((r) => r.code));
    let html = '';
    let cursor = 0;
    for (const tok of t.tokens) {
      html += esc(formula.slice(cursor, tok.start));
      const inBad = badRanges.some(([s, e]) => tok.start >= s && tok.end <= e);
      const missingRef = tok.type === 'ref' && !knownCodes.has(tok.text);
      const cls = inBad || missingRef ? 'tok-bad' :
        tok.type === 'ref' ? 'tok-ref' :
        tok.type === 'num' ? 'tok-num' :
        tok.type === 'func' ? 'tok-fn' : 'tok-op';
      html += '<span class="' + cls + '">' + esc(tok.text) + '</span>';
      cursor = tok.end;
    }
    html += esc(formula.slice(cursor));
    return html;
  }

  /* ---------------- 表格主体 ---------------- */
  function renderBody() {
    const body = $('#sheet-body');
    body.innerHTML = '';
    model.rows.forEach((row, idx) => {
      const tr = el('tr');
      tr.dataset.id = row.id;
      if (row.id === selectedId) tr.classList.add('selected');
      if (impactedIds.has(row.id)) tr.classList.add('impacted');
      if (flashIds.has(row.id)) tr.classList.add('flash');

      // 排序
      const order = el('td', 'col-order');
      order.appendChild(moveBtn('▲', idx, -1, idx === 0));
      order.appendChild(moveBtn('▼', idx, 1, idx === model.rows.length - 1));

      const codeTd = el('td', 'col-code', '<span class="code-badge">' + esc(row.code) + '</span>');

      const nameTd = el('td', 'cell-name');
      nameTd.appendChild(textInput(row.id, 'name', row.name, '名称'));

      const typeTd = el('td', 'col-type');
      typeTd.appendChild(el('span', 'type-tag ' + (row.type === 'base' ? 'type-base' : 'type-computed'),
        row.type === 'base' ? '基础量' : '计算'));

      const formulaTd = el('td', 'cell-formula');
      const wrap = el('div', 'formula-edit-wrap');
      if (row.type === 'base') {
        const note = el('div', 'formula-render muted', '基础量:在右侧两组分别录入数值与单位');
        wrap.appendChild(note);
      } else {
        const view = el('div', 'formula-render');
        view.innerHTML = formulaHTML(row);
        view.dataset.action = 'edit-formula';
        view.dataset.id = row.id;
        wrap.appendChild(view);
      }
      formulaTd.appendChild(wrap);

      // 量纲列(取 A 组结果;两组量纲一致时只显示一个)
      const dimTd = el('td', 'col-dim');
      dimTd.appendChild(dimPill(row));

      tr.appendChild(order);
      tr.appendChild(codeTd);
      tr.appendChild(nameTd);
      tr.appendChild(typeTd);
      tr.appendChild(formulaTd);
      tr.appendChild(dimTd);

      GROUPS.forEach((g) => tr.appendChild(resultCell(row, g)));

      const actTd = el('td', 'col-actions');
      const ra = el('div', 'row-actions');
      const del = el('button', 'icon-btn del', '✕');
      del.title = '删除该行(引用它的公式会报“找不到”,可撤销恢复)';
      del.dataset.action = 'delete';
      del.dataset.id = row.id;
      ra.appendChild(del);
      actTd.appendChild(ra);
      tr.appendChild(actTd);

      body.appendChild(tr);
    });
  }

  function moveBtn(symbol, idx, delta, disabled) {
    const b = el('button', 'icon-btn', symbol);
    b.disabled = disabled;
    b.dataset.action = 'move';
    b.dataset.idx = idx;
    b.dataset.delta = delta;
    b.title = delta < 0 ? '上移(引用不受影响)' : '下移(引用不受影响)';
    return b;
  }

  function textInput(rowId, field, value, placeholder) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value == null ? '' : value;
    input.placeholder = placeholder || '';
    input.dataset.action = 'edit-field';
    input.dataset.field = field;
    input.dataset.id = rowId;
    return input;
  }

  function dimPill(row) {
    const pill = el('span', 'dim-pill');
    const rA = computed.results[row.id] && computed.results[row.id].A;
    const rB = computed.results[row.id] && computed.results[row.id].B;
    const unit = rA && rA.ok ? rA.unit : (rB && rB.ok ? rB.unit : null);
    if (unit) {
      pill.textContent = C.dimsText(unit.dims) + (unit.label ? ' · ' + unit.label : '');
    } else {
      pill.classList.add('err');
      const err = rA && rA.error ? rA.error.message : '暂不可用';
      pill.textContent = err.length > 18 ? err.slice(0, 18) + '…' : err;
      pill.title = err;
    }
    return pill;
  }

  function resultCell(row, group) {
    const td = el('td', 'cell-result');
    const g = row.groups[group];
    const r = computed.results[row.id] && computed.results[row.id][group];
    const box = el('div', 'result ' + (r && r.ok ? 'ok' : 'err'));

    if (row.type === 'base') {
      const valueWrap = el('div', 'cell-value');
      const vi = document.createElement('input');
      vi.type = 'text';
      vi.value = g.value == null ? '' : g.value;
      vi.placeholder = '数值';
      if (r && !r.ok && r.error.kind === 'bad-value') vi.classList.add('invalid');
      vi.dataset.action = 'edit-value';
      vi.dataset.group = group;
      vi.dataset.id = row.id;
      valueWrap.appendChild(vi);

      const unitWrap = el('div', 'cell-unit');
      const ui = document.createElement('input');
      ui.type = 'text';
      ui.value = g.unit || '';
      ui.placeholder = '单位,如 g、mg';
      const unitOk = C.parseUnit(g.unit || '').ok;
      if (!unitOk) ui.classList.add('invalid');
      ui.dataset.action = 'edit-unit';
      ui.dataset.group = group;
      ui.dataset.id = row.id;
      unitWrap.appendChild(ui);

      box.appendChild(valueWrap);
      box.appendChild(unitWrap);
      if (r && !r.ok) box.appendChild(el('div', 'err-box', esc(r.error.message)));
    } else {
      if (r && r.ok) {
        const line = el('div', 'value-line');
        line.appendChild(el('span', 'num', C.fmtNum(r.value)));
        if (r.unit.label) line.appendChild(el('span', 'unit', esc(r.unit.label)));
        box.appendChild(line);
        box.appendChild(el('div', 'unit', '量纲:' + C.dimsText(r.unit.dims)));
      } else if (r) {
        box.appendChild(errorBox(r.error));
      }
    }
    td.appendChild(box);
    return td;
  }

  function errorBox(err) {
    const box = el('div', 'err-box');
    if (err.kind === 'cycle') {
      box.appendChild(el('div', '', '↻ 循环引用'));
      box.appendChild(el('div', 'err-path', esc(err.path.join(' → '))));
    } else {
      box.textContent = err.message;
    }
    return box;
  }

  /* ---------------- 受影响明细 ---------------- */
  function computeImpact(changedIds) {
    const closure = C.impactClosure(changedIds, computed.dependents);
    impactedIds = new Set(closure);
    return closure;
  }

  function renderImpact() {
    const body = $('#impact-body');
    const empty = $('#impact-empty');
    if (!pendingCompare) { body.hidden = true; empty.hidden = false; return; }
    empty.hidden = true;
    body.hidden = false;
    body.innerHTML = '';
    const { before, after, changedIds, label } = pendingCompare;
    body.appendChild(el('div', 'muted', '操作:' + esc(label) + ' · 共 ' + after.ids.size + ' 行受影响(含自身),表格中以蓝色底标出'));

    const beforeComp = C.computeAll(before.model);
    const byId = {};
    after.model.rows.forEach((r) => (byId[r.id] = r));

    Array.from(after.ids).forEach((id) => {
      const row = byId[id];
      const item = el('div', 'impact-item' + (changedIds.includes(id) ? ' self' : ''));
      if (!row) {
        item.innerHTML = '<div class="ii-head"><span>已删除的行</span></div>';
        body.appendChild(item);
        return;
      }
      const head = el('div', 'ii-head');
      head.appendChild(el('span', '', '<span class="code-badge">' + esc(row.code) + '</span> ' + esc(row.name || '(未命名)')));
      head.appendChild(el('span', changedIds.includes(id) ? '' : 'muted', changedIds.includes(id) ? '直接修改' : '下游联动'));
      item.appendChild(head);

      GROUPS.forEach((g) => {
        const now = computed.results[id] && computed.results[id][g];
        const old = beforeComp.results[id] && beforeComp.results[id][g];
        const diff = el('div', 'ii-diff');
        diff.appendChild(el('b', '', g + ' 组: '));
        if (now && now.ok && old && old.ok) {
          const changed = now.value !== old.value || now.unit.label !== old.unit.label;
          diff.innerHTML += '<span class="' + (changed ? 'old' : '') + '">' +
            C.fmtNum(old.value) + ' ' + esc(old.unit.label || '') + '</span>' +
            (changed ? ' → <span class="new">' + C.fmtNum(now.value) + ' ' + esc(now.unit.label || '') + '</span>' : ' (无变化)');
        } else if (now && now.ok) {
          diff.innerHTML += '→ <span class="new">' + C.fmtNum(now.value) + ' ' + esc(now.unit.label || '') + '</span>';
        } else if (now) {
          diff.appendChild(el('span', 'ii-err', '✕ ' + esc(now.error.kind === 'cycle' ? '循环:' + now.error.path.join(' → ') : now.error.message)));
        }
        item.appendChild(diff);
      });
      body.appendChild(item);
    });
  }

  /* ---------------- 引用关系面板 ---------------- */
  function renderRefs() {
    const body = $('#refs-body');
    body.innerHTML = '';
    if (!selectedId) { body.appendChild(el('p', 'muted', '请在表格中点选一行。')); return; }
    const row = model.rows.find((r) => r.id === selectedId);
    if (!row) return;
    const byId = {};
    model.rows.forEach((r) => (byId[r.id] = r));

    const ups = computed.deps[selectedId] || [];
    const downs = computed.dependents[selectedId] || [];

    const b1 = el('div', 'ref-block');
    b1.appendChild(el('h3', '', '上游:本行直接引用'));
    if (!ups.length) b1.appendChild(el('p', 'muted', '无(基础量或未写引用)'));
    ups.forEach((id) => b1.appendChild(refChip(byId[id])));
    body.appendChild(b1);

    const b2 = el('div', 'ref-block');
    b2.appendChild(el('h3', '', '下游:引用本行的行'));
    if (!downs.length) b2.appendChild(el('p', 'muted', '当前没有行引用它'));
    downs.forEach((id) => b2.appendChild(refChip(byId[id])));
    body.appendChild(b2);

    const b3 = el('div', 'ref-block');
    b3.appendChild(el('h3', '', '完整引用路径(沿上游追溯)'));
    const paths = C.upstreamPaths(selectedId, computed.deps, byId);
    paths.forEach((p) => b3.appendChild(el('div', 'ref-path', p.map((c) => esc(c)).join(' → '))));
    body.appendChild(b3);

    if (computed.inCycle.has(selectedId)) {
      const warn = el('div', 'ref-block');
      warn.appendChild(el('h3', '', '所在循环'));
      const cyc = C.detectCycles(model.rows, computed.refMap).cycles.find((path) => path.slice(0, -1).includes(row.code));
      if (cyc) warn.appendChild(el('div', 'ref-path', '<b>' + esc(cyc.join(' → ')) + '</b>'));
      body.appendChild(warn);
    }
  }

  function refChip(row) {
    if (!row) return el('span', 'ref-chip', '?');
    const c = el('span', 'ref-chip', row.code + ' ' + esc(row.name || ''));
    c.dataset.action = 'select';
    c.dataset.id = row.id;
    return c;
  }

  /* ---------------- 重开核对 ----------------
   * verifyData.rows 保存“基线”(保存文件时或打开文件时的逐行文本),
   * 核对时用当前重算结果与基线逐行比对,并同时展示当前值。
   */
  function baselineFromModel(sourceModel, source) {
    const comp = C.computeAll(sourceModel);
    return {
      source,
      time: new Date().toLocaleString('zh-CN'),
      rows: sourceModel.rows.map((row) => {
        const text = {};
        GROUPS.forEach((g) => {
          const r = comp.results[row.id][g];
          text[g] = r.ok ? C.fmtNum(r.value) + ' ' + (r.unit.label || '') : '错误:' + r.error.message;
        });
        return { id: row.id, code: row.code, name: row.name, A: { text: text.A }, B: { text: text.B } };
      }),
    };
  }

  function renderVerify() {
    const body = $('#verify-body');
    body.innerHTML = '';
    if (!verifyData) {
      body.appendChild(el('p', 'muted', '尚无核对基线。保存文件或打开文件后会自动生成;也可点上方按钮以当前表格建立基线。'));
      return;
    }
    body.appendChild(el('div', 'muted', '核对基线来源:' + esc(verifyData.source) + ' · 建于 ' + verifyData.time));

    const curById = {};
    model.rows.forEach((row) => {
      const text = {};
      GROUPS.forEach((g) => {
        const r = computed.results[row.id][g];
        text[g] = r.ok ? C.fmtNum(r.value) + ' ' + (r.unit.label || '') : '错误:' + r.error.message;
      });
      curById[row.id] = { code: row.code, name: row.name, text };
    });

    let allOk = true;
    verifyData.rows.forEach((base) => {
      const cur = curById[base.id];
      const ok = cur && cur.text.A === base.A.text && cur.text.B === base.B.text;
      if (!ok) allOk = false;
      const row = el('div', 'verify-row ' + (ok ? 'ok' : 'bad'));
      row.appendChild(el('span', 'vr-check', ok ? '✓' : '✕'));
      const mid = el('div');
      mid.appendChild(el('div', '', '<b>' + esc(base.code) + '</b> ' + esc(base.name)));
      GROUPS.forEach((g) => {
        const same = cur && cur.text[g] === base[g].text;
        const line = el('div', 'vr-cells' + (same ? '' : ' bad'));
        line.textContent = g + ' 组 基线:' + base[g].text + (cur ? ' ｜ 当前:' + cur.text[g] : ' ｜ 当前:该行已不存在');
        mid.appendChild(line);
      });
      row.appendChild(mid);
      row.appendChild(el('span', 'muted', ok ? '逐行一致' : '不一致'));
      body.appendChild(row);
    });
    body.appendChild(el('div', 'muted', allOk ?
      '全部 ' + verifyData.rows.length + ' 行数值与单位逐行一致。' :
      '存在不一致行,已标红(可能是保存后又做了编辑)。'));
  }

  // 以当前表格建立基线并立即核对
  function runVerify(source) {
    verifyData = baselineFromModel(C.deepClone(model), source || '当前表格即时基线');
    renderVerify();
    switchTab('verify');
  }

  /* ---------------- 历史交互 ---------------- */
  function renderUndoButtons() {
    const undo = $('#btn-undo');
    const redo = $('#btn-redo');
    undo.disabled = !history.past.length;
    redo.disabled = !history.future.length;
    $('#undo-label').textContent = history.past.length ? history.past[history.past.length - 1].label : '';
  }

  function beginEdit(label) {
    history.beginEdit(model, label);
  }
  function finishEdit(changedIds, label) {
    const before = history.pending ? C.deepClone(history.pending.snapshot) : C.deepClone(model);
    history.finishEdit();
    if (changedIds && changedIds.length) {
      const ids = computeImpact(changedIds);
      pendingCompare = {
        before: { model: before },
        after: { model, ids },
        changedIds,
        label,
      };
      flashIds = new Set(ids);
      setTimeout(() => { flashIds = new Set(); scheduleRender(); }, 1500);
    }
    scheduleRender();
  }

  /* ---------------- 结构操作(增删移动) ---------------- */
  // 先把修改前模型记入历史,再执行 mutate;撤销时回到 beforeModel
  function doStructural(label, mutate) {
    const beforeModel = C.deepClone(model);
    history.commit(beforeModel, label);
    mutate();
    computed = C.computeAll(model);
    return { beforeModel };
  }

  function addRow(type) {
    let newId = null;
    doStructural(type === 'base' ? '添加基础量' : '添加计算行', () => {
      const row = C.makeRow(type, type === 'base' ? '新基础量' : '新计算行',
        type === 'base' ? '0' : '', ['', ''], ['', '']);
      row.code = C.nextCode(model.rows);
      model.rows.push(row);
      newId = row.id;
      selectedId = row.id;
    });
    impactedIds = new Set([newId]);
    pendingCompare = null;
    toast('已添加,代号 ' + model.rows.find((r) => r.id === newId).code + ' 永久绑定本行,移动顺序不会改变引用');
    scheduleRender();
  }

  function moveRow(idx, delta) {
    const j = idx + delta;
    if (j < 0 || j >= model.rows.length) return;
    doStructural('移动行 ' + model.rows[idx].code, () => {
      const [row] = model.rows.splice(idx, 1);
      model.rows.splice(j, 0, row);
    });
    toast('行已移动;公式按代号引用,结果不变');
    scheduleRender();
  }

  function deleteRow(id) {
    const row = model.rows.find((r) => r.id === id);
    if (!row) return;
    if (!confirm('删除 ' + row.code + '「' + row.name + '」?\n引用它的公式会立即报“引用 ' + row.code + ' 找不到”,可用撤销完整恢复(数值与公式一起)。')) return;
    const affected = C.impactClosure([id], C.computeAll(model).dependents);
    const { beforeModel } = doStructural('删除 ' + row.code, () => {
      model.rows = model.rows.filter((r) => r.id !== id);
    });
    if (selectedId === id) selectedId = model.rows[0] ? model.rows[0].id : null;
    impactedIds = new Set([...affected].filter((x) => x !== id));
    pendingCompare = {
      before: { model: beforeModel },
      after: { model, ids: impactedIds },
      changedIds: [id],
      label: '删除 ' + row.code,
    };
    toast('已删除;出错公式中的引用片段已标红,撤销可恢复');
    scheduleRender();
  }

  /* ---------------- 撤销 / 重做 ---------------- */
  function undo() {
    const r = history.undo(model);
    if (!r) { toast('没有可撤销的操作'); return; }
    model = r.model;
    impactedIds = new Set();
    pendingCompare = null;
    verifyData = null;
    toast('已撤销:' + r.label + '(数值与公式一起回退)');
    scheduleRender();
  }
  function redo() {
    const r = history.redo(model);
    if (!r) { toast('没有可重做的操作'); return; }
    model = r.model;
    impactedIds = new Set();
    pendingCompare = null;
    verifyData = null;
    toast('已重做');
    scheduleRender();
  }

  /* ---------------- 换算草稿 ---------------- */
  const draftState = { rowId: null, group: 'A', unit: '', last: null };

  function openDrawer() {
    $('#drawer').hidden = false;
    $('#drawer-mask').hidden = false;
    fillDraftRows();
    $('#draft-group').value = draftState.group;
    $('#draft-unit').value = draftState.unit;
    updateDraft();
  }
  function closeDrawer() {
    $('#drawer').hidden = true;
    $('#drawer-mask').hidden = true;
  }
  function fillDraftRows() {
    const sel = $('#draft-row');
    sel.innerHTML = '';
    model.rows.forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = r.code + ' ' + (r.name || '');
      sel.appendChild(opt);
    });
    if (!draftState.rowId || !model.rows.some((r) => r.id === draftState.rowId)) {
      draftState.rowId = selectedId || (model.rows[0] && model.rows[0].id);
    }
    sel.value = draftState.rowId;
  }

  function updateDraft() {
    draftState.rowId = $('#draft-row').value;
    draftState.group = $('#draft-group').value;
    draftState.unit = $('#draft-unit').value.trim();
    const box = $('#draft-result');
    const applyBtn = $('#draft-apply');
    box.className = 'draft-result';
    box.innerHTML = '';
    applyBtn.disabled = true;
    draftState.last = null;

    const row = model.rows.find((r) => r.id === draftState.rowId);
    if (!row) return;
    const g = row.groups[draftState.group];
    const cur = computed.results[row.id][draftState.group];
    if (!cur.ok) {
      box.classList.add('bad');
      box.innerHTML = '<div class="big">该行当前有错误,无法换算</div><div class="sub">' + esc(cur.error.message) + '</div>';
      return;
    }
    const target = C.parseUnit(draftState.unit);
    if (!draftState.unit) {
      box.innerHTML = '<div class="sub">当前:' + C.fmtNum(cur.value) + ' ' + esc(cur.unit.label || '(无量纲)') +
        ' · 量纲 ' + C.dimsText(cur.unit.dims) + '</div><div class="sub">输入目标单位后预览</div>';
      return;
    }
    if (!target.ok) {
      box.classList.add('bad');
      box.innerHTML = '<div class="big">✕ 目标单位无法识别</div><div class="sub">' + esc(target.error) + '</div>' +
        '<div class="sub">不会产生任何数值,表格也不会被修改</div>';
      return;
    }
    const conv = C.convertValue(cur.value, cur.unit, target.unit);
    if (!conv.ok) {
      box.classList.add('bad');
      box.innerHTML = '<div class="big">✕ 无法换算:量纲不同</div>' +
        '<div class="sub">当前量纲 ' + C.dimsText(cur.unit.dims) + ' ↔ 目标量纲 ' + C.dimsText(target.unit.dims) + '</div>' +
        '<div class="sub">例如克(质量)不能换成毫升(体积),已拦截,不产生看似正确的数</div>';
      return;
    }
    box.classList.add('ok');
    box.innerHTML = '<div class="sub">换算预览(仅草稿)</div>' +
      '<div class="big">' + C.fmtNum(conv.value) + ' ' + esc(target.unit.label) + '</div>' +
      '<div class="sub">' + C.fmtNum(cur.value) + ' ' + esc(cur.unit.label) + ' = ' +
      C.fmtNum(conv.value) + ' ' + esc(target.unit.label) + '</div>';
    draftState.last = { value: conv.value, unit: draftState.unit };
    applyBtn.disabled = false;
  }

  function applyDraft() {
    if (!draftState.last) return;
    const row = model.rows.find((r) => r.id === draftState.rowId);
    const label = '草稿换算 ' + row.code + ' → ' + draftState.unit;
    const beforeModel = C.deepClone(model);
    history.commit(beforeModel, label);
    row.groups[draftState.group].value = String(parseFloat(draftState.last.value.toPrecision(10)));
    row.groups[draftState.group].unit = draftState.last.unit;
    const ids = computeImpact([row.id]);
    pendingCompare = {
      before: { model: beforeModel },
      after: { model, ids },
      changedIds: [row.id],
      label,
    };
    flashIds = new Set(ids);
    setTimeout(() => { flashIds = new Set(); scheduleRender(); }, 1500);
    closeDrawer();
    selectedId = row.id;
    toast('已应用换算并记录一次撤销;下游 ' + (ids.size - 1) + ' 行联动更新');
    scheduleRender();
  }

  /* ---------------- 保存 / 打开 / 自动保存 ---------------- */
  let autosaveTimer = null;
  function autosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, C.serialize(model)); } catch (e) { /* 存储不可用时静默 */ }
    }, 400);
  }

  function saveFile() {
    const fileName = 'labsheet-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
    const blob = new Blob([C.serialize(model)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    // 保存时固化逐行核对基线
    verifyData = baselineFromModel(C.deepClone(model), '文件 ' + fileName);
    toast('已保存;“重开核对”页已固化本次逐行基线');
  }

  function openFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); }
      catch (e) { toast('文件不是有效的 JSON'); return; }
      const v = C.validateModel(data.model);
      if (!v.ok) { toast('文件结构无效:' + v.problems.join(';')); return; }
      const oldModel = C.deepClone(model);
      const newModel = C.repairModel(data.model);
      history.commit(oldModel, '打开文件 ' + file.name);
      model = newModel;
      selectedId = model.rows[0] ? model.rows[0].id : null;
      impactedIds = new Set();
      pendingCompare = null;
      computed = C.computeAll(model);
      // 以文件内数据重算出的结果为基线,与当前(同一)结果逐行核对;之后任何编辑都会让对应行标红
      const savedAt = data.savedAt ? new Date(data.savedAt).toLocaleString('zh-CN') : '时间未知';
      verifyData = baselineFromModel(C.deepClone(newModel), file.name + '(保存于 ' + savedAt + ')');
      switchTab('verify');
      toast('已打开 ' + file.name + (v.problems.length ? ';自动修复:' + v.problems.join(';') : ';逐行核对见侧栏'));
      scheduleRender();
    };
    reader.readAsText(file);
  }

  function resetSample() {
    if (!confirm('恢复内置克/毫克示例?当前内容可通过撤销找回。')) return;
    const old = C.deepClone(model);
    history.commit(old, '重置为示例数据');
    model = C.sampleModel();
    selectedId = model.rows[0].id;
    impactedIds = new Set();
    pendingCompare = null;
    verifyData = null;
    scheduleRender();
    toast('已恢复示例数据');
  }

  /* ---------------- Tabs ---------------- */
  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => (p.hidden = p.id !== 'panel-' + name));
  }

  /* ---------------- 事件绑定 ---------------- */
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const action = t.dataset.action;
    if (action === 'select') { selectedId = t.dataset.id; scheduleRender(); }
    if (action === 'delete') deleteRow(t.dataset.id);
    if (action === 'move') moveRow(parseInt(t.dataset.idx, 10), parseInt(t.dataset.delta, 10));
    if (action === 'edit-formula') startFormulaEdit(t.dataset.id, t);
  });

  // 点击行选中
  document.getElementById('sheet-body').addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (tr && tr.dataset.id && !e.target.closest('input,button,[data-action]')) {
      selectedId = tr.dataset.id;
      scheduleRender();
    }
  });

  // 编辑类事件:聚焦存快照、输入实时校验、失焦提交
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (!t.dataset || !t.dataset.action) return;
    const labels = {
      'edit-name': '修改名称', 'edit-formula': '修改公式',
      'edit-value': '修改数值', 'edit-unit': '修改单位',
    };
    if (labels[t.dataset.action]) {
      beginEdit(labels[t.dataset.action] + (t.dataset.group ? '(' + t.dataset.group + ' 组)' : ''));
    }
  });

  // 输入过程中不整表重绘(避免焦点丢失),只局部刷新该行及下游的结果单元/量纲
  function updateLive(rowId) {
    computed = C.computeAll(model);
    const tr = document.querySelector('tr[data-id="' + rowId + '"]');
    if (tr) {
      const dimTd = tr.querySelector('.col-dim');
      if (dimTd) { dimTd.innerHTML = ''; dimTd.appendChild(dimPill(model.rows.find((r) => r.id === rowId))); }
      tr.querySelectorAll('.cell-result').forEach((td, gi) => {
        const fresh = resultCell(model.rows.find((r) => r.id === rowId), GROUPS[gi]);
        td.replaceWith(fresh);
      });
      // 公式视图(非编辑态)同步
      const view = tr.querySelector('.formula-render:not(input)');
      if (view) view.innerHTML = formulaHTML(model.rows.find((r) => r.id === rowId));
    }
    // 下游行的结果单元也要刷新
    const downs = computed.dependents[rowId] || [];
    downs.forEach((did) => {
      const dtr = document.querySelector('tr[data-id="' + did + '"]');
      if (!dtr) return;
      const drow = model.rows.find((r) => r.id === did);
      const dd = dtr.querySelector('.col-dim');
      if (dd) { dd.innerHTML = ''; dd.appendChild(dimPill(drow)); }
      dtr.querySelectorAll('.cell-result').forEach((td, gi) => {
        td.replaceWith(resultCell(drow, GROUPS[gi]));
      });
      const dv = dtr.querySelector('.formula-render:not(input)');
      if (dv) dv.innerHTML = formulaHTML(drow);
    });
    renderUndoButtons();
    autosave();
  }

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.dataset || !t.dataset.action) return;
    const row = model.rows.find((r) => r.id === t.dataset.id);
    if (!row) return;
    if (t.dataset.action === 'edit-name') {
      row.name = t.value;
    } else if (t.dataset.action === 'edit-value') {
      row.groups[t.dataset.group].value = t.value;
    } else if (t.dataset.action === 'edit-unit') {
      row.groups[t.dataset.group].unit = t.value;
    } else if (t.dataset.action === 'edit-formula') {
      row.formula = t.value;
    }
    history.markDirty();
    updateLive(row.id);
  });

  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (!t.dataset || !t.dataset.action) return;
    if (['edit-name', 'edit-value', 'edit-unit', 'edit-formula'].indexOf(t.dataset.action) < 0) return;
    const row = model.rows.find((r) => r.id === t.dataset.id);
    const changedIds = row ? [row.id] : [];
    const label = history.pending ? history.pending.label : '编辑';
    finishEdit(changedIds, label);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    if (e.target.dataset && e.target.dataset.action === 'edit-formula' && e.key === 'Enter') {
      e.target.blur();
    }
    if (e.target.dataset && e.target.dataset.action === 'edit-formula' && e.key === 'Escape') {
      // Esc 放弃本次公式编辑
      if (history.pending) {
        model = C.deepClone(history.pending.snapshot);
        history.pending = null;
      }
      scheduleRender();
    }
  });

  // 公式行:点击渲染视图 → 切换为输入框
  function startFormulaEdit(id, node) {
    const row = model.rows.find((r) => r.id === id);
    if (!row) return;
    beginEdit('修改公式 ' + row.code);
    const wrap = node.parentElement;
    wrap.innerHTML = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = row.formula;
    input.placeholder = '如 C1/C2 或 C3*C4/C5';
    input.dataset.action = 'edit-formula';
    input.dataset.id = id;
    wrap.appendChild(input);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // 顶部按钮
  $('#btn-add-base').addEventListener('click', () => addRow('base'));
  $('#btn-add-computed').addEventListener('click', () => addRow('computed'));
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#btn-draft').addEventListener('click', openDrawer);
  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#drawer-mask').addEventListener('click', closeDrawer);
  $('#draft-group').addEventListener('change', updateDraft);
  $('#draft-row').addEventListener('change', updateDraft);
  $('#draft-unit').addEventListener('input', updateDraft);
  $('#draft-apply').addEventListener('click', applyDraft);
  $('#btn-save').addEventListener('click', saveFile);
  $('#btn-open').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => {
    if (e.target.files[0]) openFile(e.target.files[0]);
    e.target.value = '';
  });
  $('#btn-reset').addEventListener('click', resetSample);
  $('#btn-verify').addEventListener('click', () => runVerify('当前表格即时核对'));
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  // 首次渲染
  render();
})();
