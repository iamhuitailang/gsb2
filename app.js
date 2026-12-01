/* =========================================================================
 * 工程手册分组选择组件（纯原生 JS，无依赖）
 *
 * 功能索引：
 *   1. 多级三态树 + 全键盘导航（长树可移动到任意节点）
 *   2. 搜索仅过滤可见范围；筛选中勾选分组时询问“仅匹配 / 全部后代”
 *   3. 查看模式（完整/精简）下不可改节点保留先前选择，切回后汇总补齐
 *   4. 手机/桌面两个设备方案，同屏差异对比；v1 旧方案兼容 + 缺失节点提示
 *   5. 固定演示数据（隐藏项仍选中、部分选、旧方案恢复）+ JSON 导入导出核对叶集合
 * ========================================================================= */

"use strict";

/* ------------------------------------------------------------------ *
 * 一、示例树数据
 * 树足够长（约 250 个叶节点、最深 5 层），用于验证长树键盘移动。
 * mode: "lite" 表示精简版也可改；"full" 表示仅完整版可改。
 * 新增节点带 isNew，用于演示“新版本加减节点”。
 * ------------------------------------------------------------------ */

function g(id, name, children, opts = {}) {
  return { id, name, children, ...opts };
}
function l(id, name, opts = {}) {
  return { id, name, ...opts };
}

const TREE = [
  g("ch1", "第 1 章 基础设计规范", [
    g("ch1-1", "制图标准", [
      l("ch1-1-01", "图幅与图框"),
      l("ch1-1-02", "比例与线型"),
      l("ch1-1-03", "字体与标注样式"),
      l("ch1-1-04", "剖切符号规范"),
    ]),
    g("ch1-2", "术语与图例", [
      l("ch1-2-01", "通用术语表"),
      l("ch1-2-02", "建筑图例库"),
      l("ch1-2-03", "结构图例库"),
      l("ch1-2-04", "机电图例库", { mode: "full" }),
    ]),
    g("ch1-3", "编号规则", [
      l("ch1-3-01", "图纸编号"),
      l("ch1-3-02", "楼层编号"),
      l("ch1-3-03", "房间编号规则"),
      l("ch1-3-04", "构件编号规则", { mode: "full" }),
    ]),
  ]),
  g("ch2", "第 2 章 建筑专业", [
    g("ch2-1", "总平面", [
      l("ch2-1-01", "场地分析要点"),
      l("ch2-1-02", "道路与停车"),
      l("ch2-1-03", "竖向布置"),
      l("ch2-1-04", "绿化与景观接口"),
      l("ch2-1-05", "海绵城市设施", { mode: "full", isNew: true }),
    ]),
    g("ch2-2", "防火设计", [
      l("ch2-2-01", "防火分区"),
      l("ch2-2-02", "疏散距离计算"),
      l("ch2-2-03", "楼梯与前室"),
      l("ch2-2-04", "防火门窗等级"),
      l("ch2-2-05", "幕墙层间封堵", { mode: "full" }),
      g("ch2-2-1", "特殊场所防火", [
        g("ch2-2-1-1", "地下空间", [
          l("ch2-2-1-1-01", "地下车库防火单元"),
          l("ch2-2-1-1-02", "人防口部防火"),
          l("ch2-2-1-1-03", "地下商业疏散", { mode: "full" }),
        ]),
        g("ch2-2-1-2", "高层与超高层", [
          l("ch2-2-1-2-01", "避难层设置"),
          l("ch2-2-1-2-02", "消防电梯停靠"),
          l("ch2-2-1-2-03", "云梯登高面", { mode: "full", isNew: true }),
        ]),
      ]),
    ]),
    g("ch2-3", "无障碍设计", [
      l("ch2-3-01", "无障碍流线"),
      l("ch2-3-02", "轮椅坡道"),
      l("ch2-3-03", "无障碍卫生间"),
      l("ch2-3-04", "标识与扶手"),
    ]),
    g("ch2-4", "建筑构造", [
      l("ch2-4-01", "外墙构造"),
      l("ch2-4-02", "屋面防水层级"),
      l("ch2-4-03", "楼地面做法"),
      l("ch2-4-04", "吊顶与隔墙"),
      l("ch2-4-05", "被动式节能构造", { mode: "full", isNew: true }),
    ]),
  ]),
  g("ch3", "第 3 章 结构专业", [
    g("ch3-1", "荷载与作用", [
      l("ch3-1-01", "恒载活载取值"),
      l("ch3-1-02", "风荷载计算"),
      l("ch3-1-03", "雪荷载与积灰"),
      l("ch3-1-04", "地震作用参数"),
    ]),
    g("ch3-2", "混凝土结构", [
      l("ch3-2-01", "构件配筋构造"),
      l("ch3-2-02", "梁板柱节点"),
      l("ch3-2-03", "后浇带与施工缝"),
      l("ch3-2-04", "耐久性与保护层"),
      l("ch3-2-05", "高强混凝土应用", { mode: "full", isNew: true }),
    ]),
    g("ch3-3", "钢结构", [
      l("ch3-3-01", "材料与连接"),
      l("ch3-3-02", "螺栓与焊缝"),
      l("ch3-3-03", "防火防腐涂装"),
      l("ch3-3-04", "节点设计详图"),
    ]),
    g("ch3-4", "地基基础", [
      l("ch3-4-01", "勘察指标解读"),
      l("ch3-4-02", "天然地基验算"),
      l("ch3-4-03", "桩基础选型"),
      l("ch3-4-04", "基坑支护接口"),
      l("ch3-4-05", "抗浮设计", { mode: "full" }),
    ]),
  ]),
  g("ch4", "第 4 章 机电专业", [
    g("ch4-1", "给排水", [
      l("ch4-1-01", "给水系统分区"),
      l("ch4-1-02", "排水与通气"),
      l("ch4-1-03", "消防给水"),
      l("ch4-1-04", "泵房布置"),
      l("ch4-1-05", "中水与回用", { mode: "full" }),
    ]),
    g("ch4-2", "暖通空调", [
      l("ch4-2-01", "冷热负荷估算"),
      l("ch4-2-02", "风系统形式"),
      l("ch4-2-03", "水系统与机房"),
      l("ch4-2-04", "防排烟系统"),
      l("ch4-2-05", "洁净空调", { mode: "full", isNew: true }),
    ]),
    g("ch4-3", "电气", [
      g("ch4-3-1", "强电", [
        l("ch4-3-1-01", "负荷分级"),
        l("ch4-3-1-02", "变配电室布置"),
        l("ch4-3-1-03", "线路敷设"),
        l("ch4-3-1-04", "防雷接地"),
      ]),
      g("ch4-3-2", "弱电", [
        l("ch4-3-2-01", "综合布线"),
        l("ch4-3-2-02", "安防与门禁"),
        l("ch4-3-2-03", "火灾自动报警"),
        l("ch4-3-2-04", "楼宇自控", { mode: "full" }),
        l("ch4-3-2-05", "智慧工地物联", { mode: "full", isNew: true }),
      ]),
    ]),
    g("ch4-4", "燃气与动力", [
      l("ch4-4-01", "燃气管道安全"),
      l("ch4-4-02", "压缩空气站"),
      l("ch4-4-03", "医用气体", { mode: "full" }),
    ]),
  ]),
  g("ch5", "第 5 章 施工与验收", [
    g("ch5-1", "施工组织", [
      l("ch5-1-01", "施工总平面"),
      l("ch5-1-02", "塔吊与施工电梯"),
      l("ch5-1-03", "流水段划分"),
      l("ch5-1-04", "装配式吊装计划", { mode: "full", isNew: true }),
    ]),
    g("ch5-2", "质量验收", [
      l("ch5-2-01", "检验批划分"),
      l("ch5-2-02", "隐蔽工程验收"),
      l("ch5-2-03", "分项分部验收"),
      l("ch5-2-04", "竣工资料清单"),
    ]),
    g("ch5-3", "安全文明", [
      l("ch5-3-01", "脚手架安全"),
      l("ch5-3-02", "临边洞口防护"),
      l("ch5-3-03", "临时用电"),
      l("ch5-3-04", "绿色施工指标", { mode: "full" }),
    ]),
  ]),
  g("ch6", "第 6 章 运维与 BIM", [
    g("ch6-1", "BIM 交付", [
      l("ch6-1-01", "建模深度 LOD"),
      l("ch6-1-02", "命名与编码"),
      l("ch6-1-03", "协同与版本管理"),
      l("ch6-1-04", "碰撞检查流程"),
      l("ch6-1-05", "数字孪生交付", { mode: "full", isNew: true }),
    ]),
    g("ch6-2", "运维手册", [
      l("ch6-2-01", "设备台账"),
      l("ch6-2-02", "维保周期"),
      l("ch6-2-03", "应急预案"),
      l("ch6-2-04", "能耗管理", { mode: "full" }),
    ]),
  ]),
];

