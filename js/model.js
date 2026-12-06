/*
 * 枝条模型与剪枝引擎（纯逻辑，无 DOM 依赖）
 *
 * 设计要点：
 * - 树本身不可变，剪口只作为数据记录存在；任何修剪结果都由 evaluate() 即时派生。
 *   因此“撤销整次提交”就是拿掉该批剪口记录后重新求值，原枝长度、挂牌位置、
 *   交点保留选择都会随重算原样恢复。
 * - 枝条上的所有位置一律用长度比例 ratio（0=根端，1=枝尖）表达，绝对位置 = ratio * length。
 * - 剪口 junction 选项仅在剪口比例与某条子枝的接入比例重合（交点）时有意义：
 *   junction[childId] === true 表示保留该交点处的子枝，默认整枝去除。
 */
(function (global) {
  'use strict';

  const EPS = 1e-9;

  let uidCounter = 0;
  function uid(prefix) {
    uidCounter += 1;
    return prefix + '_' + Date.now().toString(36) + '_' + uidCounter;
  }

  let cutSeq = 0;

  function makeBranch(partial) {
    return Object.assign(
      {
        id: uid('b'),
        label: '',
        parentId: null,
        attachRatio: 0, // 接入父枝的比例
        length: 5,
        relAngle: 0, // 相对父枝方向的夹角（度），仅绘图用
        tags: [], // {id,label,ratio}
      },
      partial
    );
  }

  function makeTag(partial) {
    return Object.assign({ id: uid('t'), label: '', ratio: 0.5 }, partial);
  }

  function makeCut(partial) {
    cutSeq += 1;
    return Object.assign(
      {
        id: uid('c'),
        branchId: null,
        ratio: 0.5,
        junction: {}, // { [childBranchId]: true=保留 }
        createdAt: cutSeq,
      },
      partial
    );
  }

  /** 第 5 条固定示例：主枝长 10，子枝接在 4 与 7，挂牌在 3 与 8 */
  function createDemoTree() {
    const trunk = makeBranch({ label: '主干', length: 10, relAngle: 0 });
    const b4 = makeBranch({
      label: '子枝·4',
      parentId: trunk.id,
      attachRatio: 0.4,
      length: 6,
      relAngle: -32,
    });
    const b7 = makeBranch({
      label: '子枝·7',
      parentId: trunk.id,
      attachRatio: 0.7,
      length: 5,
      relAngle: 36,
    });
    trunk.tags.push(
      makeTag({ label: '牌·3', ratio: 0.3 }),
      makeTag({ label: '牌·8', ratio: 0.8 })
    );
    return {
      name: '固定示例（主枝10）',
      rootId: trunk.id,
      nextId: 1,
      branches: Object.fromEntries([[trunk.id, trunk], [b4.id, b4], [b7.id, b7]]),
    };
  }

  /** 多层分枝示例，用来演示隔代整枝去除与多层挂牌 */
  function createMultiLevelTree() {
    const tree = createDemoTree();
    const trunk = tree.branches[tree.rootId];
    const b4 = Object.values(tree.branches).find((b) => b.parentId === trunk.id && b.attachRatio === 0.4);
    const b7 = Object.values(tree.branches).find((b) => b.parentId === trunk.id && b.attachRatio === 0.7);

    const g1 = makeBranch({
      label: '孙枝·4-1',
      parentId: b4.id,
      attachRatio: 0.5,
      length: 4,
      relAngle: -28,
    });
    g1.tags.push(makeTag({ label: '牌·孙', ratio: 0.6 }));
    b4.tags.push(makeTag({ label: '牌·4枝', ratio: 0.35 }));

    const g2 = makeBranch({
      label: '孙枝·7-1',
      parentId: b7.id,
      attachRatio: 0.6,
      length: 3,
      relAngle: 30,
    });
    b7.tags.push(makeTag({ label: '牌·7枝', ratio: 0.5 }));

    Object.assign(tree.branches, { [g1.id]: g1, [g2.id]: g2 });
    tree.name = '多层分枝示例';
    return tree;
  }

  function childrenIndex(tree) {
    const map = new Map();
    for (const b of Object.values(tree.branches)) {
      if (!map.has(b.parentId)) map.set(b.parentId, []);
      map.get(b.parentId).push(b);
    }
    return map;
  }

  function depthIndex(tree) {
    const depths = new Map();
    const walk = (id, d) => {
      depths.set(id, d);
      const b = tree.branches[id];
      if (!b) return;
      for (const ch of Object.values(tree.branches)) {
        if (ch.parentId === id) walk(ch.id, d + 1);
      }
    };
    walk(tree.rootId, 0);
    return depths;
  }

  function collectSubtree(tree, branchId) {
    const out = [];
    const stack = [branchId];
    while (stack.length) {
      const id = stack.pop();
      const b = tree.branches[id];
      if (!b) continue;
      out.push(b);
      for (const ch of Object.values(tree.branches)) {
        if (ch.parentId === id) stack.push(ch.id);
      }
    }
    return out;
  }

  /** 从根到该枝的名称路径，用于解释“剪口所属枝为何已不存在” */
  function branchPath(tree, branchId) {
    const names = [];
    let cur = tree.branches[branchId];
    while (cur) {
      names.unshift(cur.label || cur.id);
      cur = cur.parentId ? tree.branches[cur.parentId] : null;
    }
    return names.join(' / ');
  }

  /**
   * 剪枝求值。cuts 为当前方案的全部剪口（草稿或已提交均可），返回每个剪口的状态、
   * 每个剪口实际带走的枝/牌，以及整树的保留与去除清单。
   *
   * 剪口状态：
   * - effective 生效：真正截断枝条
   * - covered   被覆盖：枝还在，但落点已被同一枝上更靠根的生效剪口截掉（标记仍显示，不重复计数）
   * - blocked   已失效：剪口所在枝已被祖先剪口整枝删除
   */
  function evaluate(tree, cuts) {
    const children = childrenIndex(tree);
    const depths = depthIndex(tree);

    const removedBranchIds = new Set();
    const removedTagIds = new Set();
    const remainingRatio = new Map(); // branchId -> 保留段末端比例（默认 1）
    const status = new Map(); // cutId -> {state, reason}
    const effects = new Map(); // cutId -> {branchIds:[], tagIds:[]}
    const removedByCutOrder = []; // 剪口 id，按实际生效顺序

    const sorted = cuts.slice().sort((a, b) => {
      const da = depths.get(a.branchId);
      const db = depths.get(b.branchId);
      if (da !== db) return da - db; // 先处理祖先枝，保证子枝剪口能被判为 blocked
      if (a.ratio !== b.ratio) return a.ratio - b.ratio;
      // 同枝同点：先到的剪口先生效，后到的才是“被覆盖”
      const ta = a.createdAt || 0;
      const tb = b.createdAt || 0;
      if (ta !== tb) return ta - tb;
      return a.id < b.id ? -1 : 1;
    });

    const removeSubtree = (branchId, effect) => {
      for (const d of collectSubtree(tree, branchId)) {
        removedBranchIds.add(d.id);
        effect.branchIds.push(d.id);
        for (const t of d.tags) {
          if (!removedTagIds.has(t.id)) {
            removedTagIds.add(t.id);
            effect.tagIds.push(t.id);
          }
        }
      }
    };

    for (const cut of sorted) {
      const b = tree.branches[cut.branchId];
      const effect = { branchIds: [], tagIds: [] };
      effects.set(cut.id, effect);

      if (!b) {
        status.set(cut.id, { state: 'blocked', reason: 'branch-missing' });
        continue;
      }
      if (removedBranchIds.has(b.id)) {
        status.set(cut.id, { state: 'blocked', reason: 'branch-removed' });
        continue;
      }

      const cur = remainingRatio.has(b.id) ? remainingRatio.get(b.id) : 1;
      if (remainingRatio.has(b.id) && cut.ratio >= cur - EPS) {
        // 同一枝上已有更靠根（或同点）的生效剪口，本剪口被覆盖
        status.set(cut.id, {
          state: 'covered',
          reason: Math.abs(cut.ratio - cur) <= EPS ? 'same-point' : 'beyond-stub',
        });
        continue;
      }
      if (cut.ratio > cur + EPS) {
        status.set(cut.id, { state: 'covered', reason: 'beyond-stub' });
        continue;
      }

      // 生效剪口
      status.set(cut.id, { state: 'effective', reason: null });
      removedByCutOrder.push(cut.id);
      const r = cut.ratio;

      // 本枝上比例 > r 的挂牌摘除；== r 的挂牌留在切面上，保留
      for (const t of b.tags) {
        if (t.ratio > r + EPS && !removedTagIds.has(t.id)) {
          removedTagIds.add(t.id);
          effect.tagIds.push(t.id);
        }
      }

      // 子枝：接入点 > r 整枝去除；== r 为交点，按 junction 选择；< r 不受影响
      for (const ch of children.get(b.id) || []) {
        if (removedBranchIds.has(ch.id)) continue;
        if (ch.attachRatio > r + EPS) {
          removeSubtree(ch.id, effect);
        } else if (Math.abs(ch.attachRatio - r) <= EPS) {
          const keep = cut.junction && cut.junction[ch.id] === true;
          if (!keep) removeSubtree(ch.id, effect);
        }
      }

      remainingRatio.set(b.id, Math.min(cur, r));
    }

    const retainedTips = [];
    const retainedTags = [];
    const removedTags = [];
    for (const b of Object.values(tree.branches)) {
      if (!removedBranchIds.has(b.id)) {
        const ratio = remainingRatio.has(b.id) ? remainingRatio.get(b.id) : 1;
        retainedTips.push({
          branchId: b.id,
          ratio,
          remainingLength: ratio * b.length,
          originalLength: b.length,
        });
      }
      for (const t of b.tags) {
        const row = { tagId: t.id, branchId: b.id, label: t.label, ratio: t.ratio };
        if (removedTagIds.has(t.id)) removedTags.push(row);
        else retainedTags.push(row);
      }
    }

    return {
      status,
      effects,
      removedBranchIds,
      removedTagIds,
      remainingRatio,
      retainedTips,
      retainedTags,
      removedTags,
      removedByCutOrder,
    };
  }

  /** 落点预检：返回 blocked/covered 解释，供界面在加入草稿前提示 */
  function inspectPlacement(tree, cuts, branchId, ratio) {
    const trial = makeCut({ branchId, ratio });
    const result = evaluate(tree, cuts.concat(trial));
    const st = result.status.get(trial.id);
    return { trialId: trial.id, state: st.state, reason: st.reason, result };
  }

  /** 找出是哪条生效剪口整枝删除了给定枝（用于 blocked 解释文案） */
  function findRemovingCut(tree, cuts, branchId) {
    const result = evaluate(tree, cuts);
    for (const cut of cuts) {
      const eff = result.effects.get(cut.id);
      if (eff && eff.branchIds.includes(branchId)) return { cut, result };
    }
    return { cut: null, result };
  }

  const api = {
    EPS,
    uid,
    makeBranch,
    makeTag,
    makeCut,
    createDemoTree,
    createMultiLevelTree,
    childrenIndex,
    collectSubtree,
    branchPath,
    evaluate,
    inspectPlacement,
    findRemovingCut,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.TreeModel = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
