/*
 * 旧打字机层次模型 —— 纯逻辑引擎，无 DOM 依赖。
 * 浏览器里作为普通脚本加载（挂到 window.TW），Node 里用 require 引入。
 *
 * 核心约定：
 *  - 每次“打字”都在当前格压入一个新层（一个字符 = 一层），回格/前进只挪光标。
 *  - “合成”与“重影”不是数据，而是由层序列推导出来的渲染结果：
 *      基底字符 + 紧跟的组合记号 => 合成符号（同一簇）
 *      一格内出现多个簇        => 重影叠印
 *  - 清除 = 弹掉最上一层，下层自然露出，所以撤销/重开能与纸面严格对上。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TW = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_ROWS = 4;
  const DEFAULT_COLS = 12;

  // 组合附加记号（一个码位，自带字块，浏览器直接渲染）
  const MARKS = [
    { ch: '̣', name: '下点' },
    { ch: '́', name: '上尖' },
    { ch: '̂', name: '上帽' },
    { ch: '̈', name: '上两点' },
    { ch: '̄', name: '上横线' },
    { ch: '̧', name: '软音符' },
  ];

  const BELL_MESSAGES = {
    'back-at-start': '回格已到行首：位置不动，纸上的字不变。',
    'forward-at-end': '已到行末：字车不再前移（打字机在此响铃），字仍落在当前格。',
    'newline-at-end': '已到最后一行：换行不动。',
    'erase-empty': '这一格没有字层，清除顶层不动纸面。',
  };

  function isCombining(ch) {
    return /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿]/.test(ch);
  }

  function createState(rows, cols) {
    rows = rows || DEFAULT_ROWS;
    cols = cols || DEFAULT_COLS;
    return {
      rows,
      cols,
      grid: Array.from({ length: rows }, function () {
        return Array.from({ length: cols }, function () {
          return { layers: [] };
        });
      }),
      pos: { r: 0, c: 0 },
      log: [],
    };
  }

  function cloneState(s) {
    return {
      rows: s.rows,
      cols: s.cols,
      grid: s.grid.map(function (row) {
        return row.map(function (cell) {
          return { layers: cell.layers.slice() };
        });
      }),
      pos: { r: s.pos.r, c: s.pos.c },
      log: s.log.map(function (a) {
        return Object.assign({}, a);
      }),
    };
  }

  /**
   * 把层序列切成“簇”：基底字符与其后紧跟的组合记号属于同一簇。
   * 例：['a','̣']      -> ['ạ']（合成）
   *     ['a','b']      -> ['a','b']（重影）
   *     ['a','̣','b'] -> ['ạ','b']
   */
  function clusters(layers) {
    const out = [];
    layers.forEach(function (ch) {
      if (isCombining(ch) && out.length > 0) {
        out[out.length - 1] += ch;
      } else {
        out.push(ch);
      }
    });
    return out;
  }

  function visualOfCluster(cluster) {
    return isCombining(cluster[0]) ? '◌' + cluster : cluster;
  }

  /** 由格内层序列推导纸面外观与层次信息。 */
  function cellInfo(cell) {
    const cls = clusters(cell.layers);
    const composed =
      cell.layers.length > 1 &&
      cls.length === 1 &&
      !isCombining(cell.layers[0]);
    const overstrike = cls.length > 1;
    let visual = '';
    if (cell.layers.length > 0) {
      visual = cls.map(visualOfCluster).join(overstrike ? '+' : '');
    }
    return {
      layers: cell.layers.slice(),
      clusters: cls,
      composed: composed,
      overstrike: overstrike,
      visual: visual,
    };
  }

  /**
   * 在状态上执行一个按键动作（原地修改），返回响铃信息。
   * 响铃的动作同样记入 log：记录的是“按键”，不是“有效改动”。
   */
  function applyAction(state, action) {
    const p = state.pos;
    let bell = null;

    switch (action.type) {
      case 'type': {
        const ch = String(action.ch == null ? '' : action.ch);
        if (ch.length === 0) throw new Error('type 动作缺少字符 ch');
        // 打字机：在当前格压一层，随后字车前进一格；末列只响铃不再前移。
        state.grid[p.r][p.c].layers.push(ch);
        if (p.c === state.cols - 1) {
          bell = 'forward-at-end';
        } else {
          p.c += 1;
        }
        break;
      }
      case 'back': {
        if (p.c === 0) {
          bell = 'back-at-start';
        } else {
          p.c -= 1;
        }
        break;
      }
      case 'forward': {
        if (p.c === state.cols - 1) {
          bell = 'forward-at-end';
        } else {
          p.c += 1;
        }
        break;
      }
      case 'newline': {
        if (p.r === state.rows - 1) {
          bell = 'newline-at-end';
        } else {
          p.r += 1;
          p.c = 0;
        }
        break;
      }
      case 'erase': {
        const cell = state.grid[p.r][p.c];
        if (cell.layers.length === 0) {
          bell = 'erase-empty';
        } else {
          cell.layers.pop();
        }
        break;
      }
      default:
        throw new Error('未知动作类型: ' + action.type);
    }

    state.log.push(Object.assign({}, action));
    return {
      bell: bell,
      message: bell ? BELL_MESSAGES[bell] : '',
    };
  }

  /** 从空纸开始重放整段记录，返回每一步之后的状态快照（含第 0 步空纸）。 */
  function replay(actions, rows, cols) {
    const doc = createState(rows, cols);
    const steps = [cloneState(doc)];
    const bells = [null]; // bells[i] 是导致第 i 步快照的那个动作的响铃类型
    actions.forEach(function (action, i) {
      try {
        bells.push(applyAction(doc, action).bell);
      } catch (e) {
        const err = new Error('第 ' + (i + 1) + ' 个动作无法重放: ' + e.message);
        err.index = i;
        throw err;
      }
      steps.push(cloneState(doc));
    });
    return { doc: doc, steps: steps, bells: bells };
  }

  function docsEqual(a, b) {
    if (a.rows !== b.rows || a.cols !== b.cols) return false;
    if (a.pos.r !== b.pos.r || a.pos.c !== b.pos.c) return false;
    for (let r = 0; r < a.rows; r++) {
      for (let c = 0; c < a.cols; c++) {
        const la = a.grid[r][c].layers;
        const lb = b.grid[r][c].layers;
        if (la.length !== lb.length || la.some(function (v, i) { return v !== lb[i]; })) {
          return false;
        }
      }
    }
    return true;
  }

  /** 对比两张纸面：光标位置 + 所有层内容不同的格。 */
  function snapshotDiff(a, b) {
    const cells = [];
    for (let r = 0; r < Math.max(a.rows, b.rows); r++) {
      for (let c = 0; c < Math.max(a.cols, b.cols); c++) {
        const la = a.grid[r] ? a.grid[r][c].layers : [];
        const lb = b.grid[r] ? b.grid[r][c].layers : [];
        if (la.join('|') !== lb.join('|')) {
          cells.push({
            r: r,
            c: c,
            before: la.slice(),
            after: lb.slice(),
          });
        }
      }
    }
    return {
      positionChanged: a.pos.r !== b.pos.r || a.pos.c !== b.pos.c,
      beforePos: { r: a.pos.r, c: a.pos.c },
      afterPos: { r: b.pos.r, c: b.pos.c },
      cells: cells,
    };
  }

  /** 导出：同时给出读者看到的 visual 与每格的 layers，便于对账。 */
  function exportDoc(state) {
    const cells = [];
    for (let r = 0; r < state.rows; r++) {
      for (let c = 0; c < state.cols; c++) {
        const cell = state.grid[r][c];
        if (cell.layers.length === 0) continue;
        const info = cellInfo(cell);
        cells.push({
          r: r,
          c: c,
          visual: info.visual,
          composed: info.composed,
          overstrike: info.overstrike,
          layers: info.layers,
        });
      }
    }
    return {
      format: 'typewriter-layers/1',
      rows: state.rows,
      cols: state.cols,
      cursor: { r: state.pos.r, c: state.pos.c },
      log: state.log.map(function (a) {
        return Object.assign({}, a);
      }),
      cells: cells,
      exportedAt: new Date().toISOString(),
    };
  }

  /**
   * 导入：优先按 log 重放重建（层次与位置逐键可复现）；
   * 没有 log 时按 cells.layers 直接铺层。
   * 然后用 layers 重新推导 visual，与导出文件里的 visual 核对，返回不一致项。
   */
  function importDoc(data) {
    if (!data || typeof data !== 'object') {
      throw new Error('导入内容不是 JSON 对象');
    }
    const rows = data.rows || DEFAULT_ROWS;
    const cols = data.cols || DEFAULT_COLS;
    let doc;

    if (Array.isArray(data.log)) {
      doc = replay(data.log, rows, cols).doc;
    } else if (Array.isArray(data.cells)) {
      doc = createState(rows, cols);
      data.cells.forEach(function (item) {
        if (!Array.isArray(item.layers)) return;
        doc.grid[item.r][item.c].layers = item.layers.slice();
      });
      if (data.cursor) doc.pos = { r: data.cursor.r, c: data.cursor.c };
    } else {
      throw new Error('文件里既没有 log 也没有 cells，无法重建');
    }

    const mismatches = [];
    (data.cells || []).forEach(function (item) {
      if (item.visual == null) return;
      const rebuilt = cellInfo(doc.grid[item.r][item.c]).visual;
      if (rebuilt !== item.visual) {
        mismatches.push({ r: item.r, c: item.c, stored: item.visual, rebuilt: rebuilt });
      }
    });

    return { doc: doc, mismatches: mismatches };
  }

  // 内置样例 A：打 a、回格、打下点 -> 同格两层，纸面合成 ạ
  const SAMPLE_A = [
    { type: 'type', ch: 'a' },
    { type: 'back' },
    { type: 'type', ch: '̣' },
  ];

  // 对照样例 B：把样例 A 里的“回格”一键换成“前进”，
  // 字车不再退回格0，附加点落到后面的空格，两个原始记号各占各格。
  const SAMPLE_B = [
    { type: 'type', ch: 'a' },
    { type: 'forward' },
    { type: 'type', ch: '̣' },
  ];

  // 重影样例：同格打两个基底字符
  const SAMPLE_GHOST = [
    { type: 'type', ch: 'x' },
    { type: 'back' },
    { type: 'type', ch: 'o' },
  ];

  return {
    DEFAULT_ROWS: DEFAULT_ROWS,
    DEFAULT_COLS: DEFAULT_COLS,
    MARKS: MARKS,
    BELL_MESSAGES: BELL_MESSAGES,
    isCombining: isCombining,
    createState: createState,
    cloneState: cloneState,
    clusters: clusters,
    cellInfo: cellInfo,
    applyAction: applyAction,
    replay: replay,
    docsEqual: docsEqual,
    snapshotDiff: snapshotDiff,
    exportDoc: exportDoc,
    importDoc: importDoc,
    SAMPLE_A: SAMPLE_A,
    SAMPLE_B: SAMPLE_B,
    SAMPLE_GHOST: SAMPLE_GHOST,
  };
});