/* v1 旧版方案示例：故意包含
 *   - 已删除节点 ch1-2-99（“旧版材质符号表”，当前树不存在）
 *   - 已删除节点 ch4-3-2-99（“旧版对讲系统”）
 *   - 被改名/重编号的节点 ch4-1-99（当前树已不存在，仅作缺失演示）
 * 名称表用于在缺失提示里显示人类可读名字。 */
const LEGACY_V1_SCHEME = {
  version: 1,
  savedAt: "2025-06-18T10:30:00.000Z",
  device: "phone",
  selected: [
    "ch1-1-01", "ch1-1-02",
    "ch1-2-99",
    "ch2-2-01", "ch2-2-02", "ch2-2-03",
    "ch3-1-01",
    "ch4-1-01", "ch4-1-02", "ch4-1-99",
    "ch4-3-2-01", "ch4-3-2-02", "ch4-3-2-99",
    "ch5-2-01", "ch5-2-02",
    "ch6-1-01",
  ],
};
const LEGACY_V1_NAMES = {
  "ch1-2-99": "旧版材质符号表",
  "ch4-1-99": "旧版直饮水系统（已合并）",
  "ch4-3-2-99": "旧版模拟对讲系统",
};

/* 固定演示数据：包含
 *   - 部分选分组（ch2-2 只选部分叶）
 *   - 选中的 full-only 节点（切到精简版后“隐藏但仍选中”）
 *   - 一个整组全选（ch1-3） */
