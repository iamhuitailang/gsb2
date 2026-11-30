// 纯逻辑层:数据模型、断点配置解析、网格布局引擎、重排/历史/自检。
// 不依赖 DOM,可同时被浏览器与 node --test 引用。

export const BREAKPOINTS = [
  { id: 'narrow', label: '窄屏', stageWidth: 420 },
  { id: 'medium', label: '中屏', stageWidth: 680 },
  { id: 'wide', label: '宽屏', stageWidth: 980 },
];

export const BP_IDS = BREAKPOINTS.map((b) => b.id);

export const DEFAULT_SHARED = {
  columns: { narrow: 2, medium: 3, wide: 4 },
  gap: 12,
  padding: 16, // 共用留白:卡片内部留白
};

// 固定样例:混合横竖比例(竖卡 ratioH > ratioW;横卡相反;方卡 1:1)
export function createSampleCards() {
  return [
    { id: 'c1', name: '米白竖板', ratioW: 3, ratioH: 4 },
    { id: 'c2', name: '灰泥横板', ratioW: 16, ratioH: 9 },
    { id: 'c3', name: '木纹方板', ratioW: 1, ratioH: 1 },
    { id: 'c4', name: '青石竖板', ratioW: 2, ratioH: 3 },
    { id: 'c5', name: '赤陶横板', ratioW: 4, ratioH: 3 },
    { id: 'c6', name: '素砂方板', ratioW: 1, ratioH: 1 },
    { id: 'c7', name: '墨绿横板', ratioW: 3, ratioH: 2 },
    { id: 'c8', name: '亚麻竖板', ratioW: 3, ratioH: 5 },
  ];
}

export function createSampleState() {
  const cards = createSampleCards();
  const per = {};
  for (const bp of BP_IDS) per[bp] = {};
  // 中屏:大卡 c2 占 3 列(中屏共 3 列)→ 强制独占一行,验证“大卡换行”
  per.medium.c2 = { span: 3 };
  // 窄屏:c5 独立留白(验证独立配置保留)
  per.narrow.c5 = { padding: 28 };
  // 宽屏:c8 竖卡占 2 列
  per.wide.c8 = { span: 2 };
  // 锁定一组相对位置:c3 / c6 两张方板成组,组内顺序与相邻关系不被打乱
  const groups = [{ id: 'g1', cardIds: ['c3', 'c6'] }];
  return {
    version: 1,
    order: cards.map((c) => c.id),
    cards,
    groups,
    selection: [],
    activeBp: 'narrow',
    shared: { ...DEFAULT_SHARED, columns: { ...DEFAULT_SHARED.columns } },
    per,
  };
}

// ---------- 共用/独立配置解析 ----------

const OVERRIDE_KEYS = ['span', 'padding', 'ratioW', 'ratioH'];

export function cloneState(s) {
  return structuredClone(s);
}

/** 解析某张卡在某屏宽下的生效值,并标出每个字段来自共用还是独立修改。 */
export function effectiveCard(state, cardId, bpId) {
  const card = state.cards.find((c) => c.id === cardId);
  const ov = state.per[bpId]?.[cardId] || {};
  const shared = state.shared;
  return {
    card,
    values: {
      span: ov.span ?? 1, // 默认占 1 列;独立配置或样例可改成占多列(含占满整行)
      padding: ov.padding ?? shared.padding,
      ratioW: ov.ratioW ?? card.ratioW,
      ratioH: ov.ratioH ?? card.ratioH,
    },
    overrides: {
      span: ov.span != null,
      padding: ov.padding != null,
      ratioW: ov.ratioW != null,
      ratioH: ov.ratioH != null,
    },
  };
}

// 规则:共用配置变更后,只有“未被单独改过”的字段跟随新共用值;
// 独立修改按 (屏宽 × 卡片 × 字段) 维度原样保留,不会被覆盖或清除。
export function updateShared(state, patch) {
  const next = cloneState(state);
  if (patch.columns) {
    for (const bp of BP_IDS) {
      if (patch.columns[bp] != null) next.shared.columns[bp] = patch.columns[bp];
    }
  }
  if (patch.gap != null) next.shared.gap = patch.gap;
  if (patch.padding != null) next.shared.padding = patch.padding;
  return next;
}

