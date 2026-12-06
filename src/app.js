/* 应用控制器：把工具栏、对话框、键盘与树模型/渲染串联起来。 */
window.App = (function () {
  let mergeTargetSplitId = null;

  function init() {
    State.init();
    Render.init(document.getElementById("workspace"));
    bindWorkspaceEvents();
    Render.render();
    syncLockCheckbox();
    bindToolbar();
    bindModals();
    bindKeyboard();
    renderClosedPanel();
  }

  /* ---------- 选择窗格 ---------- */
  function selectLeaf(leafId) {
    if (State.state.selectedLeafId === leafId) return;
    State.state.selectedLeafId = leafId;
    document.querySelectorAll(".pane.selected").forEach(p => p.classList.remove("selected"));
    const pane = document.querySelector(`.pane[data-leaf-id="${leafId}"]`);
    if (pane) pane.classList.add("selected");
    State.persist();
    if (State.state.scrollLock) ScrollSync.refreshBreakpointMarks();
  }

  /* ---------- 拆分 ---------- */
  function splitSelected(direction) {
    const leafId = requireSelectedLeaf();
    if (!leafId) return;
    State.pushHistory();
    State.state.root = Tree.splitLeaf(State.state.root, leafId, direction);
    const leaves = Tree.collectLeaves(State.state.root);
    State.state.selectedLeafId = leaves[leaves.length - 1].id;
    afterStructureChange();
  }

  /* ---------- 合并 ---------- */
  function startMerge(leafId) {
    leafId = leafId || requireSelectedLeaf();
    if (!leafId) return;
    const loc = Tree.findParent(State.state.root, leafId);
    if (!loc || !loc.parent) {
      toast("当前只有一个窗格，没有可合并的分界。", "warn");
      return;
    }
    const split = loc.parent;
    mergeTargetSplitId = split.id;
    const options = document.getElementById("merge-options");
    options.innerHTML = "";
    split.children.forEach((child, idx) => {
      const leaves = Tree.collectLeaves(child);
      const matNames = leaves
        .map(l => (MATERIAL_MAP[l.materialId] ? MATERIAL_MAP[l.materialId].short : "未知材料"))
        .join("、");
      const btn = document.createElement("button");
      btn.className = "merge-option";
      btn.innerHTML = `<strong>保留第 ${idx + 1} 侧（${split.direction === "row" ? (idx === 0 ? "左" : "右") : idx === 0 ? "上" : "下"}）</strong>
        <small>包含 ${leaves.length} 个窗格：${escapeHtml(matNames)}。另一侧材料将进入回收，可恢复。</small>`;
      btn.addEventListener("click", () => confirmMerge(idx));
      options.appendChild(btn);
    });
    document.getElementById("merge-modal").classList.remove("hidden");
  }

  function confirmMerge(keepIndex) {
    if (!mergeTargetSplitId) return;
    State.pushHistory();
    const result = Tree.mergeSplit(State.state.root, mergeTargetSplitId, keepIndex);
    State.state.root = result.root;
    if (result.stashed.length) State.stashLeaves(result.stashed);
    closeMergeModal();
    const leaves = Tree.collectLeaves(State.state.root);
    if (!leaves.some(l => l.id === State.state.selectedLeafId)) {
      State.state.selectedLeafId = leaves[0]?.id || null;
    }
    afterStructureChange();
  }

  function closeMergeModal() {
    document.getElementById("merge-modal").classList.add("hidden");
    mergeTargetSplitId = null;
  }

  /* ---------- 撤销：结构、选中窗格、阅读位置一并恢复 ---------- */
  function undo() {
    if (!State.undo()) {
      toast("没有可撤销的操作。", "warn");
      return;
    }
    closeMergeModal();
    Render.render();
    State.persist();
    toast("已恢复到上一次分割 / 合并前的布局与阅读位置。");
  }

  /* ---------- 拖放移动 ---------- */
  function movePane(sourceId, targetId, side) {
    State.pushHistory();
    State.state.root = Tree.moveLeaf(State.state.root, sourceId, targetId, side);
    State.state.selectedLeafId = sourceId;
    afterStructureChange();
    toast(`已把窗格移到目标窗格的${{ left: "左侧", right: "右侧", top: "上方", bottom: "下方" }[side]}`);
  }

  /* ---------- 窗格内控件 ---------- */
  function bindWorkspaceEvents() {
    const ws = document.getElementById("workspace");
    ws.addEventListener("change", e => {
      const action = e.target.dataset.action;
      if (!action) return;
      const pane = e.target.closest(".pane");
      const leafId = pane && pane.dataset.leafId;
      const leaf = leafId && Tree.findNode(State.state.root, leafId);
      if (!leaf) return;
      if (action === "switch-material") {
        State.pushHistory();
        leaf.materialId = e.target.value;
        leaf.sectionId = null;
        leaf.scrollTop = 0;
        State.persist();
        Render.render();
      } else if (action === "jump-section") {
        const sectionId = e.target.value;
        if (!sectionId) return;
        Render.programScroll(leafId, sectionId);
        leaf.sectionId = sectionId;
        State.persist();
      }
    });
    ws.addEventListener("click", e => {
      const btn = e.target.closest("[data-action='merge']");
      if (!btn) return;
      const pane = e.target.closest(".pane");
      if (pane) startMerge(pane.dataset.leafId);
    });
  }

  /* ---------- 工具栏 ---------- */
  function bindToolbar() {
    document.getElementById("btn-split-row").addEventListener("click", () => splitSelected("row"));
    document.getElementById("btn-split-col").addEventListener("click", () => splitSelected("col"));
    document.getElementById("btn-merge").addEventListener("click", () => startMerge());
    document.getElementById("btn-undo").addEventListener("click", undo);

    const lock = document.getElementById("scroll-lock");
    lock.addEventListener("change", () => {
      State.state.scrollLock = lock.checked;
      State.persist();
      if (lock.checked) {
        ScrollSync.refreshBreakpointMarks();
        toast("已锁定跟随：各窗格将按同一小节对齐滚动。");
      } else {
        ScrollSync.clearAllBreakpoints();
        toast("已解除锁定，各窗格独立滚动。");
      }
    });

    document.getElementById("btn-closed").addEventListener("click", () => {
      renderClosedPanel();
      document.getElementById("closed-panel").classList.toggle("hidden");
    });
    document.getElementById("closed-close").addEventListener("click", () =>
      document.getElementById("closed-panel").classList.add("hidden"));

    document.getElementById("btn-import").addEventListener("click", () =>
      document.getElementById("import-file").click());
    document.getElementById("import-file").addEventListener("change", handleImportFile);

    document.getElementById("btn-help").addEventListener("click", () =>
      document.getElementById("help-panel").classList.toggle("hidden"));
    document.getElementById("help-close").addEventListener("click", () =>
      document.getElementById("help-panel").classList.add("hidden"));
  }

  function bindModals() {
    document.getElementById("merge-cancel").addEventListener("click", closeMergeModal);
    document.getElementById("merge-modal").addEventListener("click", e => {
      if (e.target.id === "merge-modal") closeMergeModal();
    });
  }

  /* ---------- 旧版预设导入 ---------- */
  function handleImportFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const { root, missing } = Legacy.parsePresetText(reader.result);
        if (!root) throw new Error("预设中没有可恢复的窗格");
        State.pushHistory();
        State.state.root = root;
        State.state.selectedLeafId = Tree.collectLeaves(root)[0]?.id || null;
        afterStructureChange();
        if (missing.length) {
          toast(`导入完成，以下材料无法识别：${missing.join("、")}`, "warn", 6000);
        } else {
          toast("旧版预设已导入，材料全部恢复。");
        }
      } catch (err) {
        toast("预设解析失败：" + err.message, "danger");
      }
    };
    reader.readAsText(file);
  }

  /* ---------- 材料回收 ---------- */
  function renderClosedPanel() {
    const list = document.getElementById("closed-list");
    const count = document.getElementById("closed-count");
    list.innerHTML = "";
    count.textContent = State.state.closedPanes.length;
    count.classList.toggle("hidden", State.state.closedPanes.length === 0);

    if (!State.state.closedPanes.length) {
      list.innerHTML = '<li class="empty-hint">暂无被回收的材料。合并窗格时未保留的一侧会出现在这里。</li>';
      return;
    }
    for (const item of State.state.closedPanes) {
      const mat = MATERIAL_MAP[item.materialId];
      const li = document.createElement("li");
      li.className = "closed-item";
      li.innerHTML = `
        <span class="dot" style="background:${mat ? mat.color : "#999"}"></span>
        <span class="closed-info">
          <strong>${escapeHtml(mat ? mat.title : "未知材料")}</strong>
          <small>${new Date(item.at).toLocaleString("zh-CN")}${item.sectionId ? " · 停留在 " + item.sectionId : ""}</small>
        </span>`;
      const restoreBtn = document.createElement("button");
      restoreBtn.textContent = "恢复";
      restoreBtn.addEventListener("click", () => restoreClosed(item));
      const dropBtn = document.createElement("button");
      dropBtn.className = "icon-btn";
      dropBtn.textContent = "✕";
      dropBtn.title = "彻底丢弃";
      dropBtn.addEventListener("click", () => {
        State.removeClosed(item.id);
        State.persist();
        renderClosedPanel();
      });
      li.append(restoreBtn, dropBtn);
      list.appendChild(li);
    }
  }

  function restoreClosed(item) {
    State.pushHistory();
    const leaf = Tree.createLeaf(item.materialId);
    leaf.sectionId = item.sectionId;
    leaf.scrollTop = item.scrollTop || 0;
    // 与当前根并列成新的左右分界，阅读位置随 leaf 保留
    State.removeClosed(item.id);
    State.state.root = Tree.createSplit("row", [State.state.root, leaf]);
    State.state.selectedLeafId = leaf.id;
    afterStructureChange();
    toast("材料已在新窗格恢复，并保留原阅读位置。");
  }

  /* ---------- 键盘快捷键 ---------- */
  function bindKeyboard() {
    document.addEventListener("keydown", e => {
      if (!e.altKey) return;
      const key = e.key.toLowerCase();
      const modalOpen = !document.getElementById("merge-modal").classList.contains("hidden");
      if (modalOpen) return;

      switch (key) {
        case "h": e.preventDefault(); splitSelected("row"); break;
        case "v": e.preventDefault(); splitSelected("col"); break;
        case "m": e.preventDefault(); startMerge(); break;
        case "z": e.preventDefault(); undo(); break;
        case "/": e.preventDefault(); document.getElementById("help-panel").classList.toggle("hidden"); break;
        case "arrowup": case "arrowdown": case "arrowleft": case "arrowright":
          e.preventDefault();
          if (e.shiftKey) adjustSplitByKey(key);
          else focusAdjacentPane(key.replace("arrow", "").toLowerCase());
          break;
        case "tab":
          e.preventDefault();
          cycleCollapsedTab(e.shiftKey ? -1 : 1);
          break;
      }
    });
  }

  function focusAdjacentPane(dir) {
    const current = document.querySelector(`.pane[data-leaf-id="${State.state.selectedLeafId}"]`);
    if (!current) return;
    const cr = current.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const cy = cr.top + cr.height / 2;
    let best = null;
    let bestDist = Infinity;
    for (const pane of document.querySelectorAll(".pane")) {
      if (pane === current) continue;
      const r = pane.getBoundingClientRect();
      const px = r.left + r.width / 2;
      const py = r.top + r.height / 2;
      const dx = px - cx;
      const dy = py - cy;
      let valid = false;
      if (dir === "left" && dx < 0 && Math.abs(dx) >= Math.abs(dy) * 0.4) valid = true;
      if (dir === "right" && dx > 0 && Math.abs(dx) >= Math.abs(dy) * 0.4) valid = true;
      if (dir === "up" && dy < 0 && Math.abs(dy) >= Math.abs(dx) * 0.4) valid = true;
      if (dir === "down" && dy > 0 && Math.abs(dy) >= Math.abs(dx) * 0.4) valid = true;
      if (!valid) continue;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) { bestDist = dist; best = pane; }
    }
    if (best) {
      selectLeaf(best.dataset.leafId);
      best.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  /* 键盘调整选中窗格所在分界：ratio 始终表示第一侧占比，
     左键/上键减小、右键/下键增大，与选中哪一侧无关 */
  function adjustSplitByKey(arrowKey) {
    const leafId = State.state.selectedLeafId;
    if (!leafId) return;
    const loc = Tree.findParent(State.state.root, leafId);
    if (!loc || !loc.parent) return;
    const split = loc.parent;
    const step = 0.04;
    let delta = 0;
    if (split.direction === "row") {
      if (arrowKey === "arrowleft") delta = -step;
      if (arrowKey === "arrowright") delta = step;
    } else {
      if (arrowKey === "arrowup") delta = -step;
      if (arrowKey === "arrowdown") delta = step;
    }
    if (!delta) return;
    split.ratio = Math.min(0.85, Math.max(0.15, split.ratio + delta));
    State.persist();
    Render.render();
  }

  /* 在折叠标签栈内循环切换 */
  function cycleCollapsedTab(dir) {
    const bar = document.querySelector(".tab-bar");
    if (!bar) {
      toast("当前没有折叠的窗格标签。", "warn");
      return;
    }
    const tabs = Array.from(bar.querySelectorAll(".tab-item"));
    const activeIdx = tabs.findIndex(t => t.classList.contains("active"));
    const next = (activeIdx + dir + tabs.length) % tabs.length;
    tabs[next].click();
  }

  /* ---------- 公共收尾 ---------- */
  function afterStructureChange() {
    State.persist();
    Render.render();
    renderClosedPanel();
  }

  function requireSelectedLeaf() {
    const id = State.state.selectedLeafId;
    if (id && Tree.findNode(State.state.root, id)) return id;
    const first = Tree.collectLeaves(State.state.root)[0];
    if (first) {
      State.state.selectedLeafId = first.id;
      return first.id;
    }
    return null;
  }

  function syncLockCheckbox() {
    document.getElementById("scroll-lock").checked = !!State.state.scrollLock;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  let toastTimer = null;
  function toast(msg, level = "", duration = 3500) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.className = "toast" + (level ? " toast-" + level : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), duration);
    el.classList.remove("hidden");
  }

  return { init, selectLeaf, movePane, splitSelected };
})();

document.addEventListener("DOMContentLoaded", () => App.init());