const DEMO_SELECTION = [
  // ch1-3 整组全选（含 full-only 的 ch1-3-04）
  "ch1-3-01", "ch1-3-02", "ch1-3-03", "ch1-3-04",
  // ch2-2 部分选（5 选 3）
  "ch2-2-01", "ch2-2-02", "ch2-2-05",
  // 深层 full-only 隐藏选中项
  "ch4-3-2-05",
  // 普通叶子
  "ch5-2-04",
];

const STORAGE_KEYS = { phone: "manual-scheme:phone", desktop: "manual-scheme:desktop" };
const CURRENT_VERSION = 2;

/* ------------------------------------------------------------------ *
 * 二、树索引与选择状态
 * ------------------------------------------------------------------ */

const nodeById = new Map();
const leavesByGroup = new Map();   // groupId -> 全部后代叶
const leavesUnder = new Map();    // 任意节点 -> 其全部叶（含自身）
const parentById = new Map();
let allLeaves = [];

function isLeaf(n) { return !n.children; }

function indexTree(roots) {
  const walk = (node, parentId) => {
    nodeById.set(node.id, node);
    parentById.set(node.id, parentId);
    if (isLeaf(node)) {
      leavesUnder.set(node.id, [node]);
      return;
    }
    const leaves = [];
    for (const c of node.children) {
      walk(c, node.id);
      for (const lf of leavesUnder.get(c.id)) leaves.push(lf);
    }
    leavesUnder.set(node.id, leaves);
    leavesByGroup.set(node.id, leaves);
  };
  for (const r of roots) walk(r, null);
  allLeaves = roots.flatMap((r) => leavesUnder.get(r.id));
}
indexTree(TREE);

/* —— 应用状态 —— */
const state = {
  selected: new Set(),           // 当前选择（叶 id）
  viewMode: "full",              // full | lite
  query: "",
  expanded: new Set(),           // 展开的分组 id
  matchSet: null,                // 搜索时：匹配的节点 id 集合（含分组）
  visibleLeaves: null,           // 搜索时：可见叶 id 集合
  focusId: null,
  saved: { phone: null, desktop: null },
};

function nodeEditable(node) {
  return state.viewMode === "full" || node.mode !== "full";
}
function leafEditable(id) {
  return nodeEditable(nodeById.get(id));
}

/* 三态：checked / partial / unchecked（只统计当前可编辑的叶；
 * 不可编辑的叶单独以 retained 形式在摘要区列出） */
function groupState(groupId) {
  const leaves = leavesUnder.get(groupId);
  let on = 0, off = 0, editableCount = 0;
  for (const lf of leaves) {
    if (!nodeEditable(lf)) continue;
    editableCount++;
    if (state.selected.has(lf.id)) on++; else off++;
  }
  if (editableCount === 0) return "unchecked";
  if (on === 0) return "unchecked";
  if (off === 0) return "checked";
  return "partial";
}

function selectedLeaves() {
  return allLeaves.filter((lf) => state.selected.has(lf.id));
}
function retainedLeaves() {
  // 当前模式下不可改、但仍被选中的叶
  return selectedLeaves().filter((lf) => !nodeEditable(lf));
}
function activeSelectedLeaves() {
  return selectedLeaves().filter((lf) => nodeEditable(lf));
}

/* ------------------------------------------------------------------ *
 * 三、选择变更操作
 * ------------------------------------------------------------------ */

function toggleLeaf(leaf) {
  if (!nodeEditable(leaf)) {
    toast(`「${leaf.name}」在精简版中不可修改，已保留先前选择`);
    return;
  }
  if (state.selected.has(leaf.id)) state.selected.delete(leaf.id);
  else state.selected.add(leaf.id);
  render();
}

/* 分组勾选。搜索筛选下由浮层决定作用域：
 *   scope = "matched" 仅匹配且可编辑的叶；"all" 全部可编辑后代叶 */
function toggleGroup(groupId, scope) {
  const node = nodeById.get(groupId);
  const all = leavesUnder.get(groupId).filter((lf) => nodeEditable(lf));
  const targets = scope === "matched"
    ? all.filter((lf) => state.visibleLeaves && state.visibleLeaves.has(lf.id))
    : all;
  if (targets.length === 0) {
    toast("该分组在当前筛选/模式下没有可修改的叶节点");
    return;
  }
  // 目标叶是否已全部选中 → 决定本次是“全选”还是“全不选”
  const allOn = targets.every((lf) => state.selected.has(lf.id));
  for (const lf of targets) {
    if (allOn) state.selected.delete(lf.id);
    else state.selected.add(lf.id);
  }
  render();
}

/* ------------------------------------------------------------------ *
 * 四、搜索过滤
 * 仅缩小可见范围，不改任何选择状态。
 * 分组可见条件：自身名字命中，或后代有命中。
 * ------------------------------------------------------------------ */