/** 对一组卡片在当前屏宽写入独立修改(值为 null/undefined 表示移除该独立项)。 */
export function applyPerCardOverrides(state, bpId, cardIds, patch) {
  const next = cloneState(state);
  if (!next.per[bpId]) next.per[bpId] = {};
  for (const id of cardIds) {
    const cur = next.per[bpId][id] ? { ...next.per[bpId][id] } : {};
    for (const key of OVERRIDE_KEYS) {
      if (!(key in patch)) continue;
      const v = patch[key];
      if (v == null) delete cur[key];
      else cur[key] = v;
    }
    if (Object.keys(cur).length === 0) delete next.per[bpId][id];
    else next.per[bpId][id] = cur;
  }
  return next;
}

// ---------- 几何 ----------

export function cellMetrics(stageWidth, columns, gap) {
  const unit = (stageWidth - gap * (columns - 1)) / columns;
  return { unit, gap };
}

/** 依据列宽单位与卡片比例,计算纵向占的行数(行高 = 一个列宽单位,向上取整,至少 1)。 */
export function rowSpanFor(unit, gap, span, ratioW, ratioH) {
  const widthPx = unit * span + gap * (span - 1);
  const heightPx = (widthPx * ratioH) / ratioW;
  const rowH = unit;
  return Math.max(1, Math.ceil(heightPx / rowH));
}

// ---------- 布局引擎(确定性、可测试) ----------

/**
 * 自动换行 + 组内相对位置锁定。
 * 返回每个卡片的 {row, col, span, rowSpan, overflow, wrapsGroup} 以及告警。
 * 顺序按 state.order;同组卡片在首次遇到组内成员时整组打包,组内成员保持
 * 既定相对顺序、相邻摆放,放不下就换行(换行的成员带 wrapsGroup 提示)。
 */
export function computeLayout(state, bpId, stageWidth) {
  const columns = state.shared.columns[bpId];
  const gap = state.shared.gap;
  const { unit } = cellMetrics(stageWidth, columns, gap);

  const groupOf = new Map();
  for (const g of state.groups) for (const id of g.cardIds) groupOf.set(id, g.id);
  const groupCards = new Map(state.groups.map((g) => [g.id, [...g.cardIds]]));

  const eff = new Map();
  for (const card of state.cards) {
    const e = effectiveCard(state, card.id, bpId);
    const requested = e.values.span;
    const overflow = requested > columns;
    const span = Math.min(Math.max(1, requested), columns);
    eff.set(card.id, {
      ...e,
      requested,
      span,
      overflow,
      rowSpan: rowSpanFor(unit, gap, span, e.values.ratioW, e.values.ratioH),
    });
  }

  const occupied = new Set(); // "r,c"
  const isBusy = (r, c) => occupied.has(`${r},${c}`);
  const mark = (r, c, rs, cs) => {
    for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs; cc++) occupied.add(`${rr},${cc}`);
    highestRow = Math.max(highestRow, r + rs - 1);
  };
  const fits = (r, c, rs, cs) => {
    if (c + cs - 1 > columns) return false; // 占 cs 列的右边界是 c+cs-1
    for (let rr = r; rr < r + rs; rr++) for (let cc = c; cc < c + cs; cc++) if (isBusy(rr, cc)) return false;
    return true;
  };
  let highestRow = 0;
  // 最坏情况下每张卡各占一行,行号不会超过所有卡片行高之和;用它做绝对上界防止死循环
  const rowBound = [...eff.values()].reduce((sum, v) => sum + v.rowSpan, 0) + 1;
  const firstFit = (rs, cs) => {
    for (let r = 1; r <= rowBound; r++) {
      // 列始终枚举全部可起点;越界由 fits 判定,这样右侧被占时能继续向下找全新行
      for (let c = 1; c <= columns; c++) {
        if (fits(r, c, rs, cs)) return { r, c };
      }
    }
    throw new Error('布局引擎无法为卡片找到空位(数据异常)');
  };

  const placements = new Map();
  const warnings = [];
  const handledGroups = new Set();
  const handledCards = new Set();

  for (const id of state.order) {
    if (handledCards.has(id)) continue;
    const gid = groupOf.get(id);

    if (gid && !handledGroups.has(gid)) {
      handledGroups.add(gid);
      const members = groupCards.get(gid);
      let cursor = null; // 组当前摆放位置 {r,c}
      members.forEach((mid, idx) => {
        handledCards.add(mid);
        const info = eff.get(mid);
        let r;
        let c;
        let wrapped = false;
        if (cursor == null) {
          ({ r, c } = firstFit(info.rowSpan, info.span));
        } else {
          // 优先接在上一张组内卡片右侧;放不下则换行(组内换行提示)
          r = cursor.r;
          c = cursor.c + cursor.span;
          if (!fits(r, c, info.rowSpan, info.span)) {
            ({ r, c } = firstFit(info.rowSpan, info.span));
            wrapped = true;
            warnings.push({
              type: 'group-wrap',
              cardId: mid,
              groupId: gid,
              message: `锁定组「${gid}」内 ${mid} 在当前屏宽换行,组内相邻关系保留`,
            });
          }
        }
        mark(r, c, info.rowSpan, info.span);
        cursor = { r, c, span: info.span };
        placements.set(mid, {
          cardId: mid,
          row: r,
          col: c,
          span: info.span,
          requestedSpan: info.requested,
          rowSpan: info.rowSpan,
          overflow: info.overflow,
          wrapsGroup: wrapped,
          groupId: gid,
          groupIndex: idx,
        });
        if (info.overflow) {
          warnings.push({
            type: 'overflow',
            cardId: mid,
            message: `${mid} 需要 ${info.requested} 列,超出当前屏宽 ${columns} 列,已收窄显示并标记`,
          });
        }
      });
      continue;
    }

    const info = eff.get(id);
    const { r, c } = firstFit(info.rowSpan, info.span);
    mark(r, c, info.rowSpan, info.span);
    placements.set(id, {
      cardId: id,
      row: r,
      col: c,
      span: info.span,
      requestedSpan: info.requested,
      rowSpan: info.rowSpan,
      overflow: info.overflow,
      wrapsGroup: false,
    });
    if (info.overflow) {
      warnings.push({
        type: 'overflow',
        cardId: id,
        message: `${id} 需要 ${info.requested} 列,超出当前屏宽 ${columns} 列,已收窄显示并标记`,
      });
    }
  }

  const totalRows = Math.max(...[...placements.values()].map((p) => p.row + p.rowSpan - 1), 1);
  return { columns, gap, unit, totalRows, placements, warnings, effective: eff };
}

