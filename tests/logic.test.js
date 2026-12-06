/* 纯逻辑测试：node tests/logic.test.js
   覆盖布局树的拆/合/移动/折叠不变量、撤销快照与旧版预设导入。 */
const assert = require("node:assert/strict");

// ---- 浏览器全局对象的最小桩 ----
global.window = global;
global.MATERIALS = [
  { id: "mat-a", title: "A", short: "A", color: "#000", sections: [{ id: "s-1" }, { id: "s-2" }] },
  { id: "mat-b", title: "B", short: "B", color: "#111", sections: [{ id: "s-1" }] }
];
global.MATERIAL_MAP = Object.fromEntries(global.MATERIALS.map(m => [m.id, m]));

require("../src/materials.js");
require("../src/tree.js");
require("../src/legacy.js");

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log("  ✓", name);
}

// ---------- 树操作 ----------
console.log("tree:");

test("拆窗保留原 leaf 的阅读位置，并生成同材料新 leaf", () => {
  const leaf = Tree.createLeaf("mat-a");
  leaf.sectionId = "s-2";
  leaf.scrollTop = 420;
  const root = Tree.splitLeaf(leaf, leaf.id, "row");
  assert.equal(root.type, "split");
  assert.equal(root.direction, "row");
  const leaves = Tree.collectLeaves(root);
  assert.equal(leaves.length, 2);
  assert.equal(leaves[0].id, leaf.id);
  assert.equal(leaves[0].scrollTop, 420);
  assert.equal(leaves[1].materialId, "mat-a");
  assert.equal(leaves[1].scrollTop, 0);
});

test("合并保留一侧，另一侧全部 leaf 进入回收清单", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const split = Tree.createSplit("row", [a, b]);
  const { root, stashed } = Tree.mergeSplit(split, split.id, 0);
  assert.equal(root.id, a.id);
  assert.equal(stashed.length, 1);
  assert.equal(stashed[0].materialId, "mat-b");
  assert.equal(stashed[0].leafId, b.id);
});

test("嵌套合并后单子 split 被修复，树保持二叉", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const c = Tree.createLeaf("mat-a");
  const inner = Tree.createSplit("col", [b, c]);
  const root = Tree.createSplit("row", [a, inner]);
  // 合并内层、保留 b：c 被回收，inner 应被 b 替换
  const result = Tree.mergeSplit(root, inner.id, 0);
  assert.equal(result.root.type, "split");
  assert.equal(result.root.children[1].type, "leaf");
  assert.equal(Tree.collectLeaves(result.root).length, 2);
  assert.equal(result.stashed[0].leafId, c.id);
});

test("moveLeaf 把源窗格移到目标右侧，源位置自动修复", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const c = Tree.createLeaf("mat-a");
  const inner = Tree.createSplit("col", [a, b]);
  let root = Tree.createSplit("row", [inner, c]);
  root = Tree.moveLeaf(root, a.id, c.id, "right");
  const leaves = Tree.collectLeaves(root);
  assert.equal(leaves.length, 3);
  // a 与 c 组成 row，b 在内层被修复为单独 leaf
  const loc = Tree.findParent(root, a.id);
  assert.equal(loc.parent.direction, "row");
  assert.equal(loc.parent.children[1].id, a.id);
  assert.ok(Tree.findNode(root, b.id));
});

test("moveLeaf 同 id 或缺失目标时安全返回", () => {
  const a = Tree.createLeaf("mat-a");
  assert.equal(Tree.moveLeaf(a, a.id, a.id, "left"), a);
  assert.equal(Tree.moveLeaf(a, a.id, "nope", "left"), a);
});

test("removeNode 删除根 split 中一个孩子后，根收敛为剩余孩子", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const root = Tree.createSplit("row", [a, b]);
  const result = Tree.removeNode(root, a.id);
  assert.equal(result.root.id, b.id);
  assert.equal(result.removed.id, a.id);
});