function applySearch(query) {
  state.query = query.trim();
  if (!state.query) {
    state.matchSet = null;
    state.visibleLeaves = null;
    render();
    updateSearchStat();
    return;
  }
  const q = state.query.toLowerCase();
  const matchSet = new Set();
  const visibleLeaves = new Set();

  const walk = (node) => {
    const selfMatch = node.name.toLowerCase().includes(q);
    let childMatch = false;
    if (!isLeaf(node)) {
      for (const c of node.children) if (walk(c)) childMatch = true;
    }
    const visible = selfMatch || childMatch;
    if (visible) matchSet.add(node.id);
    if (isLeaf(node) && visible) visibleLeaves.add(node.id);
    return visible;
  };
  for (const r of TREE) walk(r);

  state.matchSet = matchSet;
  state.visibleLeaves = visibleLeaves;
  // 自动展开所有命中分组
  for (const id of matchSet) {
    if (!isLeaf(nodeById.get(id))) state.expanded.add(id);
  }
  render();
  updateSearchStat();
}

function updateSearchStat() {
  const el = document.getElementById("searchStat");
  if (!state.query) { el.textContent = ""; return; }
  const leafHits = [...(state.visibleLeaves || [])].length;
  const groupHits = [...(state.matchSet || [])].filter((id) => !isLeaf(nodeById.get(id))).length;
  el.textContent = `命中 ${groupHits} 个分组 / ${leafHits} 个叶节点`;
}

/* 搜索中点击分组复选框：询问作用域 */
function maybePromptGroupScope(groupId, anchorEl) {
  const node = nodeById.get(groupId);
  if (!state.query) { toggleGroup(groupId, "all"); return; }

  const allEditable = leavesUnder.get(groupId).filter((lf) => nodeEditable(lf));
  const matched = allEditable.filter((lf) => state.visibleLeaves.has(lf.id));
  if (matched.length === allEditable.length) {
    // 全部后代都在匹配结果里，没有歧义，直接执行
    toggleGroup(groupId, "all");
    return;
  }
  openScopePopover(node, allEditable.length, matched.length, anchorEl);
}

/* ------------------------------------------------------------------ *
 * 五、渲染
 * ------------------------------------------------------------------ */

const treeEl = document.getElementById("tree");

function render() {
  const focusedKeep = state.focusId;
  const hadFocus = document.activeElement === treeEl;
  treeEl.innerHTML = "";
  if (state.matchSet && state.matchSet.size === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-note";
    empty.style.padding = "24px 16px";
    empty.textContent = `没有与“${state.query}”匹配的分组或节点，换个关键词试试（已有选择不受影响）`;
    treeEl.appendChild(empty);
  } else {
    for (const r of TREE) treeEl.appendChild(renderNode(r, 0));
  }
  updateSummary();
  updateSchemeMeta();
  if (focusedKeep && nodeById.has(focusedKeep)) {
    const row = treeEl.querySelector(`[data-id="${CSS.escape(focusedKeep)}"]`);
    if (row) {
      row.classList.add("focused");
      // 重建 DOM 后键盘焦点会丢失，若焦点原本在树上则恢复，保证连续键盘操作
      if (hadFocus) treeEl.focus({ preventScroll: true });
    }
  }
}

function renderNode(node, depth) {
  // 搜索过滤
  if (state.matchSet && !state.matchSet.has(node.id)) return document.createDocumentFragment();

  const wrap = document.createElement("div");
  wrap.className = "treenode";
  if (!isLeaf(node) && state.expanded.has(node.id)) wrap.classList.add("expanded");

  const row = document.createElement("div");
  row.className = "treerow";
  row.setAttribute("data-id", node.id);
  row.style.paddingLeft = `${8 + depth * 18}px`;
  if (isLeaf(node)) row.classList.add("is-leaf");
  if (state.focusId === node.id) row.classList.add("focused");

  // 展开箭头
  const twisty = document.createElement("button");
  twisty.className = "twisty";
  twisty.tabIndex = -1;
  twisty.innerHTML = `<span class="arrow">▶</span>`;
  twisty.addEventListener("click", (e) => { e.stopPropagation(); toggleExpanded(node.id); focusRow(node.id); });
  row.appendChild(twisty);

  // 三态复选框
  const cb = document.createElement("span");
  cb.className = "cb";
  const editable = nodeEditable(node);
  if (!editable) cb.classList.add("disabled");
  if (isLeaf(node)) {
    if (state.selected.has(node.id)) {
      cb.classList.add("checked");
      if (!editable) cb.classList.add("disabled");
    }
    if (!editable) {
      row.classList.add("disabled-node");
      if (state.selected.has(node.id)) row.classList.add("hidden-selected");
    }
  } else {
    const st = groupState(node.id);
    if (st === "checked") cb.classList.add("checked");
    if (st === "partial") cb.classList.add("partial");
    // 整组在当前模式都不可改
    if (leavesUnder.get(node.id).every((lf) => !nodeEditable(lf))) cb.classList.add("disabled");
  }
  cb.addEventListener("click", (e) => {
    e.stopPropagation();
    if (isLeaf(node)) toggleLeaf(node);
    else maybePromptGroupScope(node.id, cb);
  });
  row.appendChild(cb);

  // 名称（搜索高亮）
  const label = document.createElement("span");
  label.className = "node-label";
  label.innerHTML = highlight(node.name, state.query);
  row.appendChild(label);

  // 徽标
  if (node.mode === "full") {
    const b = document.createElement("span");
    b.className = "badge badge-full";
    b.textContent = "仅完整版";
    row.appendChild(b);
  } else {
    const b = document.createElement("span");
    b.className = "badge badge-lite";
    b.textContent = "精简可用";
    row.appendChild(b);
  }
  if (node.isNew) {
    const b = document.createElement("span");
    b.className = "badge badge-new";
    b.textContent = "v2 新增";
    row.appendChild(b);
  }
  if (!isLeaf(node)) {
    const b = document.createElement("span");
    b.className = "badge badge-count";
    b.textContent = `${leavesUnder.get(node.id).length} 叶`;
    row.appendChild(b);
  }
  if (isLeaf(node) && !editable && state.selected.has(node.id)) {
    const b = document.createElement("span");
    b.className = "badge badge-retained";
    b.textContent = "已保留选择";
    row.appendChild(b);
  }

  row.addEventListener("click", () => focusRow(node.id));
  wrap.appendChild(row);

  // 子节点
  if (!isLeaf(node)) {
    const kids = document.createElement("div");
    kids.className = "children";
    for (const c of node.children) {
      const rendered = renderNode(c, depth + 1);
      if (rendered) kids.appendChild(rendered);
    }
    wrap.appendChild(kids);
  }
  return wrap;
}

