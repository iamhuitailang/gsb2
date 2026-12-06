/* 应用状态、撤销历史与持久化。 */
window.State = (function () {
  const STORAGE_KEY = "pane-reader-state-v1";
  const HISTORY_LIMIT = 50;

  const state = {
    root: null,
    selectedLeafId: null,
    scrollLock: false,
    closedPanes: [], // 合并时未保留的材料（回收站），结构 { id, materialId, sectionId, scrollTop, at }
    version: 1
  };

  let history = []; // 仅内存：结构快照，每项 { root, selectedLeafId }

  function defaultTree() {
    const a = Tree.createLeaf(MATERIALS[0].id);
    const b = Tree.createLeaf(MATERIALS[1].id);
    const root = Tree.createSplit("row", [a, b]);
    state.selectedLeafId = a.id;
    return root;
  }

  /* ---------- 历史 / 撤销 ---------- */
  function pushHistory() {
    history.push({
      root: structuredClone(state.root),
      selectedLeafId: state.selectedLeafId
    });
    if (history.length > HISTORY_LIMIT) history.shift();
  }

  function undo() {
    const snap = history.pop();
    if (!snap) return false;
    state.root = snap.root;
    state.selectedLeafId = snap.selectedLeafId;
    return true;
  }

  function canUndo() {
    return history.length > 0;
  }

  /* ---------- 持久化 ---------- */
  function persist() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          root: state.root,
          selectedLeafId: state.selectedLeafId,
          scrollLock: state.scrollLock,
          closedPanes: state.closedPanes,
          version: state.version
        })
      );
    } catch (err) {
      console.warn("状态持久化失败：", err);
    }
  }

  function restore() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      console.warn("读取持久化状态失败：", err);
    }
    if (!raw) return false;
    try {
      const saved = JSON.parse(raw);
      if (saved && saved.root && validateTree(saved.root)) {
        state.root = saved.root;
        state.selectedLeafId = saved.selectedLeafId || null;
        state.scrollLock = !!saved.scrollLock;
        state.closedPanes = Array.isArray(saved.closedPanes) ? saved.closedPanes : [];
        // 校验选中窗格仍存在
        if (state.selectedLeafId && !Tree.findNode(state.root, state.selectedLeafId)) {
          state.selectedLeafId = Tree.collectLeaves(state.root)[0]?.id || null;
        }
        return true;
      }
    } catch (err) {
      console.warn("解析持久化状态失败：", err);
    }
    return false;
  }

  function validateTree(node) {
    if (!node || typeof node !== "object") return false;
    if (node.type === "leaf") return !!node.materialId;
    if (node.type === "split") {
      return (
        ["row", "col"].includes(node.direction) &&
        Array.isArray(node.children) &&
        node.children.length >= 2 &&
        node.children.every(validateTree)
      );
    }
    return false;
  }

  function init() {
    if (!restore()) {
      state.root = defaultTree();
    }
  }

  function reset() {
    history = [];
    state.root = defaultTree();
    state.closedPanes = [];
    persist();
  }

  /* ---------- 回收站 ---------- */
  function stashLeaves(stashed) {
    for (const item of stashed) {
      state.closedPanes.unshift({ id: Tree.uid("closed"), ...item });
    }
  }

  function removeClosed(id) {
    const idx = state.closedPanes.findIndex(c => c.id === id);
    if (idx >= 0) state.closedPanes.splice(idx, 1);
  }

  return {
    state,
    init,
    reset,
    persist,
    pushHistory,
    undo,
    canUndo,
    stashLeaves,
    removeClosed
  };
})();