test("moveLeaf 在内层唯一剩余 leaf 上操作时不抛错", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const c = Tree.createLeaf("mat-a");
  const inner = Tree.createSplit("col", [a, b]);
  let root = Tree.createSplit("row", [inner, c]);
  // 把 a 移走后内层只剩 b；再把 b 移到 c 一侧
  root = Tree.moveLeaf(root, a.id, c.id, "left");
  root = Tree.moveLeaf(root, b.id, c.id, "top");
  assert.equal(Tree.collectLeaves(root).length, 3);
});

test("折叠标记不改变树结构，collectLeaves 仍返回全部窗格", () => {
  const a = Tree.createLeaf("mat-a");
  const b = Tree.createLeaf("mat-b");
  const root = Tree.createSplit("row", [a, b]);
  root.collapsed = true;
  root.activeTab = b.id;
  assert.equal(Tree.collectLeaves(root).length, 2);
  assert.equal(root.children.length, 2);
});

test("快照深克隆：撤销后结构与阅读位置完全独立", () => {
  const a = Tree.createLeaf("mat-a");
  const root = Tree.splitLeaf(a, a.id, "row");
  const snap = structuredClone(root);
  const leaves = Tree.collectLeaves(root);
  leaves[1].scrollTop = 999;
  leaves[1].materialId = "mat-b";
  const snapLeaves = Tree.collectLeaves(snap);
  assert.equal(snapLeaves[1].scrollTop, 0);
  assert.equal(snapLeaves[1].materialId, "mat-a");
});

// ---------- 旧版预设 ----------
console.log("legacy:");

test("旧版别名可识别并转成新树，比例与阅读位置保留", () => {
  const preset = {
    layout: {
      type: "split", dir: "horizontal", ratio: 0.6,
      parts: [
        { doc: { id: "prd" }, position: { sectionId: "s-1", scrollTop: 100 } },
        { doc: { id: "tech" }, position: { scrollTop: 50 } }
      ]
    }
  };
  const { root, missing } = Legacy.importPreset(preset);
  assert.equal(missing.length, 0);
  assert.equal(root.type, "split");
  assert.equal(root.ratio, 0.6);
  const leaves = Tree.collectLeaves(root);
  assert.equal(leaves[0].materialId, "mat-prd");
  assert.equal(leaves[0].sectionId, "s-1");
  assert.equal(leaves[0].scrollTop, 100);
  assert.equal(leaves[1].materialId, "mat-tech");
});

test("无法识别的材料列入 missing，其余照常恢复", () => {
  const preset = {
    layout: {
      type: "split",
      parts: [
        { doc: { id: "qa", name: "测试方案" } },
        { doc: { id: "gone-doc", name: "已下线材料" } }
      ]
    }
  };
  const { root, missing } = Legacy.importPreset(preset);
  assert.deepEqual(missing, ["已下线材料"]);
  assert.equal(Tree.collectLeaves(root).length, 1);
  assert.equal(Tree.collectLeaves(root)[0].materialId, "mat-qa");
});

test("平铺 panes 数组与多分 parts 都能兜底转换", () => {
  const flat = Legacy.importPreset({ panes: [{ doc: { id: "ops" } }, { doc: { id: "sec" } }] });
  assert.equal(Tree.collectLeaves(flat.root).length, 2);

  const multi = Legacy.importPreset({
    layout: { type: "split", parts: [
      { doc: { id: "prd" } }, { doc: { id: "qa" } }, { doc: { id: "ops" } }
    ] }
  });
  assert.equal(Tree.collectLeaves(multi.root).length, 3);
});

test("全部失效时 root 为 null 且 missing 收集全部名称", () => {
  const r = Legacy.importPreset({ layout: { type: "split", parts: [
    { doc: { id: "x1", name: "X1" } }, { doc: { id: "x2", name: "X2" } }
  ] } });
  assert.equal(r.root, null);
  assert.deepEqual(r.missing, ["X1", "X2"]);
});

console.log(`\n${passed} 个测试全部通过 ✅`);