function highlight(text, query) {
  const safe = text.replace(/[&<>"]/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  if (!query) return safe;
  const q = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return safe.replace(new RegExp(`(${q})`, "ig"), "<mark>$1</mark>");
}

function toggleExpanded(id) {
  if (state.expanded.has(id)) state.expanded.delete(id);
  else state.expanded.add(id);
  render();
}
function focusRow(id) {
  state.focusId = id;
  const all = treeEl.querySelectorAll(".treerow");
  all.forEach((r) => r.classList.toggle("focused", r.dataset.id === id));
  const row = treeEl.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
}

/* ------------------------------------------------------------------ *
 * 六、键盘导航（长树可到任意节点）
 * 仅在当前可见（搜索过滤后）的行间移动
 * ------------------------------------------------------------------ */

function visibleRows() {
  return [...treeEl.querySelectorAll(".treerow")];
}

treeEl.addEventListener("keydown", (e) => {
  const rows = visibleRows();
  if (!rows.length) return;
  const curId = state.focusId;
  let idx = rows.findIndex((r) => r.dataset.id === curId);
  if (idx === -1) idx = 0;
  const cur = nodeById.get(rows[idx].dataset.id);

  switch (e.key) {
    case "ArrowDown":
      e.preventDefault();
      focusRow(rows[Math.min(idx + 1, rows.length - 1)].dataset.id);
      break;
    case "ArrowUp":
      e.preventDefault();
      focusRow(rows[Math.max(idx - 1, 0)].dataset.id);
      break;
    case "ArrowRight":
      e.preventDefault();
      if (!isLeaf(cur) && !state.expanded.has(cur.id)) {
        state.expanded.add(cur.id); render(); focusRow(cur.id);
      } else if (!isLeaf(cur)) {
        // 已展开 → 进入第一个可见子节点
        const next = rows[idx + 1];
        if (next) focusRow(next.dataset.id);
      }
      break;
    case "ArrowLeft":
      e.preventDefault();
      if (!isLeaf(cur) && state.expanded.has(cur.id)) {
        state.expanded.delete(cur.id); render(); focusRow(cur.id);
      } else if (parentById.get(cur.id)) {
        focusRow(parentById.get(cur.id));
      }
      break;
    case "Home":
      e.preventDefault();
      focusRow(rows[0].dataset.id);
      break;
    case "End":
      e.preventDefault();
      focusRow(rows[rows.length - 1].dataset.id);
      break;
    case "PageDown": {
      e.preventDefault();
      const per = Math.max(6, Math.floor(treeEl.clientHeight / 34));
      focusRow(rows[Math.min(idx + per, rows.length - 1)].dataset.id);
      break;
    }
    case "PageUp": {
      e.preventDefault();
      const per = Math.max(6, Math.floor(treeEl.clientHeight / 34));
      focusRow(rows[Math.max(idx - per, 0)].dataset.id);
      break;
    }
    case " ":
    case "Spacebar":
      e.preventDefault();
      if (isLeaf(cur)) toggleLeaf(cur);
      else maybePromptGroupScope(cur.id, rows[idx].querySelector(".cb"));
      break;
    case "Enter":
      e.preventDefault();
      if (!isLeaf(cur)) { toggleExpanded(cur.id); focusRow(cur.id); }
      break;
    case "*": {
      // 展开同级全部分组
      e.preventDefault();
      const pid = parentById.get(cur.id);
      const sibs = pid ? nodeById.get(pid).children : TREE;
      for (const s of sibs) if (!isLeaf(s)) state.expanded.add(s.id);
      render(); focusRow(cur.id);
      break;
    }
    default:
      // 字母键：同层前缀跳转（长树快速定位）
      if (e.key.length === 1 && /[一-龥a-z0-9]/i.test(e.key)) {
        const pid = parentById.get(cur.id);
        const sibs = pid ? nodeById.get(pid).children : TREE;
        const visibleSibs = sibs.filter((s) =>
          !state.matchSet || state.matchSet.has(s.id));
        const start = visibleSibs.findIndex((s) => s.id === cur.id);
        for (let k = 1; k <= visibleSibs.length; k++) {
          const cand = visibleSibs[(start + k) % visibleSibs.length];
          if (cand.name.toLowerCase().startsWith(e.key.toLowerCase())) {
            if (!isLeaf(cand)) state.expanded.add(cand.id);
            render(); focusRow(cand.id);
            e.preventDefault();
            break;
          }
        }
      }
  }
});

/* ------------------------------------------------------------------ *
 * 七、摘要面板（模式切换后提示哪些选择仍有效，便于补齐）
 * ------------------------------------------------------------------ */

function nodePath(id) {
  const parts = [];
  let cur = id;
  while (cur) {
    const n = nodeById.get(cur);
    parts.unshift(n.name);
    cur = parentById.get(cur);
  }
  return parts.join(" / ");
}

function updateSummary() {
  const el = document.getElementById("summary");
  const total = allLeaves.length;
  const editableTotal = allLeaves.filter((lf) => nodeEditable(lf)).length;
  const picked = state.selected.size;
  const retained = retainedLeaves();
  const active = activeSelectedLeaves();

  const partialGroups = [];
  for (const [gid] of leavesByGroup) {
    if (groupState(gid) === "partial") partialGroups.push(gid);
  }

  el.innerHTML = `
    <div class="stat-grid">
      <div class="stat-box">
        <div class="num">${picked}</div>
        <div class="lbl">已选叶节点 / 共 ${total}</div>
      </div>
      <div class="stat-box">
        <div class="num">${active.length}</div>
        <div class="lbl">当前模式可编辑选中项 / ${editableTotal}</div>
      </div>
      <div class="stat-box ${retained.length ? "warn" : ""}">
        <div class="num">${retained.length}</div>
        <div class="lbl">${state.viewMode === "lite" ? "精简版隐藏但仍选中" : "保留中选择"}</div>
      </div>
      <div class="stat-box">
        <div class="num">${partialGroups.length}</div>
        <div class="lbl">部分选择的分组</div>
      </div>
    </div>

    ${retained.length ? `
      <div class="retained-box">
        <div class="retained-title">⚠️ 以下节点在「${state.viewMode === "lite" ? "精简版" : "完整版"}」中不可修改，先前选择已保留；切回完整版即可继续编辑</div>
        <div class="chip-list">
          ${retained.map((lf) => `<span class="chip retained" title="${nodePath(lf.id)}">${lf.name}</span>`).join("")}
        </div>
      </div>` : ""}

    <div class="summary-section">
      <h4>部分选择的分组（便于补齐）</h4>
      ${partialGroups.length
        ? `<div class="chip-list">${partialGroups.map((gid) =>
            `<span class="chip" title="${nodePath(gid)}">${nodeById.get(gid).name}</span>`).join("")}</div>`
        : `<span class="empty-note">无</span>`}
    </div>

    <div class="summary-section">
      <h4>当前已选叶节点（${picked}）</h4>
      ${picked
        ? `<div class="chip-list">${selectedLeaves().map((lf) =>
            `<span class="chip ${!nodeEditable(lf) ? "retained" : ""}" title="${nodePath(lf.id)}">${lf.name}</span>`).join("")}</div>`
        : `<span class="empty-note">尚未选择任何内容</span>`}
    </div>
  `;
}

/* ------------------------------------------------------------------ *
 * 八、查看模式切换：不可改节点保留先前选择
 * ------------------------------------------------------------------ */

document.getElementById("viewMode").addEventListener("change", (e) => {
  const prev = state.viewMode;
  state.viewMode = e.target.value;
  render();
  toast(`已切换到${state.viewMode === "lite" ? "精简版：仅基础节点可改，其余选择已保留" : "完整版：全部节点恢复可改"}（此前为${prev === "lite" ? "精简版" : "完整版"}）`);
});

/* ------------------------------------------------------------------ *
 * 九、搜索作用域浮层
 * ------------------------------------------------------------------ */

const popover = document.getElementById("scopePopover");
let popoverTarget = null;

function openScopePopover(node, allCount, matchCount, anchorEl) {
  popoverTarget = node.id;
  document.getElementById("scopeDesc").textContent =
    `分组「${node.name}」共有 ${allCount} 个可修改的后代叶节点，其中 ${matchCount} 个与搜索“${state.query}”匹配。`;
  document.getElementById("scopeMatchCount").textContent = matchCount;
  document.getElementById("scopeAllCount").textContent = allCount;
  popover.hidden = false;
  const r = anchorEl.getBoundingClientRect();
  const top = Math.min(r.bottom + 6, window.innerHeight - popover.offsetHeight - 12);
  const left = Math.min(r.left, window.innerWidth - popover.offsetWidth - 12);
  popover.style.top = `${Math.max(8, top)}px`;
  popover.style.left = `${Math.max(8, left)}px`;
}
function closePopover() { popover.hidden = true; popoverTarget = null; }

document.getElementById("scopeMatched").addEventListener("click", () => {
  if (popoverTarget) toggleGroup(popoverTarget, "matched");
  closePopover();
});
document.getElementById("scopeAll").addEventListener("click", () => {
  if (popoverTarget) toggleGroup(popoverTarget, "all");
  closePopover();
});
document.getElementById("scopeCancel").addEventListener("click", closePopover);
document.addEventListener("click", (e) => {
  if (!popover.hidden && !popover.contains(e.target)) closePopover();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !popover.hidden) closePopover();
});

/* ------------------------------------------------------------------ *
 * 十、设备方案：保存 / 载入 / 差异对比 / 持久化
 * ------------------------------------------------------------------ */

function snapshot(device) {
  return {
    version: CURRENT_VERSION,
    treeRevision: "v2",
    device,
    savedAt: new Date().toISOString(),
    selected: [...state.selected].sort(),
  };
}

function saveScheme(device) {
  const data = snapshot(device);
  state.saved[device] = data;
  try { localStorage.setItem(STORAGE_KEYS[device], JSON.stringify(data)); }
  catch { /* 隐私模式等场景降级为内存保存 */ }
  updateSchemeMeta();
  toast(`${device === "phone" ? "手机" : "桌面"}方案已保存（${data.selected.length} 个叶节点）`);
}

function loadScheme(device) {
  const data = state.saved[device];
  if (!data) { toast("该设备还没有保存过方案"); return; }
  const report = applySnapshot(data);
  render();
  showLoadReport(report, device);
}

/* 把方案数据应用到当前选择，返回载入报告（兼容旧版本/缺失节点） */
function applySnapshot(data) {
  const ids = Array.isArray(data.selected) ? data.selected : [];
  const valid = [], missing = [];
  for (const id of ids) {
    if (nodeById.has(id)) valid.push(id);
    else missing.push({ id, name: LEGACY_V1_NAMES[id] || "（名称未知）" });
  }
  state.selected = new Set(valid);
  state.expanded = new Set();
  state.focusId = null;
  return {
    total: ids.length,
    applied: valid.length,
    missing,
    fromVersion: data.version || 1,
    savedAt: data.savedAt,
    device: data.device,
  };
}

function updateSchemeMeta() {
  for (const device of ["phone", "desktop"]) {
    const meta = document.getElementById(`${device}Meta`);
    const data = state.saved[device];
    if (!data) { meta.textContent = "未保存"; continue; }
    const d = new Date(data.savedAt);
    meta.textContent = `${data.selected.length} 叶 · v${data.version} · ${d.toLocaleString("zh-CN", { hour12: false })}`;
  }
  document.getElementById("btnDiff").disabled =
    !(state.saved.phone && state.saved.desktop);
}

document.querySelectorAll("[data-save]").forEach((btn) =>
  btn.addEventListener("click", () => saveScheme(btn.dataset.save)));
document.querySelectorAll("[data-load]").forEach((btn) =>
  btn.addEventListener("click", () => loadScheme(btn.dataset.load)));

/* 启动时从 localStorage 恢复 */
function restoreSaved() {
  for (const device of ["phone", "desktop"]) {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS[device]);
      if (raw) state.saved[device] = JSON.parse(raw);
    } catch { /* ignore */ }
  }
  updateSchemeMeta();
}

