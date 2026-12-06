/* 布局树：split 节点（方向 row/col + 比例 + 折叠状态）与 leaf 窗格（材料与阅读位置）。
   所有变更函数直接修改传入的树；结构快照由 state.js 在调用前负责保存。 */
window.Tree = (function () {
  function uid(prefix) {
    return prefix + "-" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
  }

  function createLeaf(materialId) {
    return { type: "leaf", id: uid("leaf"), materialId, sectionId: null, scrollTop: 0 };
  }

  function createSplit(direction, children, ratio) {
    return {
      type: "split",
      id: uid("split"),
      direction, // row = 左右, col = 上下
      children,
      ratio: ratio == null ? 0.5 : ratio,
      collapsed: false,
      activeTab: null
    };
  }

  function findNode(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    if (root.type === "split") {
      for (const child of root.children) {
        const hit = findNode(child, id);
        if (hit) return hit;
      }
    }
    return null;
  }

  /* 返回 { parent, index }；根节点返回 parent = null */
  function findParent(root, id, parent = null, index = -1) {
    if (root.id === id) return { parent, index };
    if (root.type === "split") {
      for (let i = 0; i < root.children.length; i++) {
        const hit = findParent(root.children[i], id, root, i);
        if (hit) return hit;
      }
    }
    return null;
  }

  function collectLeaves(node) {
    if (!node) return [];
    if (node.type === "leaf") return [node];
    return node.children.flatMap(collectLeaves);
  }

  function replaceNode(root, targetId, replacement) {
    const loc = findParent(root, targetId);
    if (!loc || !loc.parent) return replacement; // target 是根
    loc.parent.children[loc.index] = replacement;
    return root;
  }

  /* 删除某节点并修复只剩一个孩子的 split；返回新根与被删除节点 */
  function removeNode(root, targetId) {
    const loc = findParent(root, targetId);
    if (!loc || !loc.parent) return { root, removed: root }; // 目标是根：整体取出
    const removed = loc.parent.children.splice(loc.index, 1)[0];
    // 向上修复单子 split
    let cur = loc.parent;
    while (cur && cur.type === "split" && cur.children.length === 1) {
      const only = cur.children[0];
      const up = findParent(root, cur.id);
      if (!up || !up.parent) {
        root = only; // cur 本身已是根
        break;
      }
      up.parent.children[up.index] = only;
      cur = up.parent;
    }
    return { root, removed };
  }

  /* 拆分窗格：保留原 leaf（阅读位置不变），新增同材料 leaf，包成 split */
  function splitLeaf(root, leafId, direction) {
    const leaf = findNode(root, leafId);
    if (!leaf || leaf.type !== "leaf") return root;
    const fresh = createLeaf(leaf.materialId);
    const split = createSplit(direction, [leaf, fresh]);
    return replaceNode(root, leafId, split);
  }

  /* 合并 split：保留 keepIndex 一侧的整棵子树，另一侧的 leaf 作为回收项返回 */
  function mergeSplit(root, splitId, keepIndex) {
    const node = findNode(root, splitId);
    if (!node || node.type !== "split") return { root, stashed: [] };
    const removedSide = node.children[1 - keepIndex];
    const stashed = collectLeaves(removedSide).map(leaf => ({
      leafId: leaf.id,
      materialId: leaf.materialId,
      sectionId: leaf.sectionId,
      scrollTop: leaf.scrollTop,
      at: Date.now()
    }));
    const kept = node.children[keepIndex];
    root = replaceNode(root, splitId, kept);
    return { root, stashed };
  }

  /* 把 source 窗格移动到 target 窗格的某一侧（left/right/top/bottom） */
  function moveLeaf(root, sourceId, targetId, side) {
    if (sourceId === targetId) return root;
    const source = findNode(root, sourceId);
    const target = findNode(root, targetId);
    if (!source || !target || source.type !== "leaf" || target.type !== "leaf") return root;

    const removal = removeNode(root, sourceId);
    root = removal.root;

    const direction = side === "left" || side === "right" ? "row" : "col";
    const stillThere = findNode(root, targetId);
    if (!stillThere) return removal.root; // 极端情况：目标随修复消失，中止包裹

    const split =
      side === "left" || side === "top"
        ? createSplit(direction, [source, stillThere])
        : createSplit(direction, [stillThere, source]);
    return replaceNode(root, targetId, split);
  }

  /* 统计树中 leaf 数量与 split 数量 */
  function countByType(root) {
    const stat = { leaf: 0, split: 0 };
    (function walk(n) {
      if (!n) return;
      stat[n.type]++;
      if (n.type === "split") n.children.forEach(walk);
    })(root);
    return stat;
  }

  return {
    uid,
    createLeaf,
    createSplit,
    findNode,
    findParent,
    collectLeaves,
    replaceNode,
    removeNode,
    splitLeaf,
    mergeSplit,
    moveLeaf,
    countByType
  };
})();
