/*
 * imposition.js — 折页/成册核心逻辑(纯函数,无副作用)
 *
 * 模型:
 *  - 一张纸(state.sheets[i])有正/反两面,每面是 rows×cols 的格子。
 *  - 每个格子的一"面"是一个页面槽位(slot),槽位里放一个页面 id 或 null(空白)。
 *  - 背面格子以"从背面看"的坐标存储(即印刷工翻看纸张后看到的布局)。
 *  - 阅读顺序由折叠模拟得出:按折法把纸折成一叠,再按装订边方向逐层翻页。
 *  - 备注/颜色挂在页面对象上,页面怎么移动,备注跟着走。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IMP = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PALETTE = [
    '#e63946', '#f4a261', '#e9c46a', '#2a9d8f', '#457b9d', '#8d5bd6',
    '#ef476f', '#06d6a0', '#118ab2', '#f78c6b', '#6a994e', '#bc4749',
  ];

  const LAYOUTS = {
    '1x2': { rows: 1, cols: 2, label: '每面 2 格(1×2)' },
    '2x2': { rows: 2, cols: 2, label: '每面 4 格(2×2)' },
  };

  // 折法预设:ops 依次执行;move 表示哪一半折到另一半的"后面"(底下)
  const FOLD_PRESETS = {
    'vL':    { label: '对折 · 左半折到右半后',        layouts: ['1x2'], ops: [{ axis: 'v', move: 'left' }] },
    'vR':    { label: '对折 · 右半折到左半后',        layouts: ['1x2'], ops: [{ axis: 'v', move: 'right' }] },
    'vL_hT': { label: '先纵折(左包右) · 再横折(上包下)', layouts: ['2x2'], ops: [{ axis: 'v', move: 'left' }, { axis: 'h', move: 'top' }] },
    'vL_hB': { label: '先纵折(左包右) · 再横折(下包上)', layouts: ['2x2'], ops: [{ axis: 'v', move: 'left' }, { axis: 'h', move: 'bottom' }] },
    'vR_hT': { label: '先纵折(右包左) · 再横折(上包下)', layouts: ['2x2'], ops: [{ axis: 'v', move: 'right' }, { axis: 'h', move: 'top' }] },
    'vR_hB': { label: '先纵折(右包左) · 再横折(下包上)', layouts: ['2x2'], ops: [{ axis: 'v', move: 'right' }, { axis: 'h', move: 'bottom' }] },
    'hT_vL': { label: '先横折(上包下) · 再纵折(左包右)', layouts: ['2x2'], ops: [{ axis: 'h', move: 'top' }, { axis: 'v', move: 'left' }] },
    'hB_vL': { label: '先横折(下包上) · 再纵折(左包右)', layouts: ['2x2'], ops: [{ axis: 'h', move: 'bottom' }, { axis: 'v', move: 'left' }] },
  };

  const flip = (face) => (face === 'F' ? 'B' : 'F');
  const clone = (o) => JSON.parse(JSON.stringify(o));

  function grid(rows, cols, fill) {
    return Array.from({ length: rows }, () => Array.from({ length: cols }, () => fill));
  }

  // ---------------------------------------------------------------- 槽位

  function makeSlot(si, face, r, c) { return `s${si}:${face}:${r}:${c}`; }

  function parseSlot(slot) {
    const m = /^s(\d+):([FB]):(\d+):(\d+)$/.exec(slot);
    if (!m) throw new Error('非法槽位: ' + slot);
    return { si: +m[1], face: m[2], r: +m[3], c: +m[4] };
  }

  function getSlot(state, slot) {
    const { si, face, r, c } = parseSlot(slot);
    const sheet = state.sheets[si];
    if (!sheet) throw new Error('纸张不存在: ' + slot);
    return (face === 'F' ? sheet.front : sheet.back)[r][c];
  }

  function setSlot(state, slot, pid) {
    const { si, face, r, c } = parseSlot(slot);
    (face === 'F' ? state.sheets[si].front : state.sheets[si].back)[r][c] = pid;
  }

  function slotDesc(state, slot) {
    const { si, face, r, c } = parseSlot(slot);
    return `纸${si + 1} · ${face === 'F' ? '正面' : '背面'} · 第${r + 1}行第${c + 1}格`;
  }

  // ------------------------------------------------------- 折叠与阅读顺序

  // 把一张纸按折法折成一叠,返回层数组(自上而下),每层 {si, r, c, up}
  function foldSheet(rows, cols, ops, si) {
    let g = [];
    for (let r = 0; r < rows; r++) {
      g[r] = [];
      for (let c = 0; c < cols; c++) g[r][c] = [{ si, r, c, up: 'F' }];
    }
    let R = rows, C = cols;
    for (const op of ops) {
      if (op.axis === 'v') {
        if (C % 2) throw new Error('列数为奇,无法纵折');
        const half = C / 2;
        const ng = Array.from({ length: R }, () => Array.from({ length: half }, () => []));
        // 静止的一半先放入,活动的一半镜像后压到静止层之下
        for (let r = 0; r < R; r++) {
          for (let c = 0; c < C; c++) {
            const moving = op.move === 'left' ? c < half : c >= half;
            if (!moving) {
              const nc = c >= half ? c - half : c;
              ng[r][nc] = g[r][c].slice();
            }
          }
        }
        for (let r = 0; r < R; r++) {
          for (let c = 0; c < C; c++) {
            const moving = op.move === 'left' ? c < half : c >= half;
            if (moving) {
              const tc = C - 1 - c;                 // 镜像列(原坐标)
              const nc = tc >= half ? tc - half : tc; // 折后坐标
              const moved = g[r][c].slice().reverse().map((l) => ({ ...l, up: flip(l.up) }));
              ng[r][nc] = ng[r][nc].concat(moved); // 折到后面 = 压在静止层之下
            }
          }
        }
        g = ng; C = half;
      } else {
        if (R % 2) throw new Error('行数为奇,无法横折');
        const half = R / 2;
        const ng = Array.from({ length: half }, () => Array.from({ length: C }, () => []));
        for (let r = 0; r < R; r++) {
          for (let c = 0; c < C; c++) {
            const moving = op.move === 'top' ? r < half : r >= half;
            if (!moving) {
              const nr = r >= half ? r - half : r;
              ng[nr][c] = g[r][c].slice();
            }
          }
        }
        for (let r = 0; r < R; r++) {
          for (let c = 0; c < C; c++) {
            const moving = op.move === 'top' ? r < half : r >= half;
            if (moving) {
              const tr = R - 1 - r;
              const nr = tr >= half ? tr - half : tr;
              const moved = g[r][c].slice().reverse().map((l) => ({ ...l, up: flip(l.up) }));
              ng[nr][c] = ng[nr][c].concat(moved);
            }
          }
        }
        g = ng; R = half;
      }
    }
    if (R !== 1 || C !== 1) throw new Error('折法未能把纸折成一叠');
    return g[0][0];
  }

  // 内层纸叠套进外层纸叠的中间(骑马订嵌套)
  function nest(outer, inner) {
    const mid = Math.ceil(outer.length / 2);
    return [...outer.slice(0, mid), ...inner, ...outer.slice(mid)];
  }

  // 计算阅读顺序:返回 [{pos, slot}],覆盖全部槽位
  function computeReading(state) {
    const layout = LAYOUTS[state.layoutKey];
    const preset = FOLD_PRESETS[state.folds];
    if (!layout) throw new Error('未知版面: ' + state.layoutKey);
    if (!preset) throw new Error('未知折法: ' + state.folds);
    if (!preset.layouts.includes(state.layoutKey)) {
      throw new Error(`折法「${preset.label}」不适用于版面 ${state.layoutKey}`);
    }
    let packet = null;
    state.sheets.forEach((_, si) => {
      const layers = foldSheet(layout.rows, layout.cols, preset.ops, si);
      packet = packet === null ? layers : nest(packet, layers);
    });
    if (!packet) return [];
    const slots = [];
    const emit = (layer, face) => {
      // 正面坐标即物理坐标;背面槽位以"从背面看"的坐标存储,水平镜像
      if (face === 'F') slots.push(makeSlot(layer.si, 'F', layer.r, layer.c));
      else slots.push(makeSlot(layer.si, 'B', layer.r, layout.cols - 1 - layer.c));
    };
    if (state.binding === 'R') {
      // 右装订:整叠镜像翻转,从另一头翻起
      [...packet].reverse().forEach((layer) => { emit(layer, flip(layer.up)); emit(layer, layer.up); });
    } else {
      packet.forEach((layer) => { emit(layer, layer.up); emit(layer, flip(layer.up)); });
    }
    return slots.map((slot, i) => ({ pos: i + 1, slot }));
  }

  function readingSeq(state) {
    return computeReading(state).map((r) => getSlot(state, r.slot));
  }

  function findPageSlot(state, pid) {
    for (const r of computeReading(state)) {
      if (getSlot(state, r.slot) === pid) return r;
    }
    return null;
  }

  // ---------------------------------------------------------------- 构造

  function makePages(labels) {
    return labels
      .map((label, i) => ({ label, i }))
      .filter((x) => x.label !== null && x.label !== undefined)
      .map((x, k) => ({
        id: 'p' + (k + 1),
        label: String(x.label),
        color: PALETTE[x.i % PALETTE.length],
        note: '',
      }));
  }

  // labels: 按阅读顺序给出的页码数组,null 表示该位为空白
  function createState({ labels, layoutKey, folds, binding, notes }) {
    if (!LAYOUTS[layoutKey]) throw new Error('未知版面: ' + layoutKey);
    if (!FOLD_PRESETS[folds]) throw new Error('未知折法: ' + folds);
    if (!FOLD_PRESETS[folds].layouts.includes(layoutKey)) {
      throw new Error(`折法 ${folds} 不适用于版面 ${layoutKey}`);
    }
    const layout = LAYOUTS[layoutKey];
    const perSheet = layout.rows * layout.cols * 2;
    const sheetCount = Math.max(1, Math.ceil(labels.length / perSheet));
    const state = {
      layoutKey, folds, binding: binding || 'L',
      pages: makePages(labels),
      sheets: Array.from({ length: sheetCount }, () => ({
        front: grid(layout.rows, layout.cols, null),
        back: grid(layout.rows, layout.cols, null),
      })),
    };
    if (notes) {
      for (const [label, note] of Object.entries(notes)) {
        const p = state.pages.find((p) => p.label === label);
        if (p) p.note = note;
      }
    }
    const reading = computeReading(state);
    const pageQueue = state.pages.map((p) => p.id);
    labels.forEach((label, i) => {
      if (i >= reading.length) return;
      setSlot(state, reading[i].slot, label === null || label === undefined ? null : pageQueue.shift());
    });
    return state;
  }

  // ---------------------------------------------------------------- 校验

  function validate(state) {
    const reading = computeReading(state);
    const blanks = [];
    for (const r of reading) {
      if (getSlot(state, r.slot) === null || getSlot(state, r.slot) === undefined) {
        blanks.push({ pos: r.pos, slot: r.slot, desc: slotDesc(state, r.slot) });
      }
    }
    const byLabel = new Map();
    for (const p of state.pages) {
      if (!byLabel.has(p.label)) byLabel.set(p.label, []);
      byLabel.get(p.label).push(p.id);
    }
    const duplicates = [];
    for (const [label, pids] of byLabel) {
      if (pids.length > 1) {
        duplicates.push({
          label,
          pages: pids.map((pid) => {
            const loc = findPageSlot(state, pid);
            return { pid, pos: loc ? loc.pos : null, slot: loc ? loc.slot : null, desc: loc ? slotDesc(state, loc.slot) : '未落版' };
          }),
        });
      }
    }
    return { blanks, duplicates };
  }

  // ---------------------------------------------------------------- 操作
  // 所有操作:不修改入参,返回新 state;无效操作抛 Error,不产生部分状态。

  function writeSeq(state, seq) {
    const reading = computeReading(state);
    reading.forEach((r, i) => setSlot(state, r.slot, i < seq.length ? seq[i] : null));
  }

  function ensureCapacity(state, n) {
    const layout = LAYOUTS[state.layoutKey];
    const perSheet = layout.rows * layout.cols * 2;
    while (state.sheets.length * perSheet < n) {
      state.sheets.push({ front: grid(layout.rows, layout.cols, null), back: grid(layout.rows, layout.cols, null) });
    }
  }

  // 把页面移到目标槽位;目标有页则交换
  function opMovePage(state, pid, targetSlot) {
    const from = findPageSlot(state, pid);
    if (!from) throw new Error('页面不存在或未落版');
    if (from.slot === targetSlot) throw new Error('目标位置与当前位置相同');
    parseSlot(targetSlot); // 校验格式
    const st = clone(state);
    const other = getSlot(st, targetSlot);
    setSlot(st, targetSlot, pid);
    setSlot(st, from.slot, other);
    return st;
  }

  // 在阅读顺序第 pos 位之前插入空白页(pos = 1..N+1)
  function opInsertBlank(state, pos) {
    const seq = readingSeq(state);
    if (!Number.isInteger(pos) || pos < 1 || pos > seq.length + 1) {
      throw new Error(`插入位置无效:应在 1 ~ ${seq.length + 1} 之间`);
    }
    const st = clone(state);
    seq.splice(pos - 1, 0, null);
    ensureCapacity(st, seq.length);
    writeSeq(st, seq);
    return st;
  }

  // 删除阅读顺序第 pos 位的空白页
  function opRemoveBlank(state, pos) {
    const seq = readingSeq(state);
    if (!Number.isInteger(pos) || pos < 1 || pos > seq.length) {
      throw new Error(`位置无效:应在 1 ~ ${seq.length} 之间`);
    }
    if (seq[pos - 1] !== null) throw new Error(`第 ${pos} 位不是空白页`);
    const st = clone(state);
    seq.splice(pos - 1, 1);
    writeSeq(st, seq);
    return st;
  }

  // 批量移动:pids 按阅读顺序取出,插入到剩余序列的第 insertPos 位之前(1..剩余+1)
  function opBatchMove(state, pids, insertPos) {
    if (!Array.isArray(pids) || pids.length === 0) throw new Error('未选择任何页面');
    if (new Set(pids).size !== pids.length) throw new Error('选择中存在重复页面');
    const seq = readingSeq(state);
    for (const pid of pids) {
      if (!seq.includes(pid)) throw new Error('页面不存在或未落版: ' + pid);
    }
    const moving = seq.filter((x) => pids.includes(x));
    const rest = seq.filter((x) => !pids.includes(x));
    if (!Number.isInteger(insertPos) || insertPos < 1 || insertPos > rest.length + 1) {
      throw new Error(`目标位置无效:应在 1 ~ ${rest.length + 1} 之间`);
    }
    const next = [...rest.slice(0, insertPos - 1), ...moving, ...rest.slice(insertPos - 1)];
    if (next.length === seq.length && next.every((x, i) => x === seq[i])) {
      throw new Error('调整无效:页序未发生变化');
    }
    const st = clone(state);
    writeSeq(st, next);
    return st;
  }

  function opUpdatePage(state, pid, patch) {
    const st = clone(state);
    const p = st.pages.find((p) => p.id === pid);
    if (!p) throw new Error('页面不存在: ' + pid);
    if (patch.label !== undefined) {
      const label = String(patch.label).trim();
      if (!label) throw new Error('页码不能为空');
      p.label = label;
    }
    if (patch.note !== undefined) p.note = String(patch.note);
    if (patch.color !== undefined) p.color = String(patch.color);
    return st;
  }

  function opSetBinding(state, binding) {
    if (!['L', 'R'].includes(binding)) throw new Error('装订边只支持 L / R');
    const st = clone(state);
    st.binding = binding;
    return st;
  }

  function opSetFolds(state, folds) {
    const preset = FOLD_PRESETS[folds];
    if (!preset) throw new Error('未知折法: ' + folds);
    if (!preset.layouts.includes(state.layoutKey)) {
      throw new Error(`折法「${preset.label}」不适用于当前版面 ${state.layoutKey}`);
    }
    const st = clone(state);
    st.folds = folds;
    return st;
  }

  // 改版面:保持阅读顺序(含空白位)不变,重新排布纸张
  function opSetLayout(state, layoutKey) {
    if (!LAYOUTS[layoutKey]) throw new Error('未知版面: ' + layoutKey);
    if (layoutKey === state.layoutKey) throw new Error('版面未变化');
    const seq = readingSeq(state);
    const st = clone(state);
    st.layoutKey = layoutKey;
    if (!FOLD_PRESETS[st.folds].layouts.includes(layoutKey)) {
      st.folds = Object.keys(FOLD_PRESETS).find((k) => FOLD_PRESETS[k].layouts.includes(layoutKey));
    }
    const layout = LAYOUTS[layoutKey];
    const perSheet = layout.rows * layout.cols * 2;
    const sheetCount = Math.max(1, Math.ceil(seq.length / perSheet));
    st.sheets = Array.from({ length: sheetCount }, () => ({
      front: grid(layout.rows, layout.cols, null),
      back: grid(layout.rows, layout.cols, null),
    }));
    writeSeq(st, seq);
    return st;
  }

  function opAddSheet(state) {
    const st = clone(state);
    const layout = LAYOUTS[st.layoutKey];
    st.sheets.push({ front: grid(layout.rows, layout.cols, null), back: grid(layout.rows, layout.cols, null) });
    return st;
  }

  // ------------------------------------------------------------ 导出/导入

  function pageLabel(state, pid) {
    const p = state.pages.find((p) => p.id === pid);
    return p ? p.label : null;
  }

  function exportDoc(state, name) {
    return {
      app: 'fold-proof',
      version: 1,
      name: name || '未命名',
      exportedAt: new Date().toISOString(),
      layoutKey: state.layoutKey,
      folds: state.folds,
      binding: state.binding,
      pages: clone(state.pages),
      sheets: clone(state.sheets),
      reading: computeReading(state).map((r) => {
        const pid = getSlot(state, r.slot);
        return { pos: r.pos, slot: r.slot, pid, label: pid ? pageLabel(state, pid) : null };
      }),
    };
  }

  // 重读导出结果:重建状态并重新计算阅读顺序,与文件中的记录逐位比对
  function importDoc(json) {
    if (!json || json.app !== 'fold-proof') throw new Error('不是本工具导出的文件');
    if (json.version !== 1) throw new Error('不支持的文件版本: ' + json.version);
    if (!LAYOUTS[json.layoutKey]) throw new Error('文件中的版面未知: ' + json.layoutKey);
    if (!FOLD_PRESETS[json.folds]) throw new Error('文件中的折法未知: ' + json.folds);
    if (!Array.isArray(json.pages) || !Array.isArray(json.sheets) || !Array.isArray(json.reading)) {
      throw new Error('文件结构不完整');
    }
    const state = {
      layoutKey: json.layoutKey, folds: json.folds, binding: json.binding || 'L',
      pages: clone(json.pages), sheets: clone(json.sheets),
    };
    const reading = computeReading(state);
    const mismatches = [];
    if (reading.length !== json.reading.length) {
      mismatches.push(`槽位总数不一致:文件 ${json.reading.length} / 重算 ${reading.length}`);
    }
    const n = Math.min(reading.length, json.reading.length);
    for (let i = 0; i < n; i++) {
      const pid = getSlot(state, reading[i].slot);
      const label = pid ? pageLabel(state, pid) : null;
      const rec = json.reading[i];
      if (rec.pos !== i + 1 || rec.slot !== reading[i].slot || rec.label !== label) {
        mismatches.push(`第 ${i + 1} 位对不上:文件[${rec.slot}=${rec.label ?? '空白'}] 重算[${reading[i].slot}=${label ?? '空白'}]`);
      }
    }
    return { state, match: mismatches.length === 0, mismatches, reading };
  }

  return {
    PALETTE, LAYOUTS, FOLD_PRESETS,
    createState, computeReading, readingSeq, findPageSlot,
    getSlot, setSlot, parseSlot, slotDesc,
    validate,
    opMovePage, opInsertBlank, opRemoveBlank, opBatchMove,
    opUpdatePage, opSetBinding, opSetFolds, opSetLayout, opAddSheet,
    exportDoc, importDoc,
  };
});