/* —— 差异对比 —— */
document.getElementById("btnDiff").addEventListener("click", openDiff);
document.getElementById("btnCloseModal").addEventListener("click",
  () => document.getElementById("modalMask").hidden = true);
document.getElementById("onlyDiff").addEventListener("change", renderDiff);

function openDiff() {
  document.getElementById("modalMask").hidden = false;
  renderDiff();
}

function renderDiff() {
  const onlyDiff = document.getElementById("onlyDiff").checked;
  const phoneSet = new Set((state.saved.phone?.selected || []).filter((id) => nodeById.has(id)));
  const deskSet = new Set((state.saved.desktop?.selected || []).filter((id) => nodeById.has(id)));
  const union = [...new Set([...phoneSet, ...deskSet])].sort();

  const renderList = (set, other) => {
    const items = union
      .filter((id) => !onlyDiff || !other.has(id))
      .map((id) => {
        const onlyHere = set.has(id) && !other.has(id);
        return `<li class="${onlyHere ? "only-here" : ""}">
          <span>${nodeById.get(id).name}</span>
          <span class="path">${nodePath(id).split(" / ").slice(0, -1).join(" / ")}</span>
        </li>`;
      });
    return items.join("") || `<li><span class="empty-note">${onlyDiff ? "无差异" : "无选择"}</span></li>`;
  };

  document.getElementById("diffPhone").innerHTML = renderList(phoneSet, deskSet);
  document.getElementById("diffDesktop").innerHTML = renderList(deskSet, phoneSet);
  const pOnly = union.filter((id) => phoneSet.has(id) && !deskSet.has(id)).length;
  const dOnly = union.filter((id) => deskSet.has(id) && !phoneSet.has(id)).length;
  document.getElementById("diffCountPhone").textContent =
    `${phoneSet.size} 项 · 独有 ${pOnly}`;
  document.getElementById("diffCountDesktop").textContent =
    `${deskSet.size} 项 · 独有 ${dOnly}`;
}