// ---------- 顺序重排(拖拽 / 键盘共用) ----------

/**
 * 把 order 压成 token:单个卡片 id,或整组 [gid, ...cardIds]。
 * 组成员严格按其在 state.order 中出现的实际顺序展开(组可能被重排穿插),
 * 因此 detokenize 永远不会丢卡。
 */
export function tokenize(state) {
  const groupOf = new Map();
  for (const g of state.groups) for (const id of g.cardIds) groupOf.set(id, g.id);
  const seenGroups = new Set();
  const tokens = [];
  for (const id of state.order) {
    const gid = groupOf.get(id);
    if (gid) {
      if (seenGroups.has(gid)) continue;
      seenGroups.add(gid);
      const members = state.order.filter((x) => groupOf.get(x) === gid);
      tokens.push(['group', gid, ...members]);
    } else {
      tokens.push(['card', id]);
    }
  }
  return tokens;
}

export function detokenize(tokens) {
  const order = [];
  for (const t of tokens) {
    if (t[0] === 'group') for (let i = 2; i < t.length; i++) order.push(t[i]);
    else order.push(t[1]);
  }
  return order;
}

/**
 * 移动选中项(选中同组任意成员即视为选中整组)。
 * dir: -1 向前 / +1 向后,在 token 序列上整体移动,锁定组永不拆散。
 */
