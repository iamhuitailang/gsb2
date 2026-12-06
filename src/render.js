/* 布局渲染：树 -> DOM，负责分界拖拽、窗格拖放、窄宽折叠与阅读位置恢复。 */
window.Render = (function () {
  const MIN_PANE_PX = 240;      // 单个窗格舒适最小宽度，低于 2 倍则折叠
  const COLLAPSE_DEBOUNCE = 120;

  let workspace;
  let dragSourceLeafId = null; // HTML5 拖放中的源窗格
  // 渲染代号：每次 render 递增。程序化恢复滚动时登记元素与代号，
  // 元素第一次滚动事件若代号匹配则跳过回写并立即清除，之后用户滚动正常跟踪
  let renderSeq = 0;
  const restoreGuard = new WeakMap(); // element -> renderSeq
  let collapseTimer = null;

  function init(ws) {
    workspace = ws;
    const ro = new ResizeObserver(() => scheduleAutoCollapse());
    ro.observe(workspace);
    window.addEventListener("resize", scheduleAutoCollapse);
  }

  function scheduleAutoCollapse() {
    clearTimeout(collapseTimer);
    collapseTimer = setTimeout(autoCollapse, COLLAPSE_DEBOUNCE);
  }

  /* ---------- 窄宽折叠：只改 collapsed 标记，不动树结构 ---------- */
  function autoCollapse() {
    if (!State.state.root) return;
    let changed = false;

    // 收集全部 split（顺序无关：折叠态下内层 DOM 不存在，无法测宽，
    // 因此统一以工作区可用宽度作为预算，逐节点独立判定）
    const workspaceWidth = workspace.clientWidth;
    const splits = [];
    (function collect(n) {
      if (n.type === "split") {
        n.children.forEach(collect);
        splits.push(n);
      }
    })(State.state.root);

    for (const split of splits) {
      // 只对左右排列的分界做宽度折叠；上下排列由高度自然承载
      if (split.direction !== "row") continue;
      // 判据：当前可用宽度不足以让每个直接子树各占一个最小窗格
      const need = split.children.length * MIN_PANE_PX;
      const shouldCollapse = workspaceWidth < need;
      if (shouldCollapse && !split.collapsed) {
        split.collapsed = true;
        if (!split.activeTab) {
          split.activeTab = Tree.collectLeaves(split)[0]?.id || null;
        }
        changed = true;
      } else if (!shouldCollapse && split.collapsed) {
        split.collapsed = false; // 变宽后按原结构展开
        changed = true;
      }
    }
    if (changed) {
      render({ preserveCollapse: true });
      State.persist();
    }
  }

  /* ---------- 主渲染 ---------- */
  function render(opts = {}) {
    renderSeq++;
    const root = State.state.root;
    workspace.innerHTML = "";
    if (!root) {
      workspace.innerHTML = '<div class="empty-panes"><p>暂无窗格</p></div>';
      return;
    }
    workspace.appendChild(buildNode(root));
    restoreScrollPositions();
    updateUndoButton();
    // 折叠只由 ResizeObserver / 窗口 resize 驱动，避免拆分后立即误折叠
  }

  function buildNode(node) {
    if (node.type === "leaf") return buildPane(node);
    if (node.collapsed) return buildTabStack(node);
    return buildSplit(node);
  }

  function buildSplit(split) {
    const wrap = document.createElement("div");
    wrap.className = split.direction === "row" ? "split-row" : "split-col";
    wrap.dataset.splitId = split.id;

    split.children.forEach((child, idx) => {
      if (idx > 0) wrap.appendChild(buildSplitter(split));
      const childWrap = document.createElement("div");
      childWrap.className = "split-child";
      childWrap.style.flexGrow = idx === 0 ? split.ratio : 1 - split.ratio;
      childWrap.style.flexBasis = "0";
      childWrap.appendChild(buildNode(child));
      wrap.appendChild(childWrap);
    });
    return wrap;
  }

  function buildSplitter(split) {
    const bar = document.createElement("div");
    bar.className = "splitter";
    bar.dataset.splitterFor = split.id;
    bar.addEventListener("pointerdown", e => startResize(e, split, bar));
    return bar;
  }

  /* ---------- 分界拖拽调整大小 ---------- */
  function startResize(e, split, bar) {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("dragging");
    const container = bar.parentElement;
    const rect = container.getBoundingClientRect();
    const horizontal = split.direction === "row";

    function onMove(ev) {
      let ratio;
      if (horizontal) {
        ratio = (ev.clientX - rect.left) / rect.width;
      } else {
        ratio = (ev.clientY - rect.top) / rect.height;
      }
      ratio = Math.min(0.85, Math.max(0.15, ratio));
      split.ratio = ratio;
      const children = container.children;
      // children: child, splitter, child
      children[0].style.flexGrow = ratio;
      children[2].style.flexGrow = 1 - ratio;
    }
    function onUp() {
      bar.classList.remove("dragging");
      bar.releasePointerCapture(e.pointerId);
      bar.removeEventListener("pointermove", onMove);
      bar.removeEventListener("pointerup", onUp);
      State.persist();
    }
    bar.addEventListener("pointermove", onMove);
    bar.addEventListener("pointerup", onUp);
  }

  /* ---------- 折叠标签栈 ---------- */
  function buildTabStack(split) {
    const leaves = Tree.collectLeaves(split);
    if (!split.activeTab || !leaves.some(l => l.id === split.activeTab)) {
      split.activeTab = leaves[0]?.id || null;
    }
    const stack = document.createElement("div");
    stack.className = "tab-stack";
    stack.dataset.splitId = split.id;

    const tabBar = document.createElement("div");
    tabBar.className = "tab-bar";
    for (const leaf of leaves) {
      const mat = MATERIAL_MAP[leaf.materialId];
      const tab = document.createElement("div");
      tab.className = "tab-item" + (leaf.id === split.activeTab ? " active" : "");
      tab.dataset.leafId = leaf.id;
      tab.innerHTML = `<span class="tab-dot" style="background:${mat ? mat.color : "#999"}"></span>${escapeHtml(mat ? mat.short : "未知材料")}`;
      tab.addEventListener("click", () => {
        split.activeTab = leaf.id;
        State.state.selectedLeafId = leaf.id;
        State.persist();
        render({ preserveCollapse: true });
      });
      tabBar.appendChild(tab);
    }
    stack.appendChild(tabBar);

    const active = leaves.find(l => l.id === split.activeTab);
    if (active) stack.appendChild(buildPane(active));
    return stack;
  }

  /* ---------- 窗格 ---------- */
  function buildPane(leaf) {
    const mat = MATERIAL_MAP[leaf.materialId];
    const pane = document.createElement("section");
    pane.className = "pane" + (leaf.id === State.state.selectedLeafId ? " selected" : "");
    pane.dataset.leafId = leaf.id;

    // 头部
    const head = document.createElement("div");
    head.className = "pane-head";

    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.textContent = "⠿";
    handle.draggable = true;
    handle.title = "拖动以把此窗格移到另一侧";
    handle.addEventListener("dragstart", e => {
      dragSourceLeafId = leaf.id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", leaf.id);
    });
    handle.addEventListener("dragend", () => clearDropIndicators());
    head.appendChild(handle);

    const dot = document.createElement("span");
    dot.className = "tab-dot";
    dot.style.background = mat ? mat.color : "#999";
    head.appendChild(dot);

    const title = document.createElement("span");
    title.className = "pane-title";
    title.textContent = mat ? mat.title : "未知材料";
    head.appendChild(title);

    const actions = document.createElement("span");
    actions.className = "pane-actions";

    // 材料切换
    const select = document.createElement("select");
    select.title = "切换材料";
    select.dataset.action = "switch-material";
    for (const m of MATERIALS) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.short;
      if (m.id === leaf.materialId) opt.selected = true;
      select.appendChild(opt);
    }
    actions.appendChild(select);

    // 小节跳转
    if (mat) {
      const secSelect = document.createElement("select");
      secSelect.title = "跳转到小节";
      secSelect.dataset.action = "jump-section";
      const ph = document.createElement("option");
      ph.value = "";
      ph.textContent = "小节…";
      secSelect.appendChild(ph);
      for (const sec of mat.sections) {
        const opt = document.createElement("option");
        opt.value = sec.id;
        opt.textContent = sec.title;
        if (sec.id === leaf.sectionId) opt.selected = true;
        secSelect.appendChild(opt);
      }
      actions.appendChild(secSelect);
    }

    const mergeBtn = document.createElement("button");
    mergeBtn.className = "icon-btn";
    mergeBtn.textContent = "⇆";
    mergeBtn.title = "合并此窗格所在分界";
    mergeBtn.dataset.action = "merge";
    actions.appendChild(mergeBtn);

    head.appendChild(actions);
    pane.appendChild(head);

    // 文档区
    const doc = document.createElement("div");
    doc.className = "doc-scroll";
    doc.dataset.leafId = leaf.id;
    if (mat) {
      const meta = document.createElement("div");
      meta.className = "doc-meta";
      meta.textContent = `共 ${mat.sections.length} 个小节 · 章节编号与其他材料对齐`;
      doc.appendChild(meta);
      doc.appendChild(buildDocBody(mat, leaf));
    } else {
      doc.innerHTML = '<p class="empty-hint">材料不存在，可能来自已失效的预设。</p>';
    }

    doc.addEventListener("scroll", () => onPaneScroll(leaf, doc), { passive: true });
    pane.appendChild(doc);

    // 点击选中
    pane.addEventListener("pointerdown", () => App.selectLeaf(leaf.id));
    bindDropTargets(pane, leaf);

    return pane;
  }

  function buildDocBody(mat, leaf) {
    const frag = document.createDocumentFragment();
    const h1 = document.createElement("h1");
    h1.textContent = mat.title;
    frag.appendChild(h1);
    for (const sec of mat.sections) {
      const h2 = document.createElement("h2");
      h2.id = `leaf-${leaf.id}-${sec.id}`;
      h2.dataset.sectionId = sec.id;
      h2.innerHTML = `${escapeHtml(sec.title)}<span class="section-anchor">${sec.id.replace("s-", "#")}</span>`;
      frag.appendChild(h2);
      for (const p of sec.paras) {
        const para = document.createElement("p");
        para.textContent = p;
        frag.appendChild(para);
      }
    }
    return frag;
  }

  /* ---------- 滚动：保存位置、当前小节、跟随联动 ---------- */
  let scrollPersistTimer = null;
  function onPaneScroll(leaf, docEl) {
    // 仅跳过「本次渲染恢复滚动」引发的第一次事件，消费后立即失效
    if (restoreGuard.has(docEl) && restoreGuard.get(docEl) === renderSeq) {
      restoreGuard.delete(docEl);
      return;
    }
    leaf.scrollTop = docEl.scrollTop;
    leaf.sectionId = detectCurrentSection(docEl);

    clearTimeout(scrollPersistTimer);
    scrollPersistTimer = setTimeout(() => State.persist(), 250);

    if (State.state.scrollLock) {
      ScrollSync.follow(leaf.id, leaf.sectionId);
    }
  }

  function detectCurrentSection(docEl) {
    const headings = docEl.querySelectorAll("h2[data-section-id]");
    let current = null;
    const anchorLine = 80;
    for (const h of headings) {
      if (h.offsetTop - docEl.offsetTop <= docEl.scrollTop + anchorLine) {
        current = h.dataset.sectionId;
      } else break;
    }
    return current || (headings[0] && headings[0].dataset.sectionId) || null;
  }

  function restoreScrollPositions() {
    // 双 rAF：等浏览器完成布局后再赋值，避免可滚动高度尚未生效
    const seq = renderSeq;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (seq !== renderSeq) return; // 期间又发生了重渲染，交给新一轮恢复
      for (const leaf of Tree.collectLeaves(State.state.root)) {
        const docEl = workspace.querySelector(`.doc-scroll[data-leaf-id="${leaf.id}"]`);
        if (docEl && typeof leaf.scrollTop === "number" && leaf.scrollTop > 0) {
          restoreGuard.set(docEl, seq);
          docEl.scrollTop = leaf.scrollTop;
        }
      }
      if (State.state.scrollLock) ScrollSync.refreshBreakpointMarks();
    }));
  }

  function programScroll(leafId, sectionId) {
    const docEl = workspace.querySelector(`.doc-scroll[data-leaf-id="${leafId}"]`);
    if (!docEl) return;
    const target = docEl.querySelector(`h2[data-section-id="${sectionId}"]`);
    if (!target) return;
    const targetTop = Math.max(0, target.offsetTop - docEl.offsetTop - 12);
    // 跟随滚动用瞬时定位，保证模型值与 DOM 值立即一致；小节跳转仍可平滑
    restoreGuard.set(docEl, renderSeq);
    docEl.scrollTop = targetTop;
    const leaf = Tree.findNode(State.state.root, leafId);
    if (leaf) {
      leaf.sectionId = sectionId;
      leaf.scrollTop = targetTop;
    }
  }

  /* ---------- 窗格拖放交换位置 ---------- */
  function bindDropTargets(pane, leaf) {
    pane.addEventListener("dragover", e => {
      if (!dragSourceLeafId || dragSourceLeafId === leaf.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const side = computeDropSide(e, pane);
      clearDropIndicators();
      pane.classList.add(`drag-over-${side}`);
      pane.dataset.dropSide = side;
    });
    pane.addEventListener("dragleave", () => clearDropIndicators());
    pane.addEventListener("drop", e => {
      e.preventDefault();
      const side = pane.dataset.dropSide || computeDropSide(e, pane);
      const sourceId = dragSourceLeafId;
      clearDropIndicators();
      dragSourceLeafId = null;
      if (sourceId && sourceId !== leaf.id) {
        App.movePane(sourceId, leaf.id, side);
      }
    });
  }

  function computeDropSide(e, pane) {
    const r = pane.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0.25) return "left";
    if (x > 0.75) return "right";
    return y < 0.5 ? "top" : "bottom";
  }

  function clearDropIndicators() {
    workspace.querySelectorAll(".pane[class*='drag-over']").forEach(p => {
      p.classList.remove("drag-over-left", "drag-over-right", "drag-over-top", "drag-over-bottom");
      delete p.dataset.dropSide;
    });
  }

  /* ---------- 工具 ---------- */
  function updateUndoButton() {
    const btn = document.getElementById("btn-undo");
    if (btn) btn.disabled = !State.canUndo();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function getWorkspace() { return workspace; }

  return {
    init,
    render,
    programScroll,
    scheduleAutoCollapse,
    getWorkspace,
    MIN_PANE_PX
  };
})();