/* ------------------------------------------------------------------ *
 * 十一、载入报告（缺失节点单独提示）
 * ------------------------------------------------------------------ */

function showLoadReport(report, device) {
  const body = document.getElementById("reportBody");
  document.getElementById("reportTitle").textContent =
    `载入报告 · ${device === "phone" ? "手机方案" : "桌面方案"}（来自 v${report.fromVersion}）`;
  body.innerHTML = `
    <div class="report-block">
      <p class="report-kv">保存时间：<b>${report.savedAt ? new Date(report.savedAt).toLocaleString("zh-CN", { hour12: false }) : "未知"}</b></p>
      <p class="report-kv">方案内引用节点 <b>${report.total}</b> 个，成功恢复 <b>${report.applied}</b> 个${
        report.fromVersion < CURRENT_VERSION ? `，已按 v${CURRENT_VERSION} 树结构迁移` : ""}。</p>
    </div>
    <div class="report-block">
      <h4>${report.missing.length ? `⚠️ 找不到的节点（${report.missing.length}，已跳过，不影响其余选择）` : "✅ 无缺失节点"}</h4>
      ${report.missing.length
        ? `<ul class="report-list">${report.missing.map((m) =>
            `<li><code>${m.id}</code> — ${m.name}</li>`).join("")}</ul>`
        : ""}
    </div>
    <div class="report-block">
      <h4>当前模式下仍有效 / 待补齐</h4>
      <p class="report-kv">可编辑选中项 <b>${activeSelectedLeaves().length}</b> 个；因查看模式隐藏而保留 <b>${retainedLeaves().length}</b> 个（切回完整版即可补齐）。</p>
    </div>`;
  document.getElementById("reportMask").hidden = false;
}
document.getElementById("btnCloseReport").addEventListener("click",
  () => document.getElementById("reportMask").hidden = true);

