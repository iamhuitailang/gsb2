/* 树冠修剪小样 —— 界面与交互层（依赖 model.js 的 TreeModel） */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STORAGE_KEY = 'pruning-demo-state-v1';
  const UNIT = 52; // 每个长度单位对应的世界坐标像素
  const SNAP = 0.05; // 比例吸附步长
  const JUNCTION_EPS = 0.02; // 与接入点比例差在此范围内视为交点

  /* ================= 状态 ================= */
  const defaultState = () => ({
    tree: TreeModel.createDemoTree(),
    activePlan: 'A',
    plans: {
      A: { commits: [], cuts: [] }, // commits: Cut[][]（每次提交一批）
      B: { commits: [], cuts: [] },
    },
    draft: [], // 尚未提交的剪口
    selectedBranchId: null,
    selectedCutId: null,
    view: { scale: 1, tx: 0, ty: 0 },
    detailRatio: null,
  });

  let state = loadState() || defaultState();

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s.tree || !s.tree.branches || !s.plans) return null;
      return Object.assign(defaultState(), s);
    } catch {
      return null;
    }
  }
  let saveQueued = false;
  function save() {
    if (saveQueued) return;
    saveQueued = true;
    setTimeout(() => {
      saveQueued = false;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        /* 存储不可用时静默降级 */
      }
    }, 120);
  }

  /* ================= 小工具 ================= */
  const $ = (sel) => document.querySelector(sel);
  function svgEl(name, attrs) {
    const el = document.createElementNS(SVG_NS, name);
    if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }
  function branchById(id) {
    return state.tree.branches[id];
  }
  function allTags() {
    return Object.values(state.tree.branches).flatMap((b) =>
      b.tags.map((t) => ({ tag: t, branch: b }))
    );
  }
  function childrenOf(branchId) {
    return Object.values(state.tree.branches)
      .filter((b) => b.parentId === branchId)
      .sort((a, b) => a.attachRatio - b.attachRatio);
  }
  function snapRatio(r) {
    return Math.round(Math.min(1, Math.max(0, r)) / SNAP) * SNAP;
  }
  function fmt(r) {
    return String(Math.round(r * 1000) / 1000);
  }
  function posText(branch, ratio) {
    return `比例 ${fmt(ratio)}（离根 ${fmt(ratio * branch.length)} / 全长 ${branch.length}）`;
  }
  function planData(key) {
    return state.plans[key];
  }
  function junctionChildren(branch, ratio) {
    return childrenOf(branch.id).filter((c) => Math.abs(c.attachRatio - ratio) <= JUNCTION_EPS);
  }
  function planEvaluation(key) {
    return TreeModel.evaluate(state.tree, planData(key).cuts);
  }
  function activeEvaluation() {
    const plan = planData(state.activePlan);
    return TreeModel.evaluate(state.tree, plan.cuts.concat(state.draft));
  }
  function cutById(id) {
    for (const c of state.draft) if (c.id === id) return { cut: c, where: 'draft' };
    for (const key of ['A', 'B']) {
      for (const c of planData(key).cuts) if (c.id === id) return { cut: c, where: key };
    }
    return null;
  }
  function findTag(tagId) {
    for (const b of Object.values(state.tree.branches)) {
      const t = b.tags.find((x) => x.id === tagId);
      if (t) return { tag: t, branch: b };
    }
    return null;
  }

  /* ================= 树几何布局 ================= */
  function pointOn(g, ratio) {
    return {
      x: g.start.x + (g.end.x - g.start.x) * ratio,
      y: g.start.y + (g.end.y - g.start.y) * ratio,
    };
  }

  function layoutTree() {
    const geom = new Map();
    const depthOf = new Map();
    (function measureDepth(id, d) {
      depthOf.set(id, d);
      for (const ch of childrenOf(id)) measureDepth(ch.id, d + 1);
    })(state.tree.rootId, 0);

    function place(branch, start, angleDeg) {
      const lenPx = branch.length * UNIT;
      const ang = (angleDeg * Math.PI) / 180;
      const end = {
        x: start.x + Math.cos(ang) * lenPx,
        y: start.y + Math.sin(ang) * lenPx,
      };
      const childAngles = childrenOf(branch.id).map((ch, i) => {
        const side = i % 2 === 0 ? -1 : 1;
        return { child: ch, relAngle: side * (26 + Math.min(i, 2) * 8) };
      });
      geom.set(branch.id, { branch, start: { ...start }, end, angle: ang, depth: depthOf.get(branch.id), childAngles });
      childAngles.forEach(({ child, relAngle }) => {
        place(child, pointOn(geom.get(branch.id), child.attachRatio), angleDeg + relAngle);
      });
    }

    place(branchById(state.tree.rootId), { x: 0, y: 0 }, 0);

    const pts = [...geom.values()].flatMap((g) => [g.start, g.end]);
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const pad = 70;
    const world = {
      minX: minX - pad,
      minY: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    };
    return { geom, world };
  }
  let layout = layoutTree();
  function relayout() {
    layout = layoutTree();
  }

  /* ================= 视图变换 ================= */
  const svg = $('#treeSvg');
  const svgWrap = $('#svgWrap');
  let rootG = null;

  function clientToWorld(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    const { scale, tx, ty } = state.view;
    return { x: (clientX - rect.left - tx) / scale, y: (clientY - rect.top - ty) / scale };
  }
  function applyView() {
    if (!rootG) return;
    const { scale, tx, ty } = state.view;
    rootG.setAttribute('transform', `translate(${tx} ${ty}) scale(${scale})`);
    $('#zoomReadout').textContent = Math.round(scale * 100) + '%';
  }
  function fitView() {
    const rect = svgWrap.getBoundingClientRect();
    const { world } = layout;
    const scale = Math.min(rect.width / world.width, rect.height / world.height) * 0.98;
    state.view = {
      scale,
      tx: (rect.width - world.width * scale) / 2 - world.minX * scale,
      ty: (rect.height - world.height * scale) / 2 - world.minY * scale,
    };
    applyView();
  }
  function zoomAt(clientX, clientY, factor) {
    const before = clientToWorld(clientX, clientY);
    const next = Math.min(4, Math.max(0.25, state.view.scale * factor));
    const rect = svg.getBoundingClientRect();
    state.view.scale = next;
    state.view.tx = clientX - rect.left - before.x * next;
    state.view.ty = clientY - rect.top - before.y * next;
    applyView();
  }
  function hitTest(worldPt) {
    let best = null;
    for (const g of layout.geom.values()) {
      const vx = g.end.x - g.start.x;
      const vy = g.end.y - g.start.y;
      const len2 = vx * vx + vy * vy;
      let t = ((worldPt.x - g.start.x) * vx + (worldPt.y - g.start.y) * vy) / len2;
      t = Math.min(1, Math.max(0, t));
      const px = g.start.x + vx * t;
      const py = g.start.y + vy * t;
      const d = Math.hypot(worldPt.x - px, worldPt.y - py);
      if (!best || d < best.d) best = { branchId: g.branch.id, ratio: t, d };
    }
    return best && best.d < 26 / state.view.scale ? best : null;
  }

  /* ================= 业务操作 ================= */
  function resetAll(tree) {
    state.tree = tree || TreeModel.createDemoTree();
    state.plans = { A: { commits: [], cuts: [] }, B: { commits: [], cuts: [] } };
    state.draft = [];
    state.selectedBranchId = null;
    state.selectedCutId = null;
    state.detailRatio = null;
    relayout();
    fitView();
    renderAll();
    save();
  }

  function addDraftCut(branchId, ratio, junction) {
    const cut = TreeModel.makeCut({ branchId, ratio, junction: junction || {} });
    state.draft.push(cut);
    state.selectedCutId = cut.id;
    return cut;
  }

  function removeCutAnywhere(cutId) {
    state.draft = state.draft.filter((c) => c.id !== cutId);
    for (const key of ['A', 'B']) {
      const p = planData(key);
      if (p.cuts.some((c) => c.id === cutId)) {
        p.cuts = p.cuts.filter((c) => c.id !== cutId);
        // 同步从最近一次包含它的提交批次里移除（保持撤销边界干净）
        for (let i = p.commits.length - 1; i >= 0; i--) {
          p.commits[i] = p.commits[i].filter((c) => c.id !== cutId);
          if (p.commits[i].length === 0) p.commits.splice(i, 1);
        }
      }
    }
    if (state.selectedCutId === cutId) state.selectedCutId = null;
  }

  /** 提交草稿：先做 blocked 预检，返回需要用户决策的剪口列表 */
  function draftProblems() {
    const plan = planData(state.activePlan);
    const problems = [];
    state.draft.forEach((cut) => {
      const r = TreeModel.inspectPlacement(state.tree, plan.cuts, cut.branchId, cut.ratio);
      if (r.state === 'blocked') {
        const b = branchById(cut.branchId);
        problems.push({
          cut,
          state: r.state,
          reason: r.reason,
          path: b ? TreeModel.branchPath(state.tree, b.id) : cut.branchId,
        });
      }
    });
    return problems;
  }

  function commitDraft(skipIds) {
    const plan = planData(state.activePlan);
    const batch = state.draft.filter((c) => !skipIds.has(c.id));
    if (batch.length === 0) {
      state.draft = [];
    } else {
      plan.commits.push(batch.map((c) => ({ ...c, junction: { ...c.junction } })));
      plan.cuts = plan.cuts.concat(batch.map((c) => ({ ...c, junction: { ...c.junction } })));
      state.draft = state.draft.filter((c) => skipIds.has(c.id));
    }
    state.selectedCutId = null;
    renderAll();
    save();
  }

  function undoLastCommit(key) {
    const plan = planData(key);
    const batch = plan.commits.pop();
    if (!batch) return;
    const ids = new Set(batch.map((c) => c.id));
    plan.cuts = plan.cuts.filter((c) => !ids.has(c.id));
    renderAll();
    save();
  }

  function addChildBranch() {
    const parent = branchById(state.selectedBranchId || state.tree.rootId);
    const used = childrenOf(parent.id).map((c) => c.attachRatio);
    let ratio = 0.5;
    while (used.some((r) => Math.abs(r - ratio) < JUNCTION_EPS) && ratio > 0.05) ratio -= 0.1;
    const n = Object.keys(state.tree.branches).length;
    const ch = TreeModel.makeBranch({
      label: `新枝 ${n}`,
      parentId: parent.id,
      attachRatio: snapRatio(ratio),
      length: 4,
      relAngle: (Object.keys(state.tree.branches).length % 2 === 0 ? -1 : 1) * 30,
    });
    state.tree.branches[ch.id] = ch;
    state.selectedBranchId = ch.id;
    relayout();
    fitView();
    renderAll();
    save();
  }

  function addTag() {
    const b = branchById(state.selectedBranchId || state.tree.rootId);
    const n = allTags().length + 1;
    const used = b.tags.map((t) => t.ratio);
    let ratio = 0.2;
    while (used.some((r) => Math.abs(r - ratio) < JUNCTION_EPS) && ratio < 0.9) ratio += 0.1;
    b.tags.push(TreeModel.makeTag({ label: `新挂牌 ${n}`, ratio: snapRatio(ratio) }));
    renderAll();
    save();
  }

  /* ================= 画布渲染 ================= */
  function renderTree() {
    svg.innerHTML = '';
    rootG = svgEl('g');
    svg.appendChild(rootG);

    const evalA = planEvaluation('A');
    const evalB = planEvaluation('B');
    const evalDraft = TreeModel.evaluate(
      state.tree,
      planData(state.activePlan).cuts.concat(state.draft)
    );
    const removedIds = new Set([...evalDraft.removedBranchIds]);

    // 枝条（先画去除态的红色底衬，再画正常段）
    for (const g of layout.geom.values()) {
      const removed = removedIds.has(g.branch.id);
      const line = svgEl('line', {
        x1: g.start.x, y1: g.start.y, x2: g.end.x, y2: g.end.y,
        class: 'branch-line' + (removed ? ' removed' : ''),
      });
      rootG.appendChild(line);

      // 保留段末端刻度（枝尖实际位置）
      if (!removed) {
        const ratio = evalDraft.remainingRatio.get(g.branch.id);
        if (ratio !== undefined && ratio < 1) {
          const p = pointOn(g, ratio);
          const nx = -(g.end.y - g.start.y);
          const ny = g.end.x - g.start.x;
          const nl = Math.hypot(nx, ny) || 1;
          rootG.appendChild(
            svgEl('line', {
              x1: p.x - (nx / nl) * 7, y1: p.y - (ny / nl) * 7,
              x2: p.x + (nx / nl) * 7, y2: p.y + (ny / nl) * 7,
              class: 'stub-tick',
            })
          );
        }
      }

      // 命中区（粗透明线，保证 24px+ 点击目标）
      const hit = svgEl('line', {
        x1: g.start.x, y1: g.start.y, x2: g.end.x, y2: g.end.y,
        class: 'branch-hit', tabindex: '0',
        'data-branch': g.branch.id,
        'data-label': g.branch.label,
      });
      hit.addEventListener('click', onCanvasClick);
      hit.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          state.selectedBranchId = g.branch.id;
          openDetail(g.branch.id);
          renderAll();
        }
      });
      bindTooltip(hit, () => {
        const b = g.branch;
        return { title: b.label || '枝条', lines: [`全长 ${b.length}`, `点击下剪或选中逐段查看`] };
      });
      rootG.appendChild(hit);

      // 交点（子枝接入点）小圆点
      for (const ch of childrenOf(g.branch.id)) {
        const p = pointOn(g, ch.attachRatio);
        rootG.appendChild(svgEl('circle', { cx: p.x, cy: p.y, r: 3.2, class: 'junction-dot' }));
      }

      // 枝条名称（枝尖旁）
      const label = svgEl('text', { x: g.end.x + 6, y: g.end.y + 3, class: 'branch-label' });
      label.textContent = g.branch.label;
      rootG.appendChild(label);
    }

    // 挂牌
    for (const g of layout.geom.values()) {
      for (const tag of g.branch.tags) {
        const p = pointOn(g, tag.ratio);
        const gone = evalDraft.removedTagIds.has(tag.id);
        const w = Math.max(30, tag.label.length * 11 + 10);
        const group = svgEl('g', { transform: `translate(${p.x - w / 2} ${p.y - 30})` });
        const rect = svgEl('rect', {
          width: w, height: 18, rx: 5, class: 'tag-rect' + (gone ? ' removed' : ''),
        });
        group.appendChild(rect);
        // 小挂绳
        group.appendChild(
          svgEl('line', { x1: w / 2, y1: 18, x2: w / 2, y2: 27, class: gone ? 'tag-rect removed' : 'tag-rect', 'stroke-width': 1.2 })
        );
        const txt = svgEl('text', { x: w / 2, y: 12.5, 'text-anchor': 'middle', class: 'tag-text' + (gone ? ' removed' : '') });
        txt.textContent = tag.label;
        group.appendChild(txt);
        bindTooltip(group, () => ({
          title: tag.label,
          lines: [
            `挂在「${g.branch.label}」`,
            posText(g.branch, tag.ratio),
            gone ? '当前预览：摘除' : '当前预览：保留',
          ],
        }));
        rootG.appendChild(group);
      }
    }

    // 剪口标记（两个方案 + 草稿，全部可见，靠形状/徽章区分）
    const allMarks = [];
    for (const key of ['A', 'B']) {
      const ev = key === 'A' ? evalA : evalB;
      planData(key).cuts.forEach((c) => {
        allMarks.push({ cut: c, where: key, st: ev.status.get(c.id)?.state || 'effective' });
      });
    }
    state.draft.forEach((c) => {
      allMarks.push({ cut: c, where: 'draft', st: evalDraft.status.get(c.id)?.state || 'effective' });
    });
    allMarks.forEach((m) => rootG.appendChild(renderCutMarker(m, evalA, evalB, evalDraft)));

    // 选中枝高亮
    if (state.selectedBranchId && layout.geom.has(state.selectedBranchId)) {
      const g = layout.geom.get(state.selectedBranchId);
      rootG.appendChild(
        svgEl('line', {
          x1: g.start.x, y1: g.start.y, x2: g.end.x, y2: g.end.y, class: 'selected-halo',
        })
      );
    }
    applyView();
  }

  function renderCutMarker(m, evalA, evalB, evalDraft) {
    const { cut, where, st } = m;
    const g = layout.geom.get(cut.branchId);
    if (!g) return svgEl('g');
    const p = pointOn(g, cut.ratio);
    const nx = -(g.end.y - g.start.y);
    const ny = g.end.x - g.start.x;
    const nl = Math.hypot(nx, ny) || 1;
    const ux = nx / nl;
    const uy = ny / nl;

    const group = svgEl('g', { class: 'cut-marker', 'data-cut': cut.id, tabindex: '0' });
    const cross = svgEl('g', { class: `cut-cross ${st}` });
    cross.appendChild(
      svgEl('line', { x1: p.x - ux * 8, y1: p.y - uy * 8, x2: p.x + ux * 8, y2: p.y + uy * 8 })
    );
    cross.appendChild(
      svgEl('line', { x1: p.x + ux * 8, y1: p.y + uy * 8, x2: p.x - ux * 8, y2: p.y - uy * 8 })
    );
    group.appendChild(cross);

    // 方案识别环：A 圆形、B 方形（形状不只靠颜色）
    const ringClass = where === 'draft' ? 'draft' : where.toLowerCase();
    if (where === 'B') {
      group.appendChild(
        svgEl('rect', {
          x: p.x - 13, y: p.y - 13, width: 26, height: 26, rx: 4,
          class: `cut-ring ${ringClass}`,
        })
      );
    } else {
      group.appendChild(svgEl('circle', { cx: p.x, cy: p.y, r: 13, class: `cut-ring ${ringClass}` }));
    }

    // 徽章文字：A / B / 草
    const badge = where === 'draft' ? '草' : where;
    const badgeTxt = svgEl('text', {
      x: p.x + 12, y: p.y - 11, 'text-anchor': 'middle', class: 'cut-badge-text',
    });
    badgeTxt.textContent = badge;
    group.appendChild(badgeTxt);

    if (state.selectedCutId === cut.id) {
      group.appendChild(svgEl('circle', { cx: p.x, cy: p.y, r: 18, class: 'selected-halo' }));
    }

    group.addEventListener('click', (e) => {
      e.stopPropagation();
      selectCut(cut.id);
    });
    group.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectCut(cut.id);
      }
    });
    const ev = where === 'A' ? evalA : where === 'B' ? evalB : evalDraft;
    bindTooltip(group, () => buildCutTooltip(cut, where, st, ev));
    return group;
  }

  function buildCutTooltip(cut, where, st, ev) {
    const b = branchById(cut.branchId);
    const whereLabel = where === 'draft' ? `草稿（将进方案${state.activePlan}）` : `方案 ${where}`;
    const stLabel = { effective: '生效', covered: '已被覆盖（不重复计数）', blocked: '已失效（枝已删除）' }[st];
    const effect = ev.effects.get(cut.id);
    const lines = [whereLabel, posText(b, cut.ratio), `状态：${stLabel}`];
    if (effect && effect.branchIds.length) {
      lines.push(`带走子枝 ${effect.branchIds.length} 条`);
    }
    if (effect && effect.tagIds.length) {
      lines.push(`摘除挂牌 ${effect.tagIds.length} 个`);
    }
    const junctions = junctionChildren(b, cut.ratio);
    if (junctions.length) {
      lines.push(
        '交点：' +
          junctions.map((c) => `${c.label}${cut.junction[c.id] ? '（保留）' : '（去除）'}`).join('、')
      );
    }
    return { title: '剪口', lines };
  }

  /* ================= 画布交互 ================= */
  function onCanvasClick(e) {
    const branchId = e.currentTarget.getAttribute('data-branch');
    const wp = clientToWorld(e.clientX, e.clientY);
    const hit = hitTest(wp);
    const ratio = snapRatio(hit && hit.branchId === branchId ? hit.ratio : 0.5);
    state.selectedBranchId = branchId;
    openDetail(branchId, ratio);
    placeOrSelectCut(branchId, ratio);
  }

  function placeOrSelectCut(branchId, ratio) {
    // 点到已有剪口附近则选中它，而不是新建
    const existing = findCutAt(branchId, ratio);
    if (existing) {
      selectCut(existing.cut.id);
      return;
    }
    const branch = branchById(branchId);
    const junctions = junctionChildren(branch, ratio);
    const cut = addDraftCut(branchId, ratio);
    if (junctions.length) openJunctionModal(cut, junctions);
    renderAll();
    save();
  }

  function findCutAt(branchId, ratio) {
    const all = state.draft
      .map((cut) => ({ cut }))
      .concat(['A', 'B'].flatMap((k) => planData(k).cuts.map((cut) => ({ cut }))));
    return all.find((m) => m.cut.branchId === branchId && Math.abs(m.cut.ratio - ratio) <= SNAP / 2);
  }

  function selectCut(cutId) {
    const found = cutById(cutId);
    if (!found) return;
    state.selectedCutId = cutId;
    state.selectedBranchId = found.cut.branchId;
    openDetail(found.cut.branchId, found.cut.ratio);
    renderAll();
  }

  /* ================= 交点浮层 ================= */
  let junctionCtx = null;
  function openJunctionModal(cut, junctions) {
    junctionCtx = { cut, junctions };
    $('#junctionDesc').textContent =
      `剪口 ${posText(branchById(cut.branchId), cut.ratio)} 与 ${junctions.length} 条子枝的接入点重合，逐条选择去留：`;
    const box = $('#junctionOptions');
    box.innerHTML = '';
    junctions.forEach((ch) => {
      const label = document.createElement('label');
      label.className = 'junction-opt';
      const checked = cut.junction[ch.id] === true;
      label.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''} data-child="${ch.id}" />
        <span><strong></strong><br /><span class="muted"></span></span>`;
      label.querySelector('strong').textContent = `保留交点子枝「${ch.label}」`;
      label.querySelector('.muted').textContent = `接入比例 ${fmt(ch.attachRatio)}，不勾选则随切口整枝去除`;
      box.appendChild(label);
    });
    $('#junctionModal').hidden = false;
  }
  function closeJunctionModal() {
    $('#junctionModal').hidden = true;
    junctionCtx = null;
  }

  /* ================= 提交受阻浮层 ================= */
  function openBlockedModal(problems) {
    const box = $('#blockedList');
    box.innerHTML = '';
    problems.forEach((p) => {
      const div = document.createElement('div');
      div.className = 'blocked-item';
      const cut = p.cut;
      const b = branchById(cut.branchId);
      div.innerHTML = `<div class="path"></div><div class="why"></div>`;
      div.querySelector('.path').textContent = `剪口位于：${p.path}`;
      div.querySelector('.why').textContent =
        p.reason === 'branch-removed'
          ? `该枝已被当前方案更早的剪口整枝删除（落点 ${posText(b, cut.ratio)}）。可跳过此剪口，或返回把落点改到仍保留的枝段上。`
          : '剪口引用的枝条在模型中已不存在。';
      box.appendChild(div);
    });
    $('#blockedModal').hidden = false;
  }

  /* ================= 预览面板 ================= */
  function renderPreview() {
    const body = $('#previewBody');
    body.innerHTML = '';
    const found = state.selectedCutId ? cutById(state.selectedCutId) : null;

    if (!found) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = '在画布或放大条上点枝条选择剪口位置；点已有剪口可修改落点与交点选择。';
      body.appendChild(p);
      return;
    }
    const { cut, where } = found;
    const b = branchById(cut.branchId);
    const ev = where === 'draft' ? activeEvaluation() : planEvaluation(where);
    const st = ev.status.get(cut.id);
    const effect = ev.effects.get(cut.id) || { branchIds: [], tagIds: [] };

    const rows = [
      ['所属枝', b.label],
      ['落点', posText(b, cut.ratio).replace('（', '（')],
      ['来源', where === 'draft' ? `草稿 · 将提交到方案 ${state.activePlan}` : `方案 ${where} 的已提交剪口`],
    ];
    rows.forEach(([k, v]) => {
      const row = document.createElement('div');
      row.className = 'preview-row';
      row.innerHTML = `<span class="k"></span><span class="v"></span>`;
      row.querySelector('.k').textContent = k;
      row.querySelector('.v').textContent = v;
      body.appendChild(row);
    });

    const chipRow = document.createElement('div');
    chipRow.className = 'preview-row';
    const chip = document.createElement('span');
    chip.className = 'chip chip-' + st.state;
    chip.textContent = { effective: '生效', covered: '被覆盖', blocked: '已失效' }[st.state];
    chipRow.appendChild(chip);
    const stDesc = document.createElement('span');
    stDesc.className = 'muted';
    stDesc.textContent =
      st.state === 'covered'
        ? '标记仍显示，但摘掉的挂牌不重复计算'
        : st.state === 'blocked'
          ? '所属枝已删除，提交前需跳过或改落点'
          : '切口处原枝保留 ' + fmt(cut.ratio * b.length) + ' / ' + b.length;
    chipRow.appendChild(stDesc);
    body.appendChild(chipRow);

    // 会被去掉的子枝
    const sec1 = document.createElement('div');
    sec1.className = 'preview-section';
    sec1.innerHTML = `<h3>将被去掉的子枝</h3>`;
    const ul1 = document.createElement('ul');
    ul1.className = 'preview-list';
    const removedBranches = effect.branchIds.map((id) => branchById(id)).filter(Boolean);
    if (!removedBranches.length) {
      const li = document.createElement('li');
      li.className = 'kept';
      li.textContent = '无子枝被整枝去除';
      ul1.appendChild(li);
    }
    removedBranches.forEach((rb) => {
      const li = document.createElement('li');
      li.className = 'gone';
      li.textContent = `${rb.label}（含其下全部子枝与挂牌）`;
      ul1.appendChild(li);
    });
    sec1.appendChild(ul1);
    body.appendChild(sec1);

    // 会被摘掉的挂牌
    const sec2 = document.createElement('div');
    sec2.className = 'preview-section';
    sec2.innerHTML = `<h3>将被摘掉的挂牌</h3>`;
    const ul2 = document.createElement('ul');
    ul2.className = 'preview-list';
    if (!effect.tagIds.length) {
      const li = document.createElement('li');
      li.className = 'kept';
      li.textContent = '本剪口不额外摘除挂牌';
      ul2.appendChild(li);
    }
    effect.tagIds.forEach((tid) => {
      const info = findTag(tid);
      if (!info) return;
      const li = document.createElement('li');
      li.className = 'gone';
      li.textContent = `${info.tag.label}（原在「${info.branch.label}」${posText(info.branch, info.tag.ratio).split('（')[1]}`;
      ul2.appendChild(li);
    });
    sec2.appendChild(ul2);
    body.appendChild(sec2);

    // 交点选择
    const junctions = junctionChildren(b, cut.ratio);
    if (junctions.length) {
      const sec3 = document.createElement('div');
      sec3.className = 'preview-section';
      sec3.innerHTML = `<h3>交点子枝选择</h3>`;
      const ul3 = document.createElement('ul');
      ul3.className = 'preview-list';
      junctions.forEach((ch) => {
        const li = document.createElement('li');
        const keep = cut.junction[ch.id] === true;
        li.className = keep ? 'kept' : 'gone';
        li.textContent = `${ch.label}：${keep ? '保留' : '去除'}`;
        ul3.appendChild(li);
      });
      sec3.appendChild(ul3);
      const btn = document.createElement('button');
      btn.className = 'btn btn-small';
      btn.style.marginTop = '6px';
      btn.textContent = '修改交点选择';
      btn.addEventListener('click', () => openJunctionModal(cut, junctions));
      sec3.appendChild(btn);
      body.appendChild(sec3);
    }

    // 剪口操作
    const ops = document.createElement('div');
    ops.className = 'preview-section';
    const moveLabel = document.createElement('h3');
    moveLabel.textContent = '修改落点（比例）';
    ops.appendChild(moveLabel);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = String(SNAP);
    input.value = String(cut.ratio);
    input.style.width = '100%';
    input.addEventListener('input', () => {
      cut.ratio = Number(input.value);
      state.detailRatio = cut.ratio;
      renderAll();
      save();
    });
    ops.appendChild(input);
    const del = document.createElement('button');
    del.className = 'btn btn-small';
    del.style.marginTop = '8px';
    del.textContent = '删除此剪口';
    del.addEventListener('click', () => {
      removeCutAnywhere(cut.id);
      renderAll();
      save();
    });
    ops.appendChild(del);
    body.appendChild(ops);
  }

  /* ================= 草稿列表 ================= */
  function renderDraftList() {
    const ul = $('#draftList');
    ul.innerHTML = '';
    $('#draftCount').textContent = `${state.draft.length} 个`;
    $('#commitBtn').disabled = state.draft.length === 0;
    $('#clearDraftBtn').disabled = state.draft.length === 0;

    const ev = activeEvaluation();
    if (!state.draft.length) {
      const li = document.createElement('div');
      li.className = 'muted';
      li.style.fontSize = '12.5px';
      li.textContent = `暂无草稿。在图上点枝条即可把剪口加入草稿（当前写入方案 ${state.activePlan}）。`;
      ul.appendChild(li);
      return;
    }
    state.draft.forEach((cut) => {
      const b = branchById(cut.branchId);
      const st = ev.status.get(cut.id);
      const item = document.createElement('div');
      item.className = 'cut-item' + (state.selectedCutId === cut.id ? ' selected' : '');
      item.innerHTML = `
        <div class="cut-line1">
          <span class="cut-plan-dot draft"></span>
          <span class="cut-where"></span>
          <span class="chip chip-${st.state}" style="margin-left:auto"></span>
        </div>
        <div class="cut-line2"></div>`;
      item.querySelector('.cut-where').textContent = `${b ? b.label : '未知枝'} · 比例 ${fmt(cut.ratio)}`;
      item.querySelector('.chip').textContent = { effective: '生效', covered: '覆盖', blocked: '失效' }[st.state];
      item.querySelector('.cut-line2').textContent =
        `离根 ${fmt(cut.ratio * (b ? b.length : 0))} · 点击选中后可在预览中改落点`;
      item.addEventListener('click', () => selectCut(cut.id));
      ul.appendChild(item);
    });
  }

  /* ================= 方案卡片 ================= */
  function renderPlanCard(key) {
    const ev = planEvaluation(key);
    const plan = planData(key);
    const prefix = '#plan' + key + '-';
    const card = $(prefix + 'card');
    card.classList.toggle('active', state.activePlan === key);

    // 统计
    const stats = $(prefix + 'stats');
    stats.innerHTML = '';
    const statDefs = [
      ['保留挂牌', ev.retainedTags.length],
      ['摘除挂牌', ev.removedTags.length],
      ['保留枝尖', ev.retainedTips.length],
      ['剪口数', plan.cuts.length],
    ];
    statDefs.forEach(([label, value]) => {
      const d = document.createElement('div');
      d.className = 'stat';
      d.innerHTML = `<div class="label"></div><div class="value"></div>`;
      d.querySelector('.label').textContent = label;
      d.querySelector('.value').textContent = String(value);
      stats.appendChild(d);
    });

    // 保留挂牌
    const tagUl = $(prefix + 'tags');
    tagUl.innerHTML = '';
    if (!ev.retainedTags.length) {
      tagUl.appendChild(emptyLi('无保留挂牌'));
    }
    ev.retainedTags.forEach((row) => {
      const b = branchById(row.branchId);
      const li = document.createElement('li');
      li.innerHTML = `<span class="tag-glyph"></span><span></span>`;
      li.querySelector('span:last-child').textContent =
        `${row.label} · ${b ? b.label : ''} @比例${fmt(row.ratio)}`;
      tagUl.appendChild(li);
    });

    // 保留枝尖
    const tipUl = $(prefix + 'tips');
    tipUl.innerHTML = '';
    if (!ev.retainedTips.length) {
      tipUl.appendChild(emptyLi('无保留枝段'));
    }
    ev.retainedTips.forEach((tip) => {
      const b = branchById(tip.branchId);
      const li = document.createElement('li');
      li.innerHTML = `<span></span><span class="tip-bar"><span class="tip-fill"></span></span><span class="tip-num"></span>`;
      li.querySelector('span:first-child').textContent = b ? b.label : tip.branchId;
      li.querySelector('.tip-fill').style.width = `${Math.round(tip.ratio * 100)}%`;
      li.querySelector('.tip-num').textContent =
        `剩 ${fmt(tip.remainingLength)} / ${tip.originalLength}`;
      tipUl.appendChild(li);
    });

    // 剪口记录（含覆盖/失效）
    const cutUl = $(prefix + 'cuts');
    cutUl.innerHTML = '';
    if (!plan.cuts.length) {
      cutUl.appendChild(emptyLi('尚未提交剪口'));
    }
    plan.cuts.forEach((cut) => {
      const b = branchById(cut.branchId);
      const st = ev.status.get(cut.id);
      const li = document.createElement('li');
      li.innerHTML = `<span class="cut-plan-dot ${key.toLowerCase()}"></span>
        <span class="cut-where"></span><span class="chip chip-${st.state}"></span>`;
      li.querySelector('.cut-where').textContent =
        `${b ? b.label : '未知枝'} · ${posText(b, cut.ratio).split('（')[1]?.replace('）', '') || fmt(cut.ratio)}`;
      li.querySelector('.chip').textContent = { effective: '生效', covered: '覆盖', blocked: '失效' }[st.state];
      li.style.cursor = 'pointer';
      li.addEventListener('click', () => selectCut(cut.id));
      cutUl.appendChild(li);
    });

    $(prefix + 'commits').textContent = plan.commits.length
      ? `已提交 ${plan.commits.length} 次，共 ${plan.cuts.length} 个剪口`
      : '未提交';
    $('#undo' + key).disabled = plan.commits.length === 0;
  }
  function emptyLi(text) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = text;
    return li;
  }

  /* ================= 逐段放大条 ================= */
  const detailStrip = $('#detailStrip');
  function openDetail(branchId, ratio) {
    state.selectedBranchId = branchId;
    if (ratio !== undefined) state.detailRatio = ratio;
    $('#detailCard').hidden = false;
    renderDetailStrip();
  }
  function renderDetailStrip() {
    const b = branchById(state.selectedBranchId);
    if (!b) return;
    $('#detailTitle').textContent = `逐段查看 · ${b.label}`;
    const childText = childrenOf(b.id)
      .map((c) => `${c.label}@${fmt(c.attachRatio)}`)
      .join('、');
    $('#detailMeta').textContent =
      `全长 ${b.length} · 挂牌 ${b.tags.map((t) => `${t.label}@${fmt(t.ratio)}`).join('、') || '无'}` +
      (childText ? ` · 子枝接入：${childText}` : '');

    detailStrip.innerHTML = '';
    const W = detailStrip.clientWidth || 800;
    const H = 120;
    detailStrip.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const margin = 46;
    const xOf = (ratio) => margin + ratio * (W - margin * 2);
    const y = 62;

    // 比例尺刻度（0 ~ 1，同时标绝对位置）
    for (let i = 0; i <= 10; i++) {
      const r = i / 10;
      const x = xOf(r);
      detailStrip.appendChild(svgEl('line', { x1: x, y1: y - 26, x2: x, y2: y + 26, class: 'ruler-line' }));
      const t1 = svgEl('text', { x, y: y + 44, 'text-anchor': 'middle', class: 'ruler-text' });
      t1.textContent = `${fmt(r)}`;
      detailStrip.appendChild(t1);
      const t2 = svgEl('text', { x, y: y - 34, 'text-anchor': 'middle', class: 'ruler-text' });
      t2.textContent = fmt(r * b.length);
      detailStrip.appendChild(t2);
    }

    // 枝条本体
    detailStrip.appendChild(
      svgEl('line', { x1: xOf(0), y1: y, x2: xOf(1), y2: y, class: 'branch-line' })
    );
    const hit = svgEl('line', {
      x1: xOf(0), y1: y, x2: xOf(1), y2: y, class: 'branch-hit',
    });
    detailStrip.appendChild(hit);

    // 子枝接入点
    childrenOf(b.id).forEach((ch) => {
      const x = xOf(ch.attachRatio);
      detailStrip.appendChild(svgEl('circle', { cx: x, cy: y, r: 4, class: 'junction-dot' }));
      const t = svgEl('text', { x, y: y - 12, 'text-anchor': 'middle', class: 'ruler-text' });
      t.textContent = ch.label;
      detailStrip.appendChild(t);
    });

    // 挂牌位置
    b.tags.forEach((tag) => {
      const x = xOf(tag.ratio);
      detailStrip.appendChild(
        svgEl('rect', { x: x - 5, y: y + 8, width: 10, height: 10, rx: 2, class: 'tag-rect' })
      );
    });

    // 已有剪口
    const allCuts = state.draft
      .map((cut) => ({ cut, where: 'draft' }))
      .concat(['A', 'B'].flatMap((k) => planData(k).cuts.map((cut) => ({ cut, where: k }))));
    allCuts
      .filter((m) => m.cut.branchId === b.id)
      .forEach((m) => {
        const x = xOf(m.cut.ratio);
        const ringClass = m.where === 'draft' ? 'draft' : m.where.toLowerCase();
        detailStrip.appendChild(
          svgEl('circle', { cx: x, cy: y, r: 9, class: `cut-ring ${ringClass}` })
        );
        const cross = svgEl('g', { class: 'cut-cross' });
        cross.appendChild(svgEl('line', { x1: x - 5, y1: y - 5, x2: x + 5, y2: y + 5 }));
        cross.appendChild(svgEl('line', { x1: x + 5, y1: y - 5, x2: x - 5, y2: y + 5 }));
        detailStrip.appendChild(cross);
      });

    // 当前指向线
    if (state.detailRatio !== null) {
      const x = xOf(state.detailRatio);
      detailStrip.appendChild(svgEl('line', { x1: x, y1: 10, x2: x, y2: H - 10, class: 'snap-line' }));
    }

    hit.addEventListener('click', (e) => {
      const rect = detailStrip.getBoundingClientRect();
      const ratio = snapRatio((e.clientX - rect.left - margin) / (W - margin * 2));
      state.detailRatio = ratio;
      placeOrSelectCut(b.id, ratio);
    });

    const r = state.detailRatio ?? 0.5;
    $('#detailReadout').innerHTML = '';
    [
      ['当前比例', fmt(r)],
      ['离根距离', `${fmt(r * b.length)} / ${b.length}`],
      ['吸附步长', `${SNAP * 100}%`],
    ].forEach(([k, v]) => {
      const span = document.createElement('span');
      span.innerHTML = `<span class="muted"></span> <strong></strong>`;
      span.querySelector('.muted').textContent = k;
      span.querySelector('strong').textContent = v;
      $('#detailReadout').appendChild(span);
    });
  }

  /* ================= 图例 ================= */
  function renderLegend() {
    const items = [
      { cls: 'legend-line', text: '保留枝条' },
      { cls: 'legend-line removed', text: '将被去除的枝条' },
      { cls: 'legend-mark', style: `border:1.5px solid var(--good);border-radius:3px;`, text: '挂牌（保留）' },
      { cls: 'legend-mark', style: `border:1.5px solid var(--critical);border-radius:3px;`, text: '挂牌（摘除）' },
      { cls: 'legend-mark', style: `border:2px solid var(--plan-a);border-radius:50%;`, text: '方案 A 剪口（圆环）' },
      { cls: 'legend-mark', style: `border:2px solid var(--plan-b);border-radius:3px;`, text: '方案 B 剪口（方框）' },
      { cls: 'legend-mark', style: `border:2px solid var(--ink-2);border-radius:50%;`, text: '草稿剪口' },
    ];
    const legend = $('#legend');
    legend.innerHTML = '';
    items.forEach((it) => {
      const span = document.createElement('span');
      span.className = 'legend-item';
      span.innerHTML = `<span class="legend-mark ${it.cls}" ${it.style ? `style="${it.style}"` : ''}></span><span></span>`;
      span.querySelector('span:last-child').textContent = it.text;
      legend.appendChild(span);
    });
  }

  /* ================= Tooltip ================= */
  const tooltip = $('#tooltip');
  function bindTooltip(el, builder) {
    const show = (x, y) => {
      const info = builder();
      tooltip.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = info.title;
      tooltip.appendChild(strong);
      info.lines.forEach((l) => {
        const s = document.createElement('div');
        s.className = 'tt-sub';
        s.textContent = l;
        tooltip.appendChild(s);
      });
      tooltip.hidden = false;
      const rect = tooltip.getBoundingClientRect();
      tooltip.style.left = Math.min(window.innerWidth - rect.width - 8, x + 14) + 'px';
      tooltip.style.top = Math.min(window.innerHeight - rect.height - 8, y + 14) + 'px';
    };
    el.addEventListener('mousemove', (e) => show(e.clientX, e.clientY));
    el.addEventListener('mouseleave', () => (tooltip.hidden = true));
    el.addEventListener('focus', () => {
      const r = el.getBoundingClientRect();
      show(r.left, r.top);
    });
    el.addEventListener('blur', () => (tooltip.hidden = true));
  }

  /* ================= 总渲染 ================= */
  function renderAll() {
    relayout();
    renderTree();
    renderPreview();
    renderDraftList();
    renderPlanCard('A');
    renderPlanCard('B');
    renderDetailStrip();
    renderLegend();
  }

  /* ================= 事件绑定 ================= */
  function bindEvents() {
    // 工具按钮（事件委托）
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      switch (action) {
        case 'load-demo':
          if (confirm('载入固定示例将清空当前全部剪口与编辑，确定？')) resetAll(TreeModel.createDemoTree());
          break;
        case 'load-multi':
          if (confirm('载入多层分枝示例将清空当前全部剪口与编辑，确定？')) resetAll(TreeModel.createMultiLevelTree());
          break;
        case 'add-branch':
          addChildBranch();
          break;
        case 'add-tag':
          addTag();
          break;
        case 'toggle-theme':
          toggleTheme();
          break;
        case 'zoom-in':
          zoomAt(svgWrap.getBoundingClientRect().left + svgWrap.clientWidth / 2, svgWrap.getBoundingClientRect().top + svgWrap.clientHeight / 2, 1.25);
          break;
        case 'zoom-out':
          zoomAt(svgWrap.getBoundingClientRect().left + svgWrap.clientWidth / 2, svgWrap.getBoundingClientRect().top + svgWrap.clientHeight / 2, 0.8);
          break;
        case 'zoom-reset':
          fitView();
          break;
        case 'cut-selected':
          if (state.selectedBranchId) placeOrSelectCut(state.selectedBranchId, state.detailRatio ?? 0.5);
          break;
        case 'commit': {
          const problems = draftProblems();
          if (problems.length) openBlockedModal(problems);
          else commitDraft(new Set());
          break;
        }
        case 'clear-draft':
          state.draft = [];
          state.selectedCutId = null;
          renderAll();
          save();
          break;
        case 'undo-a':
          undoLastCommit('A');
          break;
        case 'undo-b':
          undoLastCommit('B');
          break;
        case 'activate-a':
          state.activePlan = 'A';
          renderAll();
          save();
          break;
        case 'activate-b':
          state.activePlan = 'B';
          renderAll();
          save();
          break;
        case 'junction-confirm': {
          if (!junctionCtx) break;
          const { cut } = junctionCtx;
          $('#junctionOptions').querySelectorAll('input[data-child]').forEach((inp) => {
            if (inp.checked) cut.junction[inp.getAttribute('data-child')] = true;
            else delete cut.junction[inp.getAttribute('data-child')];
          });
          closeJunctionModal();
          renderAll();
          save();
          break;
        }
        case 'junction-cancel':
          closeJunctionModal();
          break;
        case 'commit-skip': {
          const problems = draftProblems();
          commitDraft(new Set(problems.map((p) => p.cut.id)));
          $('#blockedModal').hidden = true;
          break;
        }
        case 'commit-cancel':
          $('#blockedModal').hidden = true;
          break;
      }
    });

    // 滚轮缩放
    svgWrap.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.12 : 0.89);
      },
      { passive: false }
    );

    // 拖拽平移
    let pan = null;
    svgWrap.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.branch-hit, .cut-marker, .tag-rect, .junction-dot')) return;
      pan = { x: e.clientX, y: e.clientY, tx: state.view.tx, ty: state.view.ty };
      svgWrap.setPointerCapture(e.pointerId);
    });
    svgWrap.addEventListener('pointermove', (e) => {
      if (!pan) return;
      state.view.tx = pan.tx + (e.clientX - pan.x);
      state.view.ty = pan.ty + (e.clientY - pan.y);
      applyView();
    });
    const endPan = () => (pan = null);
    svgWrap.addEventListener('pointerup', endPan);
    svgWrap.addEventListener('pointercancel', endPan);

    window.addEventListener('resize', () => {
      renderDetailStrip();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        $('#junctionModal').hidden = true;
        $('#blockedModal').hidden = true;
      }
    });
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    $('#themeBtn').textContent = next === 'dark' ? '浅色' : '深色';
    try {
      localStorage.setItem('pruning-demo-theme', next);
    } catch {
      /* ignore */
    }
  }

  /* ================= 启动 ================= */
  function init() {
    const savedTheme = (() => {
      try {
        return localStorage.getItem('pruning-demo-theme');
      } catch {
        return null;
      }
    })();
    if (savedTheme) {
      document.documentElement.setAttribute('data-theme', savedTheme);
      $('#themeBtn').textContent = savedTheme === 'dark' ? '浅色' : '深色';
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      document.documentElement.setAttribute('data-theme', 'dark');
      $('#themeBtn').textContent = '浅色';
    }
    bindEvents();
    fitView();
    renderAll();
  }

  // svgWrap 初始需要有尺寸，等布局完成再启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
