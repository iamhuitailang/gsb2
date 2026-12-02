/*!
 * 卡扣核对台 · 前端交互与 SVG 渲染
 * 依赖 window.RackEngine（engine.js，纯逻辑）。无框架、无构建、无外部请求。
 */
(function () {
  'use strict';
  const E = window.RackEngine;
  if (!E) { document.body.innerHTML = '<p style="padding:40px">engine.js 加载失败，请确认文件位于 index.html 同目录。</p>'; return; }

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  /* ---------------- 状态 ---------------- */

  const state = {
    scenarioId: 'classic',
    board: {},                 // bayId -> null | {partId, orientation, pinned}
    selectedPartId: 'A',
    ori: 'normal',             // 朝向开关当前值
    target: null,              // {bayId, orientation} 正在逐口核对的候选
    preview: null,             // {solution, index, total, all}
    undoSnapshot: null,        // 采用建议前的 board 快照
    toastTimer: null,
  };

  function curDs() { return E.getDataset(state.scenarioId); }
  function emptyBoard(ds) {
    const b = {};
    ds.bays.forEach((bay) => { b[bay.id] = null; });
    return b;
  }
  function partBayId(ds, partId, board) {
    const b = board || state.board;
    const hit = ds.bays.find((bay) => b[bay.id] && b[bay.id].partId === partId);
    return hit ? hit.id : null;
  }

  state.board = emptyBoard(E.CLASSIC);
  state.selectedPartId = E.CLASSIC.parts[0].id;
  state.target = { bayId: E.CLASSIC.bays[0].id, orientation: 'normal' };

  /* ---------------- 小部件 ---------------- */

  function portChip(p, extraStyle) {
    const c = E.PORT_COLORS[p.c] || { name: p.c, hex: '#78716c' };
    return `<span class="port-chip" style="background:${c.hex};${extraStyle || ''}" title="${esc(E.colorName(p.c))} ${E.dirGlyph(p.d)}">${esc(c.name)}<span class="pa">${E.dirGlyph(p.d)}</span></span>`;
  }

  function arrowSVG(cx, cy, d, size, color, sw) {
    const s = size;
    const h = Math.max(4, size * 0.6);
    if (d === 'R') {
      return `<path d="M${cx - s} ${cy} L${cx + s} ${cy} M${cx + s - h} ${cy - h * 0.85} L${cx + s} ${cy} L${cx + s - h} ${cy + h * 0.85}"
        stroke="${color}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    return `<path d="M${cx + s} ${cy} L${cx - s} ${cy} M${cx - s + h} ${cy - h * 0.85} L${cx - s} ${cy} L${cx - s + h} ${cy + h * 0.85}"
      stroke="${color}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function announce(msg) { const a = $('#aria-live'); if (a) a.textContent = msg; }

  function download(filename, text, mime) {
    try {
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      toast('导出失败：' + err.message);
    }
  }

  /* ---------------- 视图模型（一次计算，面板与 SVG 共用） ---------------- */

  function buildView() {
    const ds = curDs();
    const audit = E.auditBoard(ds, state.board);
    const pin = E.analyzePins(ds, state.board);
    let trial = null;
    if (state.target) {
      const ev = E.evaluatePlacement(ds, state.selectedPartId, state.target.bayId, state.target.orientation);
      if (ev.orientationAllowed) {
        trial = {
          ev,
          analysis: ev.ok ? E.analyzeTrial(ds, state.board, {
            partId: state.selectedPartId, bayId: state.target.bayId, orientation: state.target.orientation,
          }) : null,
        };
      }
    }
    const conflictBayIds = new Set(pin.feasible ? [] : pin.culpritPins.map((p) => p.bayId));
    const warnBayIds = new Set();
    if (trial && trial.analysis && !trial.analysis.feasible) warnBayIds.add(state.target.bayId);
    return { ds, audit, pin, trial, conflictBayIds, warnBayIds };
  }

  /* ---------------- 右侧面板：零件库 + 方向 + 候选 ---------------- */

  function partsCard(v) {
    const ds = v.ds;
    const sel = E.getPart(ds, state.selectedPartId) || ds.parts[0];
    const placedBay = partBayId(ds, sel.id);
    const cm = E.candidateMap(ds, sel.id);
    const targetKey = state.target ? `${state.target.bayId}@${state.target.orientation}` : '';

    const cards = ds.parts.map((p) => {
      const pb = partBayId(ds, p.id);
      const pa = pb ? state.board[pb] : null;
      return `
      <button type="button" class="part-card" data-act="select-part" data-id="${p.id}"
        aria-pressed="${p.id === sel.id}" aria-label="选择零件 ${p.name}">
        <span class="pc-top">
          <span class="part-name" style="background:linear-gradient(180deg,${p.body},${p.bodyDark})">${p.name}</span>
          <span style="min-width:0">
            <span class="pc-name-txt">${p.name} <span class="muted small">${p.id}</span></span><br/>
            <span class="pc-state">口距 ${p.spanMm}mm · ${p.flippable ? '可翻面' : '不可翻面'}</span>
          </span>
        </span>
        <span class="port-strip">${p.ports.map(portChip).join('')}
          <span class="tag ${p.flippable ? 'tag-flip-yes' : 'tag-flip-no'}">${p.flippable ? '⇅ 可翻面' : '🔒 不可翻面'}</span>
        </span>
        ${pb ? `<span class="tag tag-placed">已装于 ${E.getBay(ds, pb).name}${pa && pa.pinned ? ' · 📌' : ''}</span>` : ''}
      </button>`;
    }).join('');

    const chip = (c, isNew) => {
      const bay = E.getBay(ds, c.bayId);
      const key = `${c.bayId}@${c.orientation}`;
      return `<button type="button" class="cand-chip ${c.orientation === 'flipped' ? 'is-flipped' : ''}"
        data-act="pick-candidate" data-bay="${c.bayId}" data-ori="${c.orientation}"
        aria-pressed="${targetKey === key}">
        <span class="bay-num">${bay.label}</span>
        <span>${esc(bay.name)}</span>
        <span class="cc-meta">${c.orientation === 'flipped' ? '翻面' : '正面'} · 两口全对</span>
        ${isNew ? '<span class="tag tag-new">翻面新增</span>' : ''}
      </button>`;
    };

    const bayMini = (b) => {
      const ev = E.evaluatePlacement(ds, sel.id, b.id, state.ori);
      const cls = ev.ok ? 'fit-yes' : 'fit-no';
      const mark = ev.ok ? '✓' : '✕';
      const key = `${b.id}@${state.ori}`;
      return `<button type="button" class="bay-mini ${cls}" data-act="pick-candidate" data-bay="${b.id}" data-ori="${state.ori}"
        aria-pressed="${targetKey === key}" title="${esc(b.spec)}">
        <span>${b.label}号</span><span class="bm-mark">${mark}</span>
      </button>`;
    };

    return `
    <section class="card panel-card" aria-labelledby="parts-h">
      <h3 id="parts-h"><span class="step-no">1</span>选零件 · 看眼前方向与翻面新增</h3>
      <div class="part-grid">${cards}</div>

      <div class="sel-detail" style="margin-top:14px">
        <p class="muted" style="margin:0 0 10px">${esc(sel.blurb)}</p>
        <div class="ori-switch" role="group" aria-label="核对方向">
          <button type="button" class="ori-btn" data-act="set-ori" data-ori="normal" aria-pressed="${state.ori === 'normal'}">
            <span>正面 · 正着推</span><span class="ori-sub">眼前方向</span>
          </button>
          <button type="button" class="ori-btn" data-act="set-ori" data-ori="flipped"
            aria-pressed="${state.ori === 'flipped'}" ${sel.flippable ? '' : 'disabled'}
            title="${sel.flippable ? '翻面后重新核对两口' : sel.name + ' 不可翻面'}">
            <span><span class="flip-icon">⇅</span> 翻面 · 转一下</span>
            <span class="ori-sub">${sel.flippable ? '镜像后再核对' : '该零件不可翻面'}</span>
          </button>
        </div>

        <div class="cand-group">
          <p class="cand-group-title">眼前方向（正面）能装的位置</p>
          <div class="cand-chips">
            ${cm.normal.length ? cm.normal.map((c) => chip(c, false)).join('') : '<span class="cand-empty">当前方向没有能两口同时对上的空位。</span>'}
          </div>
        </div>
        <div class="cand-group">
          <p class="cand-group-title">转一下（翻面）后 ${sel.flippable ? '可装的位置（含新增）' : ''}</p>
          <div class="cand-chips">
            ${!sel.flippable ? '<span class="cand-empty">该零件带不可翻面属性，只有正面一种方向。</span>'
              : cm.flipped.length ? cm.flipped.map((c) => chip(c, cm.flippedNewBayIds.includes(c.bayId))).join('')
              : '<span class="cand-empty">翻面后也没有新的能对上的位置。</span>'}
          </div>
        </div>

        <h4>逐个空位试装（任意组合，查看第一口接住、第二口差在哪）</h4>
        <div class="all-bays-row">${ds.bays.map(bayMini).join('')}</div>

        ${ds.demos && ds.demos.length ? `
        <div class="demo-row">
          <div class="muted small">典型错配一键演示：</div>
          ${ds.demos.map((d) => `<button type="button" class="demo-btn" data-act="pick-demo"
              data-part="${d.partId}" data-bay="${d.bayId}" data-ori="${d.orientation}">${esc(d.title)}</button>`).join('')}
        </div>` : ''}
      </div>
    </section>`;
  }

  /* ---------------- 右侧面板：逐口诊断 ---------------- */

  function diagnosticCard(v, sel) {
    let body;
    if (!v.trial) {
      body = `<p class="muted" style="margin:0">在上方点一个可装位置，或直接点架体上的空位；这里会逐口列出颜色、方向与间距核对。</p>`;
    } else {
      body = diagnosticBody(v, sel);
    }
    return `
    <section class="card panel-card" id="diagnostic-card" aria-labelledby="diag-h">
      <h3 id="diag-h"><span class="step-no">2</span>两个口必须一起落到相邻槽位</h3>
      ${body}
    </section>`;
  }

  function diagnosticBody(v, sel) {
    const ev = v.trial.ev;
    const bay = E.getBay(v.ds, ev.bayId);
    const targetKey = `${ev.bayId}@${ev.orientation}`;
    const placedBay = partBayId(v.ds, sel.id);
    const occupant = state.board[ev.bayId];

    const maxSpan = Math.max(ev.spacing.partSpanMm, ev.spacing.baySpanMm);
    const pw = (ev.spacing.partSpanMm / maxSpan * 100).toFixed(1);
    const bw = (ev.spacing.baySpanMm / maxSpan * 100).toFixed(1);
    const deltaCls = ev.spacing.deltaMm === 0 ? 'zero' : 'nonzero';
    const deltaTxt = ev.spacing.deltaMm === 0
      ? '间距差 0mm：两口间距与槽距一致'
      : `间距差 ${ev.spacing.deltaMm > 0 ? '+' : ''}${ev.spacing.deltaMm}mm（${ev.spacing.deltaMm > 0 ? '零件口距更大，第二口落点偏右/超出' : '零件口距更小，第二口落点偏左/够不到'}）`;

    const rows = ev.portChecks.map((c) => {
      const cls = c.specOk ? 'pc-ok' : 'pc-bad';
      return `
      <div class="port-check ${cls}">
        <div class="pc-top">
          <span class="pc-role">${esc(c.slotRole)}</span>
          <span class="pc-pair">
            ${portChip(c.partPort)}
            <span class="pc-arrow-eq">↔</span>
            <span class="pc-pair">槽要求 ${portChip(c.socket)}</span>
          </span>
          <span class="pc-marks">
            <span class="${c.colorOk ? 'mark-yes' : 'mark-no'}">颜色 ${c.colorOk ? '✓' : '✕'}</span>
            <span class="${c.dirOk ? 'mark-yes' : 'mark-no'}">方向 ${c.dirOk ? '✓' : '✕'}</span>
          </span>
        </div>
        ${c.index === 1 && ev.spacing.deltaMm !== 0 ? `<div class="pc-detail">位置：第二口理论落点 x=${Math.round(c.landingX)}，第二槽 x=${Math.round(c.socketX)}，相差 ${Math.abs(c.deltaPx)}px（${Math.abs(ev.spacing.deltaMm)}mm）。</div>` : ''}
      </div>`;
    }).join('');

    let lines = [];
    if (ev.ok) {
      lines = [{ tone: 'good', text: ev.narrative[0].replace(/^✅\s*/, '') }];
    } else {
      const c0 = ev.portChecks[0];
      if (c0 && c0.specOk) {
        lines.push({ tone: 'good', text: `第一处已接住：第一口「${E.portText(c0.partPort)}」与 ${bay.name} 第一槽「${E.portText(c0.socket)}」颜色、方向全对。` });
      }
      ev.issues.forEach((i) => lines.push({ tone: 'bad', text: i.text }));
    }
    const narr = `<ul class="narrative">${lines.map((l) => `<li class="${l.tone}">${esc(l.text)}</li>`).join('')}</ul>`;

    let actions = '';
    if (ev.ok) {
      if (placedBay === ev.bayId) {
        actions = `<div class="diag-actions">
          <span class="tag tag-placed" style="padding:7px 12px;font-size:12.5px">该零件已装在 ${bay.name}（${E.oriName(ev.orientation)}），配对有效</span>
          <button type="button" class="btn btn-ghost" data-act="remove" data-bay="${ev.bayId}">取下这片</button>
        </div>`;
      } else if (occupant) {
        const op = E.getPart(v.ds, occupant.partId);
        actions = `<div class="diag-actions"><span class="tag tag-pin" style="padding:7px 12px;font-size:12.5px">${bay.name} 已被「${op ? op.name : occupant.partId}」占用，请先在装配清单取下</span></div>`;
      } else if (placedBay) {
        const pb = E.getBay(v.ds, placedBay);
        actions = `<div class="diag-actions"><span class="tag tag-pin" style="padding:7px 12px;font-size:12.5px">${sel.name} 已装在 ${pb.name}，请先取下再换位置</span></div>`;
      } else {
        const blocked = v.trial.analysis && !v.trial.analysis.feasible;
        actions = `<div class="diag-actions">
          <button type="button" class="btn ${blocked ? 'btn-danger' : 'btn-primary'}" data-act="install">
            ${blocked ? `仍装入 ${bay.name}（已知会堵路）` : `装入 ${bay.name}（${E.oriName(ev.orientation)}）`}
          </button>
        </div>`;
      }
    } else {
      const alts = E.fittingOrientations(v.ds, sel.id, ev.bayId);
      const alt = alts.find((a) => a.orientation !== ev.orientation) || alts[0];
      actions = `<div class="diag-actions">
        ${alt ? `<button type="button" class="btn btn-blue" data-act="pick-candidate" data-bay="${ev.bayId}" data-ori="${alt.orientation}">
          换用「${E.oriName(alt.orientation)}」重新核对（此方向两口全对）</button>` : ''}
        <span class="muted" style="align-self:center">该组合无法装入；可换一个空位试试。</span>
      </div>`;
    }

    // 仅对“空空位上的全新候选”展示全局去路；目标位已有占用者时由上方占用提示负责
    const conseq = ev.ok && v.trial.analysis && !occupant && placedBay !== ev.bayId ? consequenceHTML(v, ev) : '';

    return `
    <div class="diag verdict-${ev.ok ? 'ok' : 'bad'}">
      <div class="diag-head">
        <div class="diag-title">${esc(sel.name)} × ${esc(bay.name)} <span class="tag tag-ori">${E.oriName(ev.orientation)}</span></div>
        <span class="verdict-badge ${ev.ok ? 'ok' : 'bad'}">${ev.ok ? '✓ 两口全对 · 可卡入' : '✕ 未能同时对上'}</span>
      </div>
      <div class="spacing-bar" aria-label="间距对比">
        <div class="sb-row"><span style="width:64px">零件口距 ${ev.spacing.partSpanMm}mm</span>
          <span class="spacing-track" style="flex:1"><span class="spacing-fill part" style="width:${pw}%"></span></span></div>
        <div class="sb-row"><span style="width:64px">槽位间距 ${ev.spacing.baySpanMm}mm</span>
          <span class="spacing-track" style="flex:1"><span class="spacing-fill bay" style="width:${bw}%"></span></span></div>
        <div class="delta-line ${deltaCls}">${esc(deltaTxt)}</div>
      </div>
      <div class="port-checks">${rows}</div>
      ${narr}
      ${actions}
    </div>
    ${conseq}`;
  }

  function consequenceHTML(v, ev) {
    const a = v.trial.analysis;
    const candName = E.getPart(v.ds, state.selectedPartId).name;
    const bayName = E.getBay(v.ds, ev.bayId).name;
    if (a.feasible) {
      return `
      <div class="consequence ok">
        <h4>🧭 全局去路核对：这一选择可以完成整套</h4>
        <div class="chain-flow">
          ${a.chain.map((c, i) => `${i ? '<span class="chain-sep">→</span>' : ''}<span class="chain-node">${esc(c.partName)} → ${esc(c.bayName)}（${E.oriName(c.orientation)}）</span>`).join('')}
        </div>
        <p class="small" style="margin:8px 0 0">其余零件都有明确去处，当前选择不会堵死后续装配。</p>
      </div>`;
    }
    const strandHtml = a.strands.map((st) => {
      const opts = st.domain.map((d) => `${E.getBay(v.ds, d.bayId).name}（${E.oriName(d.orientation)}）`).join('、');
      return st.blockers.map((bk) => {
        const kindTxt = bk.kind === 'pin' ? '手工钉住的硬约束' : bk.kind === 'trial' ? '本次试装选择' : bk.kind === 'placed' ? '当前已装零件' : '固定约束';
        return `<li><b>${esc(st.partName)}</b> 只能去 ${esc(opts)}；但 ${esc(bk.bayName)} 已被「${esc(bk.occupantName)}」以${kindTxt}占用，${esc(st.partName)} 将无处可装。</li>`;
      }).join('');
    }).join('');
    return `
    <div class="consequence block">
      <h4>⚠️ 眼前能落下，但这个选择会把后面全堵住</h4>
      <ul>${strandHtml || a.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
      <p class="small" style="margin:8px 0 0"><b>因果链：</b>${esc(candName)} 选了 ${esc(bayName)} → 占掉唯一合格位 → 后续零件无位可去。</p>
      ${a.feasibleAlternative ? `<div class="diag-actions" style="margin-bottom:0">
        <button type="button" class="btn btn-blue btn-mini" data-act="pick-candidate"
          data-bay="${a.feasibleAlternative.bayId}" data-ori="${a.feasibleAlternative.orientation}">
          改试 ${esc(E.getBay(v.ds, a.feasibleAlternative.bayId).name)}（这条能走通）
        </button>
      </div>` : ''}
    </div>`;
  }

  /* ---------------- 右侧面板：装配清单 + 钉 ---------------- */

  function boardCard(v) {
    const ds = v.ds;
    const conflict = v.conflictBayIds;
    const rows = ds.bays.map((b) => {
      const a = state.board[b.id];
      const isConflict = conflict.has(b.id) || v.warnBayIds.has(b.id);
      if (!a) {
        return `
        <div class="board-row" data-bay-row="${b.id}">
          <div class="br-bay"><span class="br-num">${b.label}</span><span class="br-name">${esc(b.name)}</span></div>
          <div class="br-main">
            <div class="br-empty">空位 · ${b.sockets.map((s) => portChip(s)).join(' ')}</div>
          </div>
          <div class="br-actions">
            <button type="button" class="btn btn-ghost btn-mini" data-act="locate-bay" data-bay="${b.id}">去试装</button>
          </div>
        </div>`;
      }
      const p = E.getPart(ds, a.partId);
      const ev = E.evaluatePlacement(ds, a.partId, b.id, a.orientation || 'normal');
      return `
      <div class="board-row is-filled ${a.pinned ? 'is-pinned' : ''} ${isConflict ? 'conflict' : ''}" data-bay-row="${b.id}">
        <div class="br-bay"><span class="br-num">${b.label}</span><span class="br-name">${esc(b.name)}</span></div>
        <div class="br-main">
          <div class="br-assign">
            <span class="part-name" style="width:24px;height:24px;border-radius:7px;font-size:13px;background:linear-gradient(180deg,${p.body},${p.bodyDark})">${p.name}</span>
            ${p.name} → ${esc(b.name)}
            <span class="tag tag-ori">${E.oriName(a.orientation || 'normal')}</span>
            ${a.pinned ? '<span class="tag tag-pin">📌 手工钉住</span>' : ''}
            <span class="tag ${ev.ok ? 'tag-placed' : 'tag-flip-no'}">${ev.ok ? '两口配对 ✓' : '配对异常'}</span>
          </div>
          <div class="br-sub">
            ${b.sockets.map((s, i) => `<span>槽${i + 1}：${portChip(s)}</span>`).join('')}
          </div>
        </div>
        <div class="br-actions">
          <button type="button" class="btn btn-pin ${a.pinned ? 'is-pinned' : ''}" data-act="toggle-pin" data-bay="${b.id}"
            aria-pressed="${!!a.pinned}" title="钉住后，自动建议不会挪动这片零件">
            ${a.pinned ? '📌 已钉 · 取消' : '📌 钉住'}
          </button>
          <button type="button" class="btn btn-ghost btn-mini" data-act="remove" data-bay="${b.id}"
            ${a.pinned ? 'disabled title="已钉住，请先取消钉住再取下"' : ''}>取下</button>
        </div>
      </div>`;
    }).join('');

    const pct = Math.round(v.audit.filledCount / v.audit.totalBays * 100);
    const pinCount = v.pin.pins.length;
    return `
    <section class="card panel-card" aria-labelledby="board-h">
      <h3 id="board-h"><span class="step-no">3</span>装配清单 · 钉住一部分装好的零件</h3>
      <div class="progress-line">
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <span class="progress-txt">已装 ${v.audit.filledCount}/${v.audit.totalBays}${pinCount ? ` · 📌${pinCount}` : ''}</span>
      </div>
      <div class="board-list">${rows}</div>
    </section>`;
  }

  /* ---------------- 右侧面板：全局求解 / 建议 / 死锁归因 ---------------- */

  function globalCard(v) {
    const ds = v.ds;
    let status;
    if (v.audit.complete) {
      status = `<div class="global-status done">🎉 整套摆法完成：${ds.bays.map((b) => {
        const a = state.board[b.id]; const p = a ? E.getPart(ds, a.partId) : null;
        return `${b.name}=${p ? p.name : '?'}`;
      }).join('，')}；每一处两口配对都通过核对。可导出报告复核。</div>`;
    } else {
      status = `<div class="global-status partial">当前已装 ${v.audit.filledCount}/${v.audit.totalBays}。下面的方案求解只把<b>你手工钉住</b>的装配当硬约束，未钉零件可以被建议调整。</div>`;
    }

    let core;
    if (v.pin.pins.length > 0 && !v.pin.feasible) {
      const culprits = v.pin.culpritPins;
      core = `
      <div class="deadlock-box" role="alert">
        <h4>⛔ 钉住的手工限制挡住了完整结果</h4>
        ${v.pin.lines.map((l) => `<div class="dl-line">${esc(l)}</div>`).join('')}
        ${culprits.length ? `<div class="dl-pin">挡住结果的手工限制：${culprits.map((p) => {
          const pp = E.getPart(ds, p.partId); const bb = E.getBay(ds, p.bayId);
          return `📌 ${pp.name} 被钉在 ${bb.name}（${E.oriName(p.orientation)}）`;
        }).join('；')}</div>` : ''}
        <div class="deadlock-actions">
          ${culprits.map((p) => {
            const pp = E.getPart(ds, p.partId); const bb = E.getBay(ds, p.bayId);
            return `<button type="button" class="btn btn-danger btn-mini" data-act="toggle-pin" data-bay="${p.bayId}">取消「${pp.name}@${bb.label}号」的钉住</button>`;
          }).join('')}
          ${culprits.length ? `<button type="button" class="btn btn-ghost btn-mini" data-act="remove" data-bay="${culprits[0].bayId}">取下冲突零件</button>` : ''}
        </div>
      </div>`;
    } else {
      const n = v.pin.solutions.length;
      const btnLabel = n <= 1 ? '查看可行摆法' : `看看另一个摆法（共 ${n} 种）`;
      const list = n ? `
        <ul class="solution-list">
          ${v.pin.solutions.slice(0, 8).map((sol, i) => {
            const isCurrent = E.sameArrangement(ds, state.board, sol);
            const desc = ds.bays.map((b) => {
              const a = sol[b.id];
              return a ? `${b.label}号${E.getPart(ds, a.partId).name}` : `${b.label}号空`;
            }).join(' · ');
            return `<li class="${isCurrent ? 'current' : ''}">
              <button type="button" style="font:inherit;color:inherit;background:none;border:none;padding:0;cursor:pointer;text-align:left;width:100%"
                data-act="preview-index" data-index="${i}">
                方案 ${i + 1}${isCurrent ? '（＝当前摆法）' : ''}：${esc(desc)}　<span class="muted">点击预览</span>
              </button>
            </li>`;
          }).join('')}
          ${n > 8 ? `<li class="muted">…其余 ${n - 8} 种可通过「换一个」浏览</li>` : ''}
        </ul>` : '';
      core = `
        <div class="suggest-actions">
          <button type="button" class="btn btn-blue" data-act="suggest">${btnLabel}</button>
          <button type="button" class="btn btn-ghost" data-act="export-md">⤓ 导出复核报告</button>
        </div>
        <p class="export-note">建议以「预览」呈现：钉住的零件原样不动；采纳后才替换当前摆法，取消或「回到之前的摆法」可还原。</p>
        ${list}`;
    }

    return `
    <section class="card panel-card" aria-labelledby="global-h">
      <h3 id="global-h"><span class="step-no">4</span>全局去路 · 多摆法建议与导出</h3>
      ${status}
      ${core}
    </section>`;
  }

  function guideCard() {
    return `
    <section class="card panel-card guide">
      <details open>
        <summary>📖 推荐试错剧本（对应题目验收路径）</summary>
        <ol>
          <li>默认选中 <b>甲</b>：正面可装 <span class="kbd">1号</span>；点候选 <b>2号 · 翻面</b>（或直接点架上 2 号空位），会看到红色提示：<b>甲占 2 号会堵住只能去 2 号的乙</b>。</li>
          <li>改点 <b>甲 → 1号</b>：绿色链路给出 <b>甲① → 乙② → 丙③</b>；依次装入即可完成。</li>
          <li>清空后把 <b>甲装入 2 号</b>，再在装配清单点 <b>📌 钉住</b>：全局卡立即归因——<b>挡住结果的手工限制就是「甲@2号」这条钉住</b>，并可一键取消。</li>
          <li>切换到顶部 <b>「双解交换架」</b>：不点钉时「看看另一个摆法」可在丁/戊互换的两种方案间预览、采纳、取消还原；钉住丁@1 后建议不再挪动它。</li>
          <li>随时点 <b>导出复核报告 / 导出 JSON</b>：报告逐口列出颜色、方向、间距差与每条钉住限制，可离线复核。</li>
        </ol>
      </details>
    </section>`;
  }

  function renderPanel(v) {
    $('#panel').innerHTML = partsCard(v) + diagnosticCard(v, E.getPart(v.ds, state.selectedPartId) || v.ds.parts[0]) + boardCard(v) + globalCard(v) + guideCard();
  }

  /* ---------------- 图例 / 浮动条 ---------------- */

  function renderLegend(v) {
    const keys = new Set();
    v.ds.bays.forEach((b) => b.sockets.forEach((s) => keys.add(s.c)));
    v.ds.parts.forEach((p) => p.ports.forEach((pt) => keys.add(pt.c)));
    const dots = [...keys].map((k) => {
      const c = E.PORT_COLORS[k];
      return `<span class="legend-item"><span class="legend-dot" style="background:${c.hex}"></span>${esc(c.name)}口</span>`;
    }).join('');
    $('#canvas-legend').innerHTML = `
      ${dots}
      <span class="legend-item"><span class="legend-arrow">→</span><span class="legend-arrow" style="margin-left:-6px">←</span> 口向（箭头方向须与槽一致；翻面会左右互换并反向）</span>
      <span class="legend-item"><span class="legend-pin">钉</span> 手工钉住：自动建议不得挪动</span>
      <span class="legend-item"><span style="display:inline-block;width:26px;border-top:3px dashed #1d4ed8"></span> 虚线＝试装/建议预览</span>
      <span class="legend-item">✓ 绿框＝该口接住　✕ 红框＝未对上（数值见右侧明细）</span>`;
  }

  function renderActionBar() {
    const bar = $('#action-bar');
    if (state.preview) {
      const p = state.preview;
      bar.className = 'action-bar show';
      bar.innerHTML = `
        <div class="bar-card preview">
          <div class="bar-text">
            <strong>建议方案预览（第 ${p.index + 1}/${p.total} 种）</strong><br/>
            ${esc(previewDesc(p.solution))}
            <br/><span style="color:#9db8f5;font-size:12px">钉住的零件保持原位；预览不会改动你当前的摆法</span>
          </div>
          <div class="bar-actions">
            <button type="button" class="btn btn-ghost" data-act="cycle-preview" data-dir="-1">‹ 上一个</button>
            <button type="button" class="btn btn-ghost" data-act="cycle-preview" data-dir="1">换一个 ▸</button>
            <button type="button" class="btn btn-green" data-act="adopt-preview">✓ 采用此摆法</button>
            <button type="button" class="btn btn-ghost" data-act="cancel-preview">取消建议</button>
          </div>
        </div>`;
    } else if (state.undoSnapshot) {
      bar.className = 'action-bar show';
      bar.innerHTML = `
        <div class="bar-card undo">
          <div class="bar-text"><strong>已采用建议摆法</strong>（你手钉的零件未被挪动）。想回到刚才的摆法？</div>
          <div class="bar-actions">
            <button type="button" class="btn btn-primary" data-act="undo-adopt">↩ 回到之前的摆法</button>
            <button type="button" class="btn btn-ghost" data-act="dismiss-undo">知道了</button>
          </div>
        </div>`;
    } else {
      bar.className = 'action-bar';
      bar.innerHTML = '';
    }
  }

  function previewDesc(sol) {
    const ds = curDs();
    return ds.bays.map((b) => {
      const a = sol[b.id];
      return a ? `${b.label}号=${E.getPart(ds, a.partId).name}${a.orientation === 'flipped' ? '(翻)' : ''}` : `${b.label}号=空`;
    }).join('　');
  }

  /* ---------------- SVG 架体渲染 ---------------- */

  function renderSVG(v) {
    const ds = v.ds;
    const PX = ds.pxPerMm || E.PX_PER_MM;
    const svg = $('#rack-svg');
    let s = `
      <defs>
        <linearGradient id="woodGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#c2a37b"/><stop offset="0.5" stop-color="#a98b66"/><stop offset="1" stop-color="#8a704f"/>
        </linearGradient>
        <linearGradient id="socketGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#57503f"/><stop offset="1" stop-color="#332e24"/>
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="1000" height="580" fill="transparent"/>
      <g class="rail" pointer-events="none">
        <rect x="34" y="330" width="932" height="84" rx="22" fill="url(#woodGrad)" stroke="#6f675a" stroke-width="2"/>
        <line x1="56" y1="340" x2="944" y2="340" stroke="rgba(255,255,255,.28)" stroke-width="2" stroke-linecap="round"/>
        <circle cx="58" cy="372" r="5.5" fill="#6f675a"/><line x1="54" y1="372" x2="62" y2="372" stroke="#3f3a31" stroke-width="1.6"/>
        <circle cx="942" cy="372" r="5.5" fill="#6f675a"/><line x1="938" y1="372" x2="946" y2="372" stroke="#3f3a31" stroke-width="1.6"/>
      </g>`;

    ds.bays.forEach((bay) => { s += bayGroupSVG(v, bay, PX); });

    svg.setAttribute('viewBox', '0 0 1000 580');
    svg.innerHTML = s;
  }

  function bayGroupSVG(v, bay, PX) {
    const ds = v.ds;
    const spanPx = bay.spanMm * PX;
    const midX = bay.x + spanPx / 2;
    const zoneX = bay.x - 44;
    const zoneW = spanPx + 88;
    const conflict = v.conflictBayIds.has(bay.id);
    const warn = v.warnBayIds.has(bay.id);
    const a = state.board[bay.id];

    let g = `<g class="bay-group" data-bay="${bay.id}" role="button" tabindex="0" aria-label="${esc(bay.name)}，${esc(bay.spec)}">`;

    // 区域底 + 点击热区（热区在最底，交互元素后绘在上层）
    g += `<rect class="bay-zone" x="${zoneX}" y="118" width="${zoneW}" height="360" rx="18"
      fill="${conflict ? 'rgba(185,28,28,.07)' : warn ? 'rgba(180,83,9,.08)' : 'rgba(180,140,80,.05)'}"
      stroke="${conflict ? '#dc2626' : warn ? '#d97706' : '#d6cbb2'}" stroke-width="${conflict || warn ? 2.5 : 1.6}"
      stroke-dasharray="8 6"/>`;
    g += `<rect class="hit-rect" x="${zoneX}" y="118" width="${zoneW}" height="360" rx="18" fill="transparent"/>`;

    // 编号徽章与名称
    g += `<circle cx="${midX}" cy="58" r="19" fill="${conflict ? '#b91c1c' : '#292524'}"/>`;
    g += `<text x="${midX}" y="65" text-anchor="middle" font-size="18" font-weight="800" fill="#fff">${bay.label}</text>`;
    g += `<text x="${midX}" y="98" text-anchor="middle" font-size="13.5" font-weight="700" fill="#57534e">${esc(bay.name)} · 槽距 ${bay.spanMm}mm</text>`;

    // 槽距尺寸线
    g += `<g pointer-events="none">
      <line x1="${bay.x}" y1="486" x2="${bay.x + spanPx}" y2="486" stroke="#a89d80" stroke-width="1.6"/>
      <line x1="${bay.x}" y1="480" x2="${bay.x}" y2="492" stroke="#a89d80" stroke-width="1.6"/>
      <line x1="${bay.x + spanPx}" y1="480" x2="${bay.x + spanPx}" y2="492" stroke="#a89d80" stroke-width="1.6"/>
      <text x="${midX}" y="508" text-anchor="middle" font-size="12" fill="#8a8171">相邻槽口 ${bay.spanMm}mm</text>
    </g>`;

    // 槽口（规定颜色 + 方向）
    bay.sockets.forEach((sock, i) => {
      const sx = bay.x + i * spanPx;
      g += `<g><title>${esc(bay.name)} 第${i + 1}槽：要求 ${E.colorName(sock.c)} ${E.dirGlyph(sock.d)}</title>
        <rect x="${sx - 16}" y="344" width="32" height="50" rx="9" fill="url(#socketGrad)" stroke="#26221b" stroke-width="1.5"/>
        <circle cx="${sx}" cy="360" r="8.5" fill="${E.colorHex(sock.c)}" stroke="rgba(255,255,255,.85)" stroke-width="1.6"/>
        ${arrowSVG(sx, 382, sock.d, 7, '#f3ead6', 2.6)}
      </g>`;
    });

    // 图层：预览 / 已装 / 试装。试装覆盖层只画在空空位上，避免与已装零件重影。
    const trialHere = !state.preview && !a && state.target && state.target.bayId === bay.id && v.trial;
    if (state.preview && state.preview.solution[bay.id]) {
      g += previewPartSVG(v, bay, state.preview.solution[bay.id], a);
    } else if (a) {
      g += committedPartSVG(v, bay, a);
    } else if (!trialHere) {
      // 空位虚线轮廓（试装候选会在同一位置绘制候选条，此时省略轮廓避免文字重叠）
      g += `<g pointer-events="none">
        <rect x="${bay.x - 16}" y="190" width="${spanPx + 32}" height="30" rx="15" fill="none" stroke="#c9bfa6" stroke-width="2" stroke-dasharray="6 6"/>
        <text x="${midX}" y="210" text-anchor="middle" font-size="12.5" fill="#b3a788">空位 · 待装</text>
      </g>`;
    }

    // 试装诊断覆盖层（仅目标空空位）
    if (trialHere) {
      g += trialOverlaySVG(v, bay, PX);
    }

    // 钉徽章：已装即显示（未钉为空心“钉”按钮）；建议预览中只保留原本已钉住的徽章
    if (a && (!state.preview || a.pinned)) {
      const pinned = !!a.pinned;
      const pcx = bay.x + spanPx + 30;
      const pcy = 140;
      g += `<g class="pin-badge" data-pin-toggle="${bay.id}" data-bay="${bay.id}" role="button" tabindex="0"
          aria-label="${pinned ? '取消钉住' : '钉住'} ${esc(bay.name)} 的零件">
        <title>${pinned ? '取消钉住' : '钉住（建议方案不得挪动）'}</title>
        <circle class="pin-circle" cx="${pcx}" cy="${pcy}" r="15"
          fill="${pinned ? '#b91c1c' : '#fffdf7'}" stroke="${pinned ? '#7f1d1d' : '#b91c1c'}" stroke-width="2.2"/>
        <text x="${pcx}" y="${pcy + 4.5}" text-anchor="middle" font-size="13" font-weight="800"
          fill="${pinned ? '#fff' : '#b91c1c'}">钉</text>
      </g>`;
    }

    // 冲突闪烁描边 + 标签
    if (conflict) {
      const culprit = v.pin.culpritPins.find((p) => p.bayId === bay.id);
      const label = culprit ? `钉住冲突 · ${E.getPart(ds, culprit.partId).name}@${bay.label}` : '约束冲突';
      g += `<rect class="conflict-pulse" x="${zoneX}" y="118" width="${zoneW}" height="360" rx="18"
        fill="none" stroke="#dc2626" stroke-width="3.5" stroke-dasharray="12 8" pointer-events="none"/>`;
      g += `<g pointer-events="none">
        <rect x="${zoneX + 10}" y="126" width="${label.length * 12.5 + 18}" height="22" rx="11" fill="#b91c1c"/>
        <text x="${zoneX + 19}" y="141.5" font-size="12" font-weight="700" fill="#fff">${esc(label)}</text>
      </g>`;
    } else if (warn) {
      const strand = v.trial.analysis && v.trial.analysis.strands[0];
      const label = strand ? `会堵住 ${strand.partName}` : '此选择会堵路';
      g += `<rect class="conflict-pulse" x="${zoneX}" y="118" width="${zoneW}" height="360" rx="18"
        fill="none" stroke="#d97706" stroke-width="3" stroke-dasharray="12 8" pointer-events="none"/>`;
      g += `<g pointer-events="none">
        <rect x="${zoneX + 10}" y="126" width="${label.length * 12.5 + 18}" height="22" rx="11" fill="#b45309"/>
        <text x="${zoneX + 19}" y="141.5" font-size="12" font-weight="700" fill="#fff">${esc(label)}</text>
      </g>`;
    }

    g += `</g>`;
    return g;
  }

  /** 已装入零件的实心图 */
  function committedPartSVG(v, bay, a) {
    const ds = v.ds;
    const p = E.getPart(ds, a.partId);
    const ev = E.evaluatePlacement(ds, a.partId, bay.id, a.orientation || 'normal');
    const PX = ds.pxPerMm || E.PX_PER_MM;
    const spanPx = p.spanMm * PX;
    const midX = bay.x + spanPx / 2;
    let g = `<g class="part-group" data-select-part="${p.id}"><title>${p.name} 已装于 ${bay.name}（${E.oriName(a.orientation || 'normal')}），点击查看</title>`;

    // 卡接茎
    ev.portChecks.forEach((c, i) => {
      const sx = bay.x + i * spanPx;
      g += `<line x1="${sx}" y1="219" x2="${sx}" y2="344" stroke="${p.bodyDark}" stroke-width="7" stroke-linecap="round" opacity=".9"/>`;
    });
    // 主体条
    g += `<rect x="${bay.x - 18}" y="188" width="${spanPx + 36}" height="34" rx="17" fill="${p.body}" stroke="${p.bodyDark}" stroke-width="2"/>`;
    g += `<rect x="${bay.x - 10}" y="193" width="${spanPx + 20}" height="8" rx="4" fill="rgba(255,255,255,.22)"/>`;
    g += `<text x="${midX}" y="210.5" text-anchor="middle" font-size="17" font-weight="800" fill="#fff">${p.name}</text>`;

    // 两口节点（有效颜色/方向）
    ev.portChecks.forEach((c, i) => {
      const px = bay.x + i * spanPx;
      const pp = c.partPort;
      g += `<circle cx="${px}" cy="205" r="14" fill="${E.colorHex(pp.c)}" stroke="#fff" stroke-width="3"/>`;
      g += arrowSVG(px, 205, pp.d, 6.5, '#ffffff', 3);
    });

    if ((a.orientation || 'normal') === 'flipped') {
      g += `<g pointer-events="none">
        <rect x="${midX - 27}" y="158" width="54" height="20" rx="10" fill="#1d4ed8"/>
        <text x="${midX}" y="172.5" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff">翻面</text>
      </g>`;
    }
    g += `</g>`;
    return g;
  }

  /** 建议方案中的幽灵零件；钉住的零件按实心渲染（不会被挪动的视觉承诺） */
  function previewPartSVG(v, bay, solA, committedA) {
    const ds = v.ds;
    const p = E.getPart(ds, solA.partId);
    const pinnedSolid = !!(committedA && committedA.pinned && committedA.partId === solA.partId && (committedA.orientation || 'normal') === solA.orientation);
    const ev = E.evaluatePlacement(ds, solA.partId, bay.id, solA.orientation);
    const PX = ds.pxPerMm || E.PX_PER_MM;
    const spanPx = p.spanMm * PX;
    const midX = bay.x + spanPx / 2;

    if (pinnedSolid) return committedPartSVG(v, bay, committedA);

    let g = `<g class="part-group ghost-part"><title>建议方案：${p.name} → ${bay.name}（${E.oriName(solA.orientation)}）</title>`;
    ev.portChecks.forEach((c, i) => {
      const sx = bay.x + i * spanPx;
      g += `<line x1="${sx}" y1="219" x2="${sx}" y2="344" stroke="${p.body}" stroke-width="5" stroke-linecap="round" stroke-dasharray="6 6" opacity=".7"/>`;
    });
    g += `<rect x="${bay.x - 18}" y="188" width="${spanPx + 36}" height="34" rx="17"
      fill="${p.body}" fill-opacity=".14" stroke="${p.body}" stroke-width="2.5" stroke-dasharray="9 6"/>`;
    g += `<text x="${midX}" y="210.5" text-anchor="middle" font-size="17" font-weight="800" fill="${p.bodyDark}">${p.name}</text>`;
    ev.portChecks.forEach((c, i) => {
      const px = bay.x + i * spanPx; const pp = c.partPort;
      g += `<circle cx="${px}" cy="205" r="14" fill="${E.colorHex(pp.c)}" fill-opacity=".9" stroke="#fff" stroke-width="3"/>`;
      g += arrowSVG(px, 205, pp.d, 6.5, '#fff', 3);
    });
    const tagW = 64;
    g += `<g pointer-events="none">
      <rect x="${midX - tagW / 2}" y="158" width="${tagW}" height="20" rx="10" fill="#1d4ed8"/>
      <text x="${midX}" y="172.5" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff">建议</text>
    </g>`;
    g += `</g>`;
    return g;
  }

  /** 试装候选的覆盖层：真实口距落点、✓/✕ 状态环、间距差标注 */
  function trialOverlaySVG(v, bay, PX) {
    const ds = v.ds;
    const ev = v.trial.ev;
    const p = E.getPart(ds, state.selectedPartId);
    const ori = ev.orientation;
    const tSpanPx = p.spanMm * PX;
    const barCx = bay.x + tSpanPx / 2;
    const label = `试装 ${p.name}·${E.oriName(ori)}`;
    const pillW = label.length * 12.5 + 18;
    let g = `<g class="trial-pop">`;

    // 试装主体条（按零件真实口距绘制，可能与槽位错开）
    g += `<rect x="${bay.x - 18}" y="188" width="${tSpanPx + 36}" height="34" rx="17"
      fill="${p.body}" fill-opacity=".16" stroke="${p.body}" stroke-width="2.5" stroke-dasharray="9 6"/>`;
    g += `<text x="${barCx}" y="210.5" text-anchor="middle" font-size="17" font-weight="800" fill="${p.bodyDark}">${p.name}</text>`;
    g += `<g pointer-events="none">
      <rect x="${barCx - pillW / 2}" y="158" width="${pillW}" height="20" rx="10" fill="#1d4ed8"/>
      <text x="${barCx}" y="172.5" text-anchor="middle" font-size="11.5" font-weight="700" fill="#fff">${esc(label)}</text>
    </g>`;

    ev.portChecks.forEach((c, i) => {
      const px = c.landingX;                 // 零件口理论落点
      const sx = c.socketX;                  // 槽位实际位置
      const ok = c.specOk;
      // 下落虚线 + 落点菱形
      g += `<line x1="${px}" y1="219" x2="${px}" y2="330" stroke="#0369a1" stroke-width="3" stroke-dasharray="5 5" opacity=".65"/>`;
      g += `<path d="M${px} 324 L${px + 6} 332 L${px} 340 L${px - 6} 332 Z" fill="#fff" stroke="#0369a1" stroke-width="2"/>`;
      // 零件口节点（实际颜色/方向）
      const pp = c.partPort;
      g += `<circle cx="${px}" cy="205" r="14" fill="${E.colorHex(pp.c)}" stroke="#fff" stroke-width="3"/>`;
      g += arrowSVG(px, 205, pp.d, 6.5, '#fff', 3);
      // 槽口状态环 + ✓/✕ 徽章
      g += `<circle class="status-ring" cx="${sx}" cy="370" r="25" fill="none" stroke="${ok ? '#16a34a' : '#dc2626'}" stroke-width="3"/>`;
      g += `<circle cx="${sx + 17}" cy="333" r="11" fill="${ok ? '#16a34a' : '#dc2626'}" stroke="#fff" stroke-width="2"/>`;
      g += `<text x="${sx + 17}" y="337.5" text-anchor="middle" font-size="13" font-weight="900" fill="#fff">${ok ? '✓' : '✕'}</text>`;
    });

    // 间距差尺寸标注（第二口）
    const c1 = ev.portChecks[1];
    if (c1 && ev.spacing.deltaMm !== 0) {
      const px = c1.landingX, sx = c1.socketX;
      const x1 = Math.min(px, sx), x2 = Math.max(px, sx), mx = (px + sx) / 2;
      const d = ev.spacing.deltaMm;
      g += `<g pointer-events="none">
        <line x1="${px}" y1="416" x2="${px}" y2="540" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="4 4" opacity=".5"/>
        <line x1="${sx}" y1="416" x2="${sx}" y2="540" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="4 4" opacity=".5"/>
        <line x1="${x1}" y1="540" x2="${x2}" y2="540" stroke="#dc2626" stroke-width="2.6"/>
        <line x1="${x1}" y1="533" x2="${x1}" y2="547" stroke="#dc2626" stroke-width="2.6"/>
        <line x1="${x2}" y1="533" x2="${x2}" y2="547" stroke="#dc2626" stroke-width="2.6"/>
        <text x="${mx}" y="530" text-anchor="middle" font-size="13" font-weight="800" fill="#b91c1c">间距 Δ ${d > 0 ? '+' : ''}${d}mm</text>
      </g>`;
    }
    g += `</g>`;
    return g;
  }

  /* ---------------- 动作 ---------------- */

  function renderAll() {
    const v = buildView();
    renderPanel(v);
    renderLegend(v);
    renderSVG(v);
    renderActionBar();
    const sel = $('#scenario-select');
    if (sel && sel.value !== state.scenarioId) sel.value = state.scenarioId;
  }

  function selectPart(id) {
    const ds = curDs();
    const p = E.getPart(ds, id);
    if (!p) return;
    state.selectedPartId = id;
    state.preview = null;
    const pb = partBayId(ds, id);
    if (pb) {
      const a = state.board[pb];
      state.ori = a.orientation || 'normal';
      state.target = { bayId: pb, orientation: state.ori };
    } else {
      state.ori = 'normal';
      const cm = E.candidateMap(ds, id);
      if (cm.normal.length) state.target = { bayId: cm.normal[0].bayId, orientation: 'normal' };
      else if (cm.flipped.length) { state.ori = 'flipped'; state.target = { bayId: cm.flipped[0].bayId, orientation: 'flipped' }; }
      else state.target = null;
    }
    announce(`已选择零件 ${p.name}`);
  }

  function pickCandidate(bayId, ori) {
    state.preview = null;
    state.ori = ori || 'normal';
    state.target = { bayId, orientation: state.ori };
    renderAll();
    announce(`核对 ${E.getPart(curDs(), state.selectedPartId).name} 在 ${E.getBay(curDs(), bayId).name} 的${E.oriName(state.ori)}方向`);
    if (window.innerWidth < 1180) {
      document.getElementById('diagnostic-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function onBayClick(bayId) {
    const ds = curDs();
    state.preview = null;
    const pid = state.selectedPartId;
    const atCurrent = E.evaluatePlacement(ds, pid, bayId, state.ori);
    if (atCurrent.ok) {
      state.target = { bayId, orientation: state.ori };
    } else {
      const fits = E.fittingOrientations(ds, pid, bayId);
      if (fits.length) {
        state.ori = fits[0].orientation;
        state.target = { bayId, orientation: fits[0].orientation };
      } else {
        state.target = { bayId, orientation: state.ori };
      }
    }
    renderAll();
  }

  function installTarget() {
    const ds = curDs();
    if (!state.target) return;
    const { bayId, orientation } = state.target;
    const pid = state.selectedPartId;
    const ev = E.evaluatePlacement(ds, pid, bayId, orientation);
    if (!ev.ok) { toast('该组合两口未全部对上，不能装入'); return; }
    if (state.board[bayId]) { toast('这个空位已经有零件了'); return; }
    if (partBayId(ds, pid)) { toast('这片零件已经装在别的空位'); return; }
    state.board[bayId] = { partId: pid, orientation, pinned: false };
    state.preview = null;
    state.undoSnapshot = null;
    const p = E.getPart(ds, pid); const b = E.getBay(ds, bayId);

    // 装入后立即按“当前板全部已装”求解：若已无完整摆法（堵路选择），留在本片上，
    // 让用户直接钉住保留或取下改试；只有还能走通时才自动选中下一片未装零件。
    const fixedNow = {};
    ds.bays.forEach((bb) => {
      const aa = state.board[bb.id];
      if (aa) fixedNow[bb.id] = { partId: aa.partId, orientation: aa.orientation || 'normal' };
    });
    const stillSolvable = E.enumerateSolutions(ds, fixedNow, { limit: 1 }).solutions.length > 0;
    const next = ds.parts.find((pp) => !partBayId(ds, pp.id));
    if (stillSolvable && next) {
      toast(`已装入：${p.name} → ${b.name}（${E.oriName(orientation)}）`);
      announce(`${p.name} 已装入 ${b.name}`);
      selectPart(next.id);
    } else {
      state.selectedPartId = pid;
      state.ori = orientation;
      state.target = { bayId, orientation };
      toast(stillSolvable
        ? `已装入：${p.name} → ${b.name}，全部零件已就位`
        : `已装入：${p.name} → ${b.name}；但这个选择会堵住后续零件，可钉住保留或取下改试`);
      announce(`${p.name} 已装入 ${b.name}`);
    }
    renderAll();
  }

  function togglePin(bayId) {
    const a = state.board[bayId];
    if (!a) { toast('这个空位还没有零件，无法钉住'); return; }
    a.pinned = !a.pinned;
    const p = E.getPart(curDs(), a.partId); const b = E.getBay(curDs(), bayId);
    toast(a.pinned ? `已钉住 ${p.name}@${b.name}：自动建议不会挪动它` : `已取消 ${p.name}@${b.name} 的钉住`);
    announce(a.pinned ? `已钉住 ${p.name} 在 ${b.name}` : `已取消钉住 ${p.name}`);
    renderAll();
  }

  function removeAt(bayId) {
    const a = state.board[bayId];
    if (!a) return;
    if (a.pinned) { toast('该零件已钉住，请先取消钉住再取下'); return; }
    const p = E.getPart(curDs(), a.partId);
    state.board[bayId] = null;
    if (state.target && state.target.bayId === bayId) state.target = null;
    state.preview = null;
    toast(`已取下 ${p.name}`);
    renderAll();
  }

  function resetBoard() {
    state.board = emptyBoard(curDs());
    state.preview = null;
    state.undoSnapshot = null;
    state.selectedPartId = curDs().parts[0].id;
    state.ori = 'normal';
    state.target = { bayId: curDs().bays[0].id, orientation: 'normal' };
    renderAll();
    toast('已清空当前场景，回到初始摆法');
  }

  function switchScenario(id) {
    state.scenarioId = id;
    const ds = curDs();
    state.board = emptyBoard(ds);
    state.preview = null;
    state.undoSnapshot = null;
    state.selectedPartId = ds.parts[0].id;
    state.ori = 'normal';
    state.target = { bayId: ds.bays[0].id, orientation: 'normal' };
    renderAll();
    toast(`已切换场景：${ds.name}`);
  }

  function openSuggestion() {
    const v = buildView();
    if (!v.pin.feasible) {
      toast('当前钉住限制下没有完整摆法，请先看红色归因');
      return;
    }
    const sols = v.pin.solutions;
    const idxCurrent = sols.findIndex((sol) => E.sameArrangement(v.ds, state.board, sol));
    let pick;
    if (sols.length === 1) pick = 0;
    else pick = idxCurrent === -1 ? 0 : (idxCurrent + 1) % sols.length;
    state.preview = { solution: sols[pick], index: pick, total: sols.length, all: sols };
    renderAll();
    announce(`建议方案预览，第 ${pick + 1} 种，共 ${sols.length} 种`);
  }

  function showPreviewIndex(i) {
    const v = buildView();
    if (!v.pin.feasible || !v.pin.solutions.length) return;
    const sols = v.pin.solutions;
    const idx = ((i % sols.length) + sols.length) % sols.length;
    state.preview = { solution: sols[idx], index: idx, total: sols.length, all: sols };
    renderAll();
  }

  function cyclePreview(dir) {
    const p = state.preview;
    if (!p) return;
    const i = (p.index + dir + p.total) % p.total;
    state.preview = { ...p, index: i, solution: p.all[i] };
    renderAll();
  }

  function adoptPreview() {
    const p = state.preview;
    if (!p) return;
    const ds = curDs();
    // 安全校验：钉住的零件必须与预览一致，否则拒绝采纳
    for (const b of ds.bays) {
      const cur = state.board[b.id];
      const sol = p.solution[b.id];
      if (cur && cur.pinned) {
        if (!sol || sol.partId !== cur.partId || (sol.orientation || 'normal') !== (cur.orientation || 'normal')) {
          toast('预览与钉住约束冲突，已阻止采纳');
          return;
        }
      }
    }
    state.undoSnapshot = JSON.parse(JSON.stringify(state.board));
    const nb = emptyBoard(ds);
    ds.bays.forEach((b) => {
      const s = p.solution[b.id];
      if (s) {
        const wasPinned = !!(state.board[b.id] && state.board[b.id].pinned);
        nb[b.id] = { partId: s.partId, orientation: s.orientation || 'normal', pinned: wasPinned };
      }
    });
    state.board = nb;
    state.preview = null;
    state.target = null;
    renderAll();
    toast('已采用建议摆法；你手钉的零件保持不动');
    announce('已采用建议摆法');
  }

  function cancelPreview() {
    if (!state.preview) return;
    state.preview = null;
    renderAll();
    toast('已取消建议，回到之前的摆法');
    announce('已取消建议');
  }

  function undoAdopt() {
    if (!state.undoSnapshot) return;
    state.board = state.undoSnapshot;
    state.undoSnapshot = null;
    state.preview = null;
    renderAll();
    toast('已回到采用建议之前的摆法');
  }

  function exportMd() {
    const ds = curDs();
    const md = E.buildMarkdownReport(ds, state.board);
    download(`卡扣核对报告_${ds.id}_${E.fileStamp()}.md`, md, 'text/markdown;charset=utf-8');
    toast('Markdown 复核报告已导出');
  }
  function exportJson() {
    const ds = curDs();
    const data = E.buildJsonReport(ds, state.board);
    download(`卡扣核对数据_${ds.id}_${E.fileStamp()}.json`, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
    toast('JSON 核对数据已导出');
  }

  /* ---------------- 事件接线 ---------------- */

  document.addEventListener('click', (e) => {
    const node = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!node) return;
    const act = node.dataset.act;
    switch (act) {
      case 'select-part': selectPart(node.dataset.id); renderAll(); break;
      case 'set-ori':
        state.ori = node.dataset.ori;
        if (state.target) state.target = { bayId: state.target.bayId, orientation: state.ori };
        renderAll(); break;
      case 'pick-candidate': pickCandidate(node.dataset.bay, node.dataset.ori); break;
      case 'pick-demo': {
        state.selectedPartId = node.dataset.part;
        state.ori = node.dataset.ori || 'normal';
        state.target = { bayId: node.dataset.bay, orientation: state.ori };
        state.preview = null;
        renderAll();
        if (window.innerWidth < 1180) document.getElementById('diagnostic-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      }
      case 'install': installTarget(); break;
      case 'toggle-pin': togglePin(node.dataset.bay); break;
      case 'remove': removeAt(node.dataset.bay); break;
      case 'locate-bay': onBayClick(node.dataset.bay); break;
      case 'suggest': openSuggestion(); break;
      case 'preview-index': showPreviewIndex(Number(node.dataset.index)); break;
      case 'cycle-preview': cyclePreview(Number(node.dataset.dir || 1)); break;
      case 'adopt-preview': adoptPreview(); break;
      case 'cancel-preview': cancelPreview(); break;
      case 'undo-adopt': undoAdopt(); break;
      case 'dismiss-undo': state.undoSnapshot = null; renderAll(); break;
      case 'reset': resetBoard(); break;
      case 'export-md': exportMd(); break;
      case 'export-json': exportJson(); break;
      default: break;
    }
  });

  const svg = $('#rack-svg');
  svg.addEventListener('click', (e) => {
    const pinEl = e.target.closest ? e.target.closest('[data-pin-toggle]') : null;
    if (pinEl) { togglePin(pinEl.getAttribute('data-bay')); return; }
    const partEl = e.target.closest ? e.target.closest('[data-select-part]') : null;
    if (partEl) { selectPart(partEl.getAttribute('data-select-part')); renderAll(); return; }
    const bayEl = e.target.closest ? e.target.closest('[data-bay]') : null;
    if (bayEl) onBayClick(bayEl.getAttribute('data-bay'));
  });
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const g = e.target.closest ? e.target.closest('[data-bay]') : null;
      if (g && !e.target.closest('[data-pin-toggle]')) { e.preventDefault(); onBayClick(g.getAttribute('data-bay')); }
    }
  });

  $('#scenario-select').addEventListener('change', (e) => switchScenario(e.target.value));

  /* ---------------- 初始化 ---------------- */
  renderAll();
})();