/* ------------------------------------------------------------------ *
 * 十二、导入 / 导出（导出可核对实际叶节点集合）
 * ------------------------------------------------------------------ */

function currentExport() {
  return {
    version: CURRENT_VERSION,
    treeRevision: "v2",
    exportedAt: new Date().toISOString(),
    viewMode: state.viewMode,
    selectedCount: state.selected.size,
    selected: [...state.selected].sort(),
    leaves: selectedLeaves().map((lf) => ({
      id: lf.id,
      name: lf.name,
      path: nodePath(lf.id),
      editableInCurrentMode: nodeEditable(lf),
    })),
  };
}

document.getElementById("btnExport").addEventListener("click", () => {
  const data = currentExport();
  const text = JSON.stringify(data, null, 2);
  document.getElementById("ioText").value = text;
  try {
    const blob = new Blob([text], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `manual-selection-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  } catch { /* 非浏览器环境忽略自动下载 */ }
  toast(`已导出 ${data.selectedCount} 个实际叶节点，JSON 内含完整路径可核对`);
});

document.getElementById("btnImport").addEventListener("click", () => {
  const text = document.getElementById("ioText").value.trim();
  if (!text) { toast("请先在文本框粘贴方案 JSON"); return; }
  let data;
  try { data = JSON.parse(text); }
  catch (err) { toast("JSON 解析失败：" + err.message); return; }
  const report = applySnapshot(data);
  render();
  showLoadReport(report, data.device || "imported");
});

document.getElementById("importFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById("ioText").value = reader.result;
    document.getElementById("btnImport").click();
  };
  reader.readAsText(file);
  e.target.value = "";
});

/* ------------------------------------------------------------------ *
 * 十三、固定演示数据 / 重置
 * ------------------------------------------------------------------ */

document.getElementById("btnDemo").addEventListener("click", () => {
  state.selected = new Set(DEMO_SELECTION);
  state.expanded = new Set(["ch1", "ch1-3", "ch2", "ch2-2", "ch4", "ch4-3", "ch4-3-2"]);
  state.viewMode = "lite";
  document.getElementById("viewMode").value = "lite";
  state.query = "";
  state.matchSet = null;
  state.visibleLeaves = null;
  document.getElementById("searchInput").value = "";
  state.focusId = "ch2-2";
  updateSearchStat();
  render();
  toast("已载入固定演示：精简版下可见隐藏选中项、部分选分组；另可用“载入 v1 旧方案”验证恢复");
});

document.getElementById("btnReset").addEventListener("click", () => {
  state.selected = new Set();
  render();
  toast("已清空当前选择（设备方案不受影响）");
});

/* ------------------------------------------------------------------ *
 * 十四、v1 旧方案载入
 * ------------------------------------------------------------------ */

document.getElementById("btnLegacy").addEventListener("click", () => {
  const report = applySnapshot(LEGACY_V1_SCHEME);
  render();
  showLoadReport(report, "phone");
});

/* ------------------------------------------------------------------ *
 * 十五、杂项 & 启动
 * ------------------------------------------------------------------ */

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

document.getElementById("searchInput").addEventListener("input", (e) => applySearch(e.target.value));

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".tab-pane").forEach((p) =>
      p.classList.toggle("active", p.dataset.pane === tab.dataset.tab));
  });
});

/* 点击遮罩关闭弹层 */
document.getElementById("modalMask").addEventListener("click", (e) => {
  if (e.target.id === "modalMask") e.currentTarget.hidden = true;
});
document.getElementById("reportMask").addEventListener("click", (e) => {
  if (e.target.id === "reportMask") e.currentTarget.hidden = true;
});

restoreSaved();
// 默认展开第一层，方便看到树结构
for (const r of TREE) state.expanded.add(r.id);
state.focusId = TREE[0].id;
render();

/* 暴露给自动化测试 / 控制台核对 */
window.__app = { state, TREE, nodeById, leavesUnder, selectedLeaves, currentExport, applySnapshot };
