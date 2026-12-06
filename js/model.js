/*
 * 谱词对应 —— 纯数据模型与操作（无 DOM 依赖，可在 Node 中测试）
 *
 * 核心约定：
 *  - 每个声部有一串“拍格”单元格，单元格有稳定 id；歌词锚定的是单元格 id，不是下标。
 *    所以插入 / 删除 / 移动拍格时，下游歌词天然跟着原来的音走。
 *  - 两个声部的单元格数组互相独立，改一个声部不会动另一个声部。
 *  - 一个字（syllable）可锚定若干单元格：单音 = 1 个，连唱多音（拖腔）= 连续多个，
 *    同一音上两个小字 = 两个 syllable 锚到同一个单元格。
 *  - 共享歌词只有一条 syllable 记录，但按声部分别存锚点 anchors.A / anchors.B；
 *    某声部 anchors 为空数组表示该声部此处缺字，渲染为空缺，绝不拿另一声部的字补。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ScoreModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VOICES = ['A', 'B'];
  const ARRANGEMENTS = ['tutti', 'soloA', 'soloB'];

  function clone(state) {
    if (typeof structuredClone === 'function') return structuredClone(state);
    return JSON.parse(JSON.stringify(state));
  }

  function genId(state, prefix) {
    return prefix + state.nextId++;
  }

  /* ---------------- 固定样例 ---------------- */

  function createSampleState() {
    const state = {
      nextId: 100,
      voices: {
        A: { id: 'A', name: '甲部', cells: [] },
        B: { id: 'B', name: '乙部', cells: [] }
      },
      // cellId -> 'tutti' | 'soloA' | 'soloB'
      arrangement: {},
      // 歌词字（音节）。shared=true 时 anchors 里可同时有两个声部的锚点
      syllables: []
    };

    const A = state.voices.A.cells;
    const B = state.voices.B.cells;
    const note = (id, beats, pitch) => ({ id, beats, type: 'note', pitch });
    const rest = (id, beats) => ({ id, beats, type: 'rest', pitch: null });
    const tag = (ids, mode) => ids.forEach((id) => { state.arrangement[id] = mode; });

    /* 甲部：第 1～6 拍整拍，6.5/7 为两个半拍，再接第 8～11 拍 */
    A.push(
      note('a1', 1, 5), note('a2', 1, 5), note('a3', 1, 6), note('a4', 1, 6),
      note('a5', 1, 3), note('a6', 1, 2), note('a7', 0.5, 1), rest('a8', 0.5),
      note('a9', 1, 2), rest('a10', 1), note('a11', 1, 3), note('a12', 1, 5)
    );
    /* 乙部：同样 1～7 拍（含两个半拍），第 8 拍休止，9～12 拍收尾 */
    B.push(
      note('b1', 1, 3), note('b2', 1, 3), note('b3', 1, 5), note('b4', 1, 5),
      note('b5', 1, 6), note('b6', 1, 5), note('b7', 0.5, 5), note('b8', 0.5, 3),
      rest('b9', 1), note('b10', 1, 2), note('b11', 1, 3), rest('b12', 1), note('b13', 1, 5)
    );

    tag(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8',
         'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'], 'tutti');
    tag(['a9', 'b9'], 'soloA');
    tag(['a10', 'a11', 'b10', 'b11'], 'soloB');
    tag(['a12', 'b12', 'b13'], 'tutti');

    let order = 0;
    const syl = (text, shared, anchors, sharedKey) => ({
      id: genId(state, 's'),
      text,
      shared,
      sharedKey: sharedKey || null,
      anchors: { A: anchors.A || [], B: anchors.B || [] },
      order: order++
    });

    /* 第一句「春风吹」——要求 5 的固定样例：
       「吹」甲部跨第 3、4 拍 (a3,a4)，乙部跨第 4、5 拍 (b4,b5) */
    state.syllables.push(
      syl('春', true, { A: ['a1'], B: ['b1'] }, 'j1'),
      syl('风', true, { A: ['a2'], B: ['b2', 'b3'] }, 'j1'),
      syl('吹', true, { A: ['a3', 'a4'], B: ['b4', 'b5'] }, 'j1')
    );

    /* 第二句「花香哩啰」——甲部 a7 一个音上唱「哩」「啰」两个小字；
       「啰」乙部缺字（显式空缺，不自动填） */
    state.syllables.push(
      syl('花', true, { A: ['a5'], B: ['b6'] }, 'j2'),
      syl('香', true, { A: ['a6'], B: ['b7'] }, 'j2'),
      syl('哩', true, { A: ['a7'], B: ['b8'] }, 'j2'),
      syl('啰', true, { A: ['a7'], B: [] }, 'j2')
    );

    /* 独唱段：甲部独唱「亮」，乙部该拍休止；乙部独唱「闪」拖两拍，
       甲部 a11 是唱音但无词 -> 渲染空缺 */
    state.syllables.push(
      syl('亮', false, { A: ['a9'] }),
      syl('闪', false, { B: ['b10', 'b11'] })
    );

    /* 收尾齐唱「啊」，两声部本来就错开一拍，方便演示移动后共享关系仍在 */
    state.syllables.push(
      syl('啊', true, { A: ['a12'], B: ['b13'] }, 'j3')
    );

    return state;
  }

  /* ---------------- 查询辅助 ---------------- */

  function getCell(state, cellId) {
    for (const voiceId of VOICES) {
      const cells = state.voices[voiceId].cells;
      const index = cells.findIndex((c) => c.id === cellId);
      if (index >= 0) return { voiceId, index, cell: cells[index] };
    }
    return null;
  }

  function cellIndex(state, voiceId, cellId) {
    return state.voices[voiceId].cells.findIndex((c) => c.id === cellId);
  }

  /** 单元格起始拍号（1 起算，半拍返回小数） */
  function beatAt(state, voiceId, index) {
    let beat = 1;
    const cells = state.voices[voiceId].cells;
    for (let i = 0; i < index; i++) beat += cells[i].beats;
    return beat;
  }

  function beatLabel(beat) {
    return Number.isInteger(beat) ? String(beat) : beat.toFixed(1);
  }

  function cellBeatLabel(state, voiceId, cellId) {
    const idx = cellIndex(state, voiceId, cellId);
    if (idx < 0) return '?';
    return beatLabel(beatAt(state, voiceId, idx));
  }

  /** 某声部某拍格上唱的所有字（同一音两个小字时长度为 2） */
  function syllablesAt(state, voiceId, cellId) {
    return state.syllables
      .filter((s) => (s.anchors[voiceId] || []).includes(cellId))
      .sort((x, y) => x.order - y.order);
  }

  /** 某声部没有任何歌词锚点的唱音单元格（休止符不算缺字） */
  function gapCells(state, voiceId) {
    return state.voices[voiceId].cells.filter(
      (c) => c.type === 'note' && syllablesAt(state, voiceId, c.id).length === 0
    );
  }

  function isOrphan(syl) {
    return VOICES.every((v) => (syl.anchors[v] || []).length === 0);
  }

  function anchorRangeText(state, voiceId, cellIds) {
    if (!cellIds || cellIds.length === 0) return null;
    const cells = state.voices[voiceId].cells;
    const indexed = cellIds
      .map((id) => cellIndex(state, voiceId, id))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    if (indexed.length === 0) return null;
    const first = indexed[0];
    const last = indexed[indexed.length - 1];
    const start = beatAt(state, voiceId, first);
    const endBeat = beatAt(state, voiceId, last) + cells[last].beats;
    const span = endBeat - start;
    return {
      text: span <= 1
        ? `第${beatLabel(start)}拍`
        : `第${beatLabel(start)}～${beatLabel(endBeat)}拍`,
      start, endBeat
    };
  }

  /* ---------------- 结构编辑（均返回新 state） ---------------- */

  /** 在 voiceId 的 index 位置插入一个拍格（默认半拍休止）。另一个声部完全不动。 */
  function insertCell(state, voiceId, index, spec) {
    const s = clone(state);
    const cell = {
      id: genId(s, 'c'),
      beats: (spec && spec.beats) || 0.5,
      type: (spec && spec.type) || 'rest',
      pitch: spec && spec.type === 'note' ? (spec.pitch || 1) : null
    };
    const cells = s.voices[voiceId].cells;
    const at = Math.max(0, Math.min(index, cells.length));
    cells.splice(at, 0, cell);
    // 排场标记沿用前一格（没有则齐唱）
    const neighbor = cells[at + 1] || cells[at - 1];
    s.arrangement[cell.id] = neighbor ? s.arrangement[neighbor.id] : 'tutti';
    return s;
  }

  /**
   * 删除一个拍格：仅剪该声部。锚点里出现该 id 的地方一并移除，
   * 字本身保留 —— 私字变成孤儿（进缺字托盘），共享字在该声部变成缺字，
   * 另一声部的锚点原样不动。
   */
  function deleteCell(state, voiceId, cellId) {
    const s = clone(state);
    const cells = s.voices[voiceId].cells;
    const idx = cells.findIndex((c) => c.id === cellId);
    if (idx < 0) return state;
    cells.splice(idx, 1);
    delete s.arrangement[cellId];
    for (const syl of s.syllables) {
      const list = syl.anchors[voiceId];
      if (list) syl.anchors[voiceId] = list.filter((id) => id !== cellId);
    }
    return s;
  }

  /** 在同一声部内移动一段拍格（from 起 count 个，移到 to 下标之前）。
   *  锚点是 id，词与共享关系自动跟着走。 */
  function moveSegment(state, voiceId, from, count, to) {
    const s = clone(state);
    const cells = s.voices[voiceId].cells;
    if (from < 0 || count <= 0 || from + count > cells.length) return state;
    const seg = cells.splice(from, count);
    let target = Math.max(0, Math.min(to, cells.length));
    cells.splice(target, 0, ...seg);
    return s;
  }

  function setCellField(state, cellId, patch) {
    const s = clone(state);
    const found = getCell(s, cellId);
    if (!found) return state;
    Object.assign(found.cell, patch);
    if (found.cell.type === 'rest') found.cell.pitch = null;
    return s;
  }

  function setArrangement(state, cellId, mode) {
    if (!ARRANGEMENTS.includes(mode)) return state;
    const s = clone(state);
    s.arrangement[cellId] = mode;
    return s;
  }

  /** 整个字在某声部的对齐平移 delta 个拍格（早半拍 = 往前一个半拍格） */
  function shiftSyllableAnchors(state, syllableId, voiceId, delta) {
    const s = clone(state);
    const syl = s.syllables.find((x) => x.id === syllableId);
    if (!syl) return state;
    const cells = s.voices[voiceId].cells;
    const list = (syl.anchors[voiceId] || [])
      .map((id) => cellIndex(s, voiceId, id))
      .filter((i) => i >= 0);
    if (list.length === 0) return state;
    const shifted = list.map((i) => i + delta);
    if (shifted.some((i) => i < 0 || i >= cells.length)) return state;
    syl.anchors[voiceId] = Array.from(new Set(shifted))
      .sort((a, b) => a - b)
      .map((i) => cells[i].id);
    return s;
  }

  /** 手动改某字在某声部的锚点（信息面板里的增删按钮用） */
  function setSyllableAnchors(state, syllableId, voiceId, cellIds) {
    const s = clone(state);
    const syl = s.syllables.find((x) => x.id === syllableId);
    if (!syl) return state;
    const own = new Set(s.voices[voiceId].cells.map((c) => c.id));
    syl.anchors[voiceId] = Array.from(new Set(cellIds.filter((id) => own.has(id))));
    return s;
  }

  /** 把某个声部私字提升为共享歌词（另一声部先缺字，等待手动对齐） */
  function makeShared(state, syllableId) {
    const s = clone(state);
    const syl = s.syllables.find((x) => x.id === syllableId);
    if (!syl || syl.shared) return state;
    syl.shared = true;
    syl.sharedKey = 'k' + s.nextId++;
    return s;
  }

  return {
    VOICES,
    ARRANGEMENTS,
    createSampleState,
    getCell,
    cellIndex,
    beatAt,
    beatLabel,
    cellBeatLabel,
    syllablesAt,
    gapCells,
    isOrphan,
    anchorRangeText,
    insertCell,
    deleteCell,
    moveSegment,
    setCellField,
    setArrangement,
    shiftSyllableAnchors,
    setSyllableAnchors,
    makeShared
  };
});