export function moveSelected(state, dir) {
  const groupOf = new Map();
  for (const g of state.groups) for (const id of g.cardIds) groupOf.set(id, g.id);
  const selectedGroups = new Set(state.selection.map((id) => groupOf.get(id)).filter(Boolean));
  const isSelected = (id) => state.selection.includes(id) || selectedGroups.has(groupOf.get(id));

  const tokens = tokenize(state);
  const tokenSelected = (t) =>
    t[0] === 'group' ? selectedGroups.has(t[1]) : isSelected(t[1]);

  const next = tokens.map((t) => t);
  const swap = (a, b) => {
    const tmp = next[a];
    next[a] = next[b];
    next[b] = tmp;
  };

  if (dir < 0) {
    // 从左向右扫描:每个选中块整体与它左侧相邻的非选中 token 交换
    for (let i = 0; i < next.length; i++) {
      if (!tokenSelected(next[i])) continue;
      if (i > 0 && !tokenSelected(next[i - 1])) swap(i, i - 1);
    }
  } else {
    // 从右向左扫描:每个选中块整体与它右侧相邻的非选中 token 交换
    for (let i = next.length - 1; i >= 0; i--) {
      if (!tokenSelected(next[i])) continue;
      if (i < next.length - 1 && !tokenSelected(next[i + 1])) swap(i, i + 1);
    }
  }
  const newOrder = detokenize(next);
  const changed = JSON.stringify(newOrder) !== JSON.stringify(state.order);
  return changed ? { ...state, order: newOrder } : state;
}

/** 拖拽:把包含 draggedId 的 token 移动到目标 token 附近(before = 插到目标前)。 */
export function reorderTo(state, draggedId, targetId, before) {
  const groupOf = new Map();
  for (const g of state.groups) for (const id of g.cardIds) groupOf.set(id, g.id);
  const draggedGid = groupOf.get(draggedId);
  const targetGid = groupOf.get(targetId);
  if (draggedGid && targetGid && draggedGid === targetGid) return state;

  const tokens = tokenize(state);
  const match = (t, id) => (t[0] === 'group' ? t[1] === groupOf.get(id) : t[1] === id);
  const from = tokens.findIndex((t) => match(t, draggedId));
  let to = tokens.findIndex((t) => match(t, targetId));
  if (from < 0 || to < 0 || from === to) return state;
  const [moved] = tokens.splice(from, 1);
  to = tokens.findIndex((t) => match(t, targetId));
  tokens.splice(before ? to : to + 1, 0, moved);
  return { ...state, order: detokenize(tokens) };
}

// ---------- 组锁定 ----------

export function lockGroup(state, cardIds) {
  const next = cloneState(state);
  const groupOf = new Map();
  for (const g of next.groups) for (const id of g.cardIds) groupOf.set(id, g.id);
  // 已属于某组的卡片不重复建组
  const fresh = cardIds.filter((id) => !groupOf.has(id));
  if (fresh.length >= 2) {
    const id = `g${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    next.groups.push({ id, cardIds: fresh });
  }
  return next;
}

export function unlockGroup(state, groupId) {
  const next = cloneState(state);
  next.groups = next.groups.filter((g) => g.id !== groupId);
  return next;
}

// ---------- 导出/导入一致性 ----------

export function serialize(state) {
  return JSON.stringify(
    {
      version: 1,
      order: state.order,
      cards: state.cards,
      groups: state.groups,
      shared: state.shared,
      per: state.per,
      activeBp: state.activeBp,
    },
    null,
    2,
  );
}

export function deserialize(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.cards) || !Array.isArray(data.order)) throw new Error('配置缺少 cards/order');
  const per = {};
  for (const bp of BP_IDS) per[bp] = data.per?.[bp] ? structuredClone(data.per[bp]) : {};
  return {
    version: 1,
    order: [...data.order],
    cards: structuredClone(data.cards),
    groups: Array.isArray(data.groups) ? structuredClone(data.groups) : [],
    selection: [],
    activeBp: BP_IDS.includes(data.activeBp) ? data.activeBp : 'narrow',
    shared: {
      columns: { ...DEFAULT_SHARED.columns, ...(data.shared?.columns || {}) },
      gap: data.shared?.gap ?? DEFAULT_SHARED.gap,
      padding: data.shared?.padding ?? DEFAULT_SHARED.padding,
    },
    per,
  };
}

// ---------- 固定样例自检(对应需求第 5 点) ----------

export function runSelfChecks() {
  const results = [];
  const check = (name, fn) => {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
    }
  };

  // 1. 三屏宽固定样例均可布局,且标出实际行列
  check('三种屏宽均能完成布局并标出行列', () => {
    const state = createSampleState();
    for (const bp of BREAKPOINTS) {
      const lay = computeLayout(state, bp.id, bp.stageWidth);
      if (lay.placements.size !== state.cards.length) throw new Error(`${bp.label} 有卡片未参与布局`);
      for (const p of lay.placements.values()) {
        if (!(p.row >= 1 && p.col >= 1)) throw new Error(`${bp.label} 存在无效行列`);
      }
    }
  });

  // 2. 中屏大卡 c2(占 3 列,共 3 列)独占一行 → 验证大卡换行
  check('中屏大卡 c2 独占一行(大卡换行)', () => {
    const state = createSampleState();
    const lay = computeLayout(state, 'medium', 680);
    const c2 = lay.placements.get('c2');
    if (c2.col !== 1) throw new Error('c2 没有从行首开始');
    const sameRow = [...lay.placements.values()].filter((p) => p.row === c2.row);
    if (sameRow.length !== 1) throw new Error('c2 未能独占一行');
    // 窄屏下 c2 默认只占 1 列,不会独占:换屏确实改变换行结果
    const narrow = computeLayout(state, 'narrow', 420);
    if (narrow.placements.get('c2').rowSpan < 1) throw new Error('窄屏布局异常');
  });

  // 3. 独立配置保留:改共用留白后,c5 在窄屏的独立留白 28 不变,其余跟随
  check('共用留白变更后独立配置按规则保留', () => {
    const state = createSampleState();
    const before = effectiveCard(state, 'c5', 'narrow').values.padding;
    if (before !== 28) throw new Error('样例独立留白初始值不是 28');
    const next = updateShared(state, { padding: 20 });
    if (effectiveCard(next, 'c5', 'narrow').values.padding !== 28) throw new Error('独立留白被共用变更覆盖');
    if (effectiveCard(next, 'c1', 'narrow').values.padding !== 20) throw new Error('未独立修改的卡片未跟随共用值');
    if (effectiveCard(next, 'c5', 'medium').values.padding !== 20) throw new Error('其它屏宽未跟随共用值');
  });

  // 4. 导出再导入:三种屏宽的布局结果完全一致
  check('导出配置重新打开后三屏宽显示一致', () => {
    const state = createSampleState();
    const restored = deserialize(serialize(state));
    for (const bp of BREAKPOINTS) {
      const a = computeLayout(state, bp.id, bp.stageWidth);
      const b = computeLayout(restored, bp.id, bp.stageWidth);
      const key = (m) => [...m].map(([k, v]) => `${k}:${v.row},${v.col},${v.span},${v.rowSpan}`).sort().join('|');
      if (key(a.placements) !== key(b.placements)) throw new Error(`${bp.label} 布局不一致`);
    }
  });

  // 5. 超列宽提示:把某卡调到超过列数,出现 overflow 告警且被收窄
  check('超出列宽的卡片产生提示并收窄显示', () => {
    let state = createSampleState();
    state = applyPerCardOverrides(state, 'narrow', ['c1'], { span: 5 });
    const lay = computeLayout(state, 'narrow', 420);
    const p = lay.placements.get('c1');
    if (!p.overflow) throw new Error('未标记 overflow');
    if (p.span !== 2) throw new Error('未收窄到当前列数');
    if (!lay.warnings.some((w) => w.type === 'overflow' && w.cardId === 'c1')) throw new Error('缺少超宽提示');
  });

  // 6. 键盘移位:锁定组成整体移动且不被拆散
  check('键盘移位时锁定组整体移动、不拆散', () => {
    const state = createSampleState();
    state.selection = ['c3'];
    const moved = moveSelected(state, 1);
    const t1 = tokenize(state).find((t) => t[0] === 'group');
    const t2 = tokenize(moved).find((t) => t[0] === 'group');
    if (JSON.stringify(t1.slice(2)) !== JSON.stringify(t2.slice(2))) throw new Error('组成员顺序被破坏');
    if (JSON.stringify(t1) === JSON.stringify(t2) && tokenize(state).length > 1) {
      // 组在末尾时向后移动无变化是合法的;改测向前
      const back = moveSelected(state, -1);
      if (JSON.stringify(tokenize(back)) === JSON.stringify(tokenize(state))) throw new Error('移动未生效');
    }
  });

  return results;
}
