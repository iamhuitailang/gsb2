'use strict';

/* ================= 形状库（归一化到左上角为锚点的偏移坐标） ================= */
const SHAPES = {
  I2: [[0, 0], [1, 0]],
  I3: [[0, 0], [1, 0], [2, 0]],
  L4: [[0, 0], [0, 1], [0, 2], [1, 2]],
  T4: [[0, 0], [1, 0], [2, 0], [1, 1]],
  O4: [[0, 0], [1, 0], [0, 1], [1, 1]],
  S4: [[1, 0], [2, 0], [0, 1], [1, 1]],
  P5: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2]],
};
const FORMAT = 'grid-playground/1';
const PALETTE = ['#e07a5f', '#3d8bfd', '#81b29a', '#f2cc8f', '#9b7ede', '#ef6f6c', '#56cfe1', '#e0a458'];

/* ================= 状态 ================= */
let state = { containers: [], items: [] };
let selection = new Set();
let drag = null;               // 拖动中只预览、不改 state，取消/失败自然回到原状
let undoStack = [], redoStack = [];
let activePreset = null;

/* ================= 几何 ================= */
const key = (x, y) => x + ',' + y;

function normalize(pts) {
  const mx = Math.min(...pts.map(p => p[0]));
  const my = Math.min(...pts.map(p => p[1]));
  return pts.map(([x, y]) => [x - mx, y - my]);
}

// 顺时针旋转 rot*90°，再归一化；预览与落子共用此函数，保证占格/锚点一致
function rotatePts(pts, rot) {
  let out = pts.map(p => [...p]);
  for (let i = 0; i < ((rot % 4) + 4) % 4; i++) {
    out = out.map(([x, y]) => [y, -x]);
    out = normalize(out);
  }
  return out;
}

function itemCells(it) {
  return rotatePts(it.shape, it.rot).map(([x, y]) => [x + it.anchor[0], y + it.anchor[1]]);
}

const containerById = id => state.containers.find(c => c.id === id);
const itemById = id => state.items.find(i => i.id === id);

function disSet(c) {
  if (!c._set) c._set = new Set((c.disabled || []).map(([x, y]) => key(x, y)));
  return c._set;
}

function buildOcc(excludeIds) {
  const occ = {};
  for (const c of state.containers) occ[c.id] = new Map();
  for (const it of state.items) {
    if (excludeIds && excludeIds.has(it.id)) continue;
    for (const [x, y] of itemCells(it)) occ[it.container].set(key(x, y), it.id);
  }
  return occ;
}

// 返回 {ok:true} 或 {ok:false, fail:{x,y,reason}}
function checkCells(cid, cells, occ) {
  const c = containerById(cid);
  for (const [x, y] of cells) {
    if (x < 0 || y < 0 || x >= c.cols || y >= c.rows)
      return { ok: false, fail: { x, y, reason: `越界 (${x},${y})` } };
    if (disSet(c).has(key(x, y)))
      return { ok: false, fail: { x, y, reason: `格子不可用 (${x},${y})` } };
    const occId = occ[cid].get(key(x, y));
    if (occId)
      return { ok: false, fail: { x, y, reason: `被「${itemById(occId).name}」占用 (${x},${y})` } };
  }
  return { ok: true };
}

/* ================= 快照 / 撤销 ================= */
const snapshot = () => JSON.parse(JSON.stringify({ containers: state.containers, items: state.items }));

function pushUndo() {
  undoStack.push(snapshot());
  redoStack = [];
}

function restore(snap) {
  state = snap;
  for (const c of state.containers) delete c._set;
  selection.clear();
  render();
}

function fingerprint() {
  const s = JSON.stringify({
    c: state.containers.map(c => [c.id, c.cols, c.rows, c.version, c.disabled]),
    i: state.items.map(it => [it.id, it.container, it.anchor, it.rot]).sort(),
  });
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/* ================= 日志 ================= */
function log(msg, cls = '') {
  const el = document.getElementById('log');
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  el.prepend(line);
  while (el.children.length > 80) el.lastChild.remove();
}

/* ================= 拖动 ================= */
function beginDrag(itemId, cellX, cellY) {
  if (!selection.has(itemId)) selection = new Set([itemId]);
  const ids = [...selection];
  const start = new Map();
  for (const id of ids) {
    const it = itemById(id);
    start.set(id, { container: it.container, anchor: [...it.anchor], rot: it.rot });
  }
  const p = itemById(itemId);
  drag = {
    ids, primary: itemId, start,
    grab: [cellX - p.anchor[0], cellY - p.anchor[1]],
    rotDelta: 0, lastCell: null, preview: null,
  };
  document.getElementById('ghost').style.display = 'block';
}

function cancelDrag(silent) {
  if (!drag) return;
  drag = null;
  document.getElementById('ghost').style.display = 'none';
  if (!silent) log(`已取消，布局未变（指纹 ${fingerprint()}）`, 'hint');
  render();
}

function computePreview(cid, cellX, cellY) {
  const pa = drag.start.get(drag.primary);
  const anchor = [cellX - drag.grab[0], cellY - drag.grab[1]];
  const moving = new Set(drag.ids);
  const occ = buildOcc(moving); // 移动中的成员互相不算障碍
  const members = drag.ids.map(id => {
    const s = drag.start.get(id);
    const it = itemById(id);
    const a = [anchor[0] + s.anchor[0] - pa.anchor[0], anchor[1] + s.anchor[1] - pa.anchor[1]];
    const rot = (s.rot + drag.rotDelta) % 4;
    const cells = rotatePts(it.shape, rot).map(([x, y]) => [x + a[0], y + a[1]]);
    return { id, anchor: a, rot, cells };
  });
  let fail = null;
  for (const m of members) {
    const r = checkCells(cid, m.cells, occ);
    if (!r.ok) { fail = { ...r.fail, item: m.id }; break; }
  }
  let swap = null;
  if (fail && drag.ids.length === 1) swap = planSwap(members[0], cid);
  return { cid, members, ok: !fail, fail, swap };
}

// 交换方案：被压住的物品整体挪到拖动件的原位置，双方都放得下才成立
function planSwap(m, cid) {
  const a = itemById(m.id);
  const startA = drag.start.get(a.id);
  const c = containerById(cid);
  const occ = buildOcc(new Set(drag.ids));
  const displaced = new Set();
  for (const [x, y] of m.cells) {
    if (x < 0 || y < 0 || x >= c.cols || y >= c.rows || disSet(c).has(key(x, y)))
      return { ok: false, reason: '目标含越界/不可用格，不能交换' };
    const occId = occ[cid].get(key(x, y));
    if (occId) displaced.add(occId);
  }
  if (!displaced.size) return { ok: false, reason: '没有可交换的对象' };
  const occ2 = buildOcc(new Set([a.id, ...displaced]));
  const r = checkCells(cid, m.cells, occ2);
  if (!r.ok) return { ok: false, reason: `拖动件放不下：${r.fail.reason}` };
  for (const [x, y] of m.cells) occ2[cid].set(key(x, y), a.id);
  const placements = [];
  for (const dId of displaced) {
    const d = itemById(dId);
    const cells = rotatePts(d.shape, d.rot).map(([x, y]) => [x + startA.anchor[0], y + startA.anchor[1]]);
    const rr = checkCells(startA.container, cells, occ2);
    if (!rr.ok) return { ok: false, reason: `「${d.name}」放不进对方原位：${rr.fail.reason}` };
    for (const [x, y] of cells) occ2[startA.container].set(key(x, y), dId);
    placements.push({ id: dId, container: startA.container, anchor: [...startA.anchor] });
  }
  return { ok: true, displaced: [...displaced], placements };
}

function commitMove(pv) {
  pushUndo();
  for (const m of pv.members) {
    const it = itemById(m.id);
    it.container = pv.cid;
    it.anchor = m.anchor;
    it.rot = m.rot;
  }
  log(`移动 ${pv.members.length} 件 → 容器 ${pv.cid}（指纹 ${fingerprint()}）`, 'ok');
}

function commitSwap(pv) {
  pushUndo();
  const m = pv.members[0];
  const it = itemById(m.id);
  it.container = pv.cid;
  it.anchor = m.anchor;
  it.rot = m.rot;
  for (const p of pv.swap.placements) {
    const d = itemById(p.id);
    d.container = p.container;
    d.anchor = p.anchor;
  }
  log(`交换生效：「${it.name}」⇄ ${pv.swap.displaced.map(id => `「${itemById(id).name}」`).join('、')}（指纹 ${fingerprint()}）`, 'ok');
}

function dropDrag() {
  if (!drag) return;
  const pv = drag.preview;
  if (pv && pv.ok) {
    commitMove(pv);
  } else if (pv && pv.swap && pv.swap.ok) {
    commitSwap(pv);
  } else if (pv && pv.swap && !pv.swap.ok) {
    log(`交换失败，双方保留原布局：${pv.swap.reason}`, 'err');
  } else if (pv && pv.fail) {
    log(`放不下：${pv.fail.reason}，物品保留原处`, 'err');
  } else {
    log('未落在容器内，物品保留原处', 'hint');
  }
  drag = null;
  document.getElementById('ghost').style.display = 'none';
  render();
}

/* ================= 旋转 ================= */
function rotateSelection() {
  if (drag) {
    drag.rotDelta = (drag.rotDelta + 1) % 4;
    if (drag.lastCell) drag.preview = computePreview(drag.lastCell.cid, drag.lastCell.x, drag.lastCell.y);
    render();
    return;
  }
  if (!selection.size) { log('没有选中物品', 'err'); return; }
  const excl = new Set(selection);
  const occ = buildOcc(excl);
  const plan = [];
  for (const id of selection) {
    const it = itemById(id);
    const rot = (it.rot + 1) % 4;
    const cells = rotatePts(it.shape, rot).map(([x, y]) => [x + it.anchor[0], y + it.anchor[1]]);
    const r = checkCells(it.container, cells, occ);
    if (!r.ok) { log(`「${it.name}」旋转后放不下：${r.fail.reason}，未旋转`, 'err'); return; }
    plan.push({ it, rot });
  }
  pushUndo();
  for (const p of plan) p.it.rot = p.rot;
  log(`旋转 ${plan.length} 件（指纹 ${fingerprint()}）`, 'ok');
  render();
}

/* ================= 渲染 ================= */
function colorOf(id) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

function render() {
  const boards = document.getElementById('boards');
  boards.innerHTML = '';
  const occ = buildOcc(null);
  const pv = drag && drag.preview;
  const pvMap = new Map();   // "cid|x,y" -> className
  const swapCells = new Set();
  if (pv) {
    for (const m of pv.members) {
      for (const [x, y] of m.cells) {
        let cls = pv.ok ? 'pv-ok' : 'pv-block';
        pvMap.set(`${pv.cid}|${x},${y}`, cls);
      }
    }
    if (!pv.ok && pv.fail) pvMap.set(`${pv.cid}|${pv.fail.x},${pv.fail.y}`, 'pv-fail');
    if (pv.swap && pv.swap.ok) {
      for (const dId of pv.swap.displaced)
        for (const [x, y] of itemCells(itemById(dId))) swapCells.add(`${pv.cid === itemById(dId).container ? pv.cid : itemById(dId).container}|${x},${y}`);
    }
  }
  for (const c of state.containers) {
    const box = document.createElement('div');
    box.className = 'container-box';
    box.innerHTML = `<h3>${c.name} <span class="ver">${c.cols}×${c.rows} · v${c.version}</span></h3>`;
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.gridTemplateColumns = `repeat(${c.cols}, ${c.cellPx}px)`;
    grid.dataset.cid = c.id;
    for (let y = 0; y < c.rows; y++) {
      for (let x = 0; x < c.cols; x++) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        cell.style.width = cell.style.height = c.cellPx + 'px';
        cell.dataset.x = x; cell.dataset.y = y;
        if (disSet(c).has(key(x, y))) {
          cell.classList.add('disabled');
          cell.textContent = '✕';
        } else {
          const occId = occ[c.id].get(key(x, y));
          if (occId) {
            const it = itemById(occId);
            cell.classList.add('occupied');
            cell.style.background = colorOf(occId);
            cell.textContent = (it.anchor[0] === x && it.anchor[1] === y) ? it.name : '▪';
            if (selection.has(occId)) cell.classList.add('selected');
            if (drag && drag.ids.includes(occId)) cell.classList.add('moving');
          }
        }
        const pvCls = pvMap.get(`${c.id}|${x},${y}`);
        if (pvCls) cell.classList.add(pvCls);
        if (swapCells.has(`${c.id}|${x},${y}`)) cell.classList.add('pv-swap');
        grid.appendChild(cell);
      }
    }
    box.appendChild(grid);
    boards.appendChild(box);
  }
  document.getElementById('fingerprint').textContent = fingerprint();
  document.getElementById('btnUndo').disabled = !undoStack.length;
  document.getElementById('btnRedo').disabled = !redoStack.length;
  document.getElementById('btnCheck').disabled = !activePreset;
  renderGhost();
}

function renderGhost() {
  const ghost = document.getElementById('ghost');
  if (!drag) { ghost.style.display = 'none'; return; }
  ghost.style.display = 'block';
  ghost.innerHTML = '';
  const members = drag.preview ? drag.preview.members : drag.ids.map(id => {
    const s = drag.start.get(id);
    return { id, cells: rotatePts(itemById(id).shape, (s.rot + drag.rotDelta) % 4).map(([x, y]) => [x + s.anchor[0], y + s.anchor[1]]) };
  });
  const all = members.flatMap(m => m.cells);
  const mx = Math.min(...all.map(p => p[0])), my = Math.min(...all.map(p => p[1]));
  for (const m of members) {
    for (const [x, y] of m.cells) {
      const g = document.createElement('div');
      g.className = 'gcell';
      g.style.left = (x - mx) * 13 + 'px';
      g.style.top = (y - my) * 13 + 'px';
      g.style.background = colorOf(m.id);
      ghost.appendChild(g);
    }
  }
}

/* ================= 事件 ================= */
function cellFromEvent(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el) return null;
  const cell = el.closest('.cell');
  if (!cell) return null;
  return { cid: cell.parentElement.dataset.cid, x: +cell.dataset.x, y: +cell.dataset.y };
}

document.getElementById('boards').addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  const info = cellFromEvent(e);
  if (!info) return;
  const occ = buildOcc(null);
  const occId = occ[info.cid].get(key(info.x, info.y));
  if (e.shiftKey) {
    if (occId) {
      selection.has(occId) ? selection.delete(occId) : selection.add(occId);
      log(`多选：${[...selection].map(id => itemById(id).name).join('、') || '（空）'}`);
      render();
    }
    return;
  }
  if (occId) {
    beginDrag(occId, info.x, info.y);
    drag.preview = computePreview(info.cid, info.x, info.y);
    drag.lastCell = info;
    render();
  } else if (selection.size) {
    selection.clear();
    render();
  }
});

window.addEventListener('pointermove', e => {
  if (!drag) return;
  const ghost = document.getElementById('ghost');
  ghost.style.left = e.clientX + 14 + 'px';
  ghost.style.top = e.clientY + 14 + 'px';
  const info = cellFromEvent(e);
  if (info) {
    drag.lastCell = info;
    drag.preview = computePreview(info.cid, info.x, info.y);
  } else {
    drag.lastCell = null;
    drag.preview = null;
  }
  render();
});

window.addEventListener('pointerup', () => { if (drag) dropDrag(); });

document.getElementById('boards').addEventListener('dblclick', e => {
  const info = cellFromEvent(e);
  if (!info) return;
  const occ = buildOcc(null);
  const occId = occ[info.cid].get(key(info.x, info.y));
  if (occId) { selection = new Set([occId]); rotateSelection(); }
});

window.addEventListener('keydown', e => {
  if (e.key === 'Escape') cancelDrag();
  else if (e.key === 'r' || e.key === 'R') { if (document.activeElement.tagName !== 'TEXTAREA') rotateSelection(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    if (document.activeElement.tagName === 'TEXTAREA') return;
    e.preventDefault();
    if (e.shiftKey) doRedo(); else doUndo();
  }
});

function doUndo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  log(`撤销 → 指纹 ${fingerprint()}`, 'hint');
}
function doRedo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  log(`重做 → 指纹 ${fingerprint()}`, 'hint');
}

document.getElementById('btnUndo').onclick = doUndo;
document.getElementById('btnRedo').onclick = doRedo;
document.getElementById('btnCancel').onclick = () => cancelDrag();
document.getElementById('btnRotate').onclick = rotateSelection;

/* ================= 保存 / 导入 ================= */
function exportLayout() {
  const data = {
    format: FORMAT,
    containers: state.containers.map(c => ({
      id: c.id, name: c.name, cols: c.cols, rows: c.rows, cellPx: c.cellPx,
      version: c.version, disabled: c.disabled,
    })),
    items: state.items.map(it => ({
      id: it.id, name: it.name, shape: it.shape, rot: it.rot,
      container: it.container, anchor: it.anchor,
    })),
  };
  document.getElementById('ioText').value = JSON.stringify(data, null, 2);
  log(`已导出 ${data.items.length} 件物品、${data.containers.length} 个容器`, 'ok');
  return data;
}

// 校验导入数据，返回错误列表（每条都带记录位置）
function validateLayout(data) {
  const errs = [];
  if (!data || typeof data !== 'object') return ['(root): 不是合法的 JSON 对象'];
  if (data.format !== FORMAT)
    errs.push(`(root): format 应为 "${FORMAT}"，实际为 ${JSON.stringify(data.format)}`);
  if (!Array.isArray(data.containers)) { errs.push('containers: 缺失或不是数组'); return errs; }
  const cmap = new Map();
  data.containers.forEach((c, i) => {
    const rec = `containers[${i}]${c && c.id ? ` (id=${c.id})` : ''}`;
    if (!c || typeof c.id !== 'string') { errs.push(`${rec}: 缺少 id`); return; }
    if (cmap.has(c.id)) errs.push(`${rec}: 容器 id「${c.id}」重复`);
    cmap.set(c.id, c);
    if (!Number.isInteger(c.cols) || !Number.isInteger(c.rows) || c.cols < 1 || c.rows < 1)
      errs.push(`${rec}: 尺寸非法`);
    if (!Number.isInteger(c.version)) errs.push(`${rec}: 缺少版本号 version`);
    const cur = containerById(c.id);
    if (cur && cur.version !== c.version)
      errs.push(`${rec}: 容器版本不匹配，记录为 v${c.version}，当前场地为 v${cur.version}`);
    (c.disabled || []).forEach((p, j) => {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isInteger))
        errs.push(`${rec}.disabled[${j}]: 坐标非法`);
      else if (p[0] < 0 || p[1] < 0 || p[0] >= c.cols || p[1] >= c.rows)
        errs.push(`${rec}.disabled[${j}]: 越界 (${p[0]},${p[1]})`);
    });
  });
  if (!Array.isArray(data.items)) { errs.push('items: 缺失或不是数组'); return errs; }
  const seen = new Set();
  const occByC = new Map();
  data.items.forEach((it, i) => {
    const rec = `items[${i}]${it && it.id ? ` (id=${it.id})` : ''}`;
    if (!it || typeof it.id !== 'string') { errs.push(`${rec}: 缺少 id`); return; }
    if (seen.has(it.id)) errs.push(`${rec}: 重复物品 id「${it.id}」`);
    seen.add(it.id);
    const c = cmap.get(it.container);
    if (!c) { errs.push(`${rec}: 引用了不存在的容器「${it.container}」`); return; }
    if (!Array.isArray(it.shape) || !it.shape.length ||
        !it.shape.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger))) {
      errs.push(`${rec}: shape 非法`); return;
    }
    if (!Array.isArray(it.anchor) || it.anchor.length !== 2 || !it.anchor.every(Number.isInteger)) {
      errs.push(`${rec}: anchor 非法`); return;
    }
    const rot = ((it.rot || 0) % 4 + 4) % 4;
    const cells = rotatePts(it.shape, rot).map(([x, y]) => [x + it.anchor[0], y + it.anchor[1]]);
    if (!occByC.has(c.id)) occByC.set(c.id, new Map());
    const m = occByC.get(c.id);
    const dis = new Set((c.disabled || []).map(([x, y]) => key(x, y)));
    for (const [x, y] of cells) {
      if (x < 0 || y < 0 || x >= c.cols || y >= c.rows) {
        errs.push(`${rec}: 占格越界 (${x},${y})`);
        continue;
      }
      if (dis.has(key(x, y))) errs.push(`${rec}: 占用不可用格 (${x},${y})`);
      const k = key(x, y);
      if (m.has(k)) errs.push(`${rec}: 与 items[${m.get(k)}] 在容器 ${c.id} 的 (${x},${y}) 非法重叠`);
      else m.set(k, i);
    }
  });
  return errs;
}

function importLayout() {
  const text = document.getElementById('ioText').value.trim();
  if (!text) { log('文本框为空', 'err'); return; }
  let data;
  try { data = JSON.parse(text); }
  catch (e) { log(`JSON 解析失败：${e.message}`, 'err'); return; }
  const errs = validateLayout(data);
  if (errs.length) {
    log(`导入被拒绝，共 ${errs.length} 处问题：`, 'err');
    errs.forEach(e2 => log('  ✗ ' + e2, 'err'));
    return;
  }
  pushUndo();
  state = {
    containers: data.containers.map(c => ({
      id: c.id, name: c.name || c.id, cols: c.cols, rows: c.rows,
      cellPx: c.cellPx || 44, version: c.version, disabled: c.disabled || [],
    })),
    items: data.items.map(it => ({
      id: it.id, name: it.name || it.id, shape: it.shape.map(p => [...p]),
      rot: ((it.rot || 0) % 4 + 4) % 4, container: it.container, anchor: [...it.anchor],
    })),
  };
  selection.clear();
  activePreset = null;
  log(`导入成功：${state.items.length} 件物品（指纹 ${fingerprint()}）`, 'ok');
  render();
}

document.getElementById('btnExport').onclick = exportLayout;
document.getElementById('btnImport').onclick = importLayout;
document.getElementById('btnDownload').onclick = () => {
  const data = exportLayout();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = 'layout.json';
  a.click();
  URL.revokeObjectURL(a.href);
};
document.getElementById('fileInput').onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => { document.getElementById('ioText').value = r.result; importLayout(); };
  r.readAsText(f);
  e.target.value = '';
};

/* ================= 内置摆法 ================= */
function mkItem(id, name, shapeName, rot, container, anchor) {
  return { id, name, shape: SHAPES[shapeName].map(p => [...p]), rot, container, anchor };
}

const PRESETS = {
  swap: {
    hint: '练习：把容器 B 的「方块」拖到容器 A 的 (1,0) 格（压住 L 形）触发交换；交换成功后点「逐件核对」。',
    containers: [
      { id: 'A', name: '容器 A', cols: 4, rows: 4, cellPx: 56, version: 1, disabled: [] },
      { id: 'B', name: '容器 B', cols: 4, rows: 4, cellPx: 44, version: 1, disabled: [] },
    ],
    items: [
      mkItem('L1', 'L形', 'L4', 0, 'A', [1, 0]),
      mkItem('O1', '方块', 'O4', 0, 'B', [1, 1]),
    ],
    checklist: [
      { id: 'L1', container: 'B', anchor: [1, 1], rot: 0 },
      { id: 'O1', container: 'A', anchor: [1, 0], rot: 0 },
    ],
  },
  rotate: {
    hint: '练习：C 里只剩两个缺口。「长条」要横放（旋转到水平）放进顶行，「L形」要转到正确方向放进 L 形缺口，然后点「逐件核对」。',
    containers: [
      {
        id: 'C', name: '目标容器 C', cols: 5, rows: 5, cellPx: 44, version: 2,
        disabled: (() => {
          const enabled = new Set(['1,0', '2,0', '3,0', '2,1', '2,2', '2,3', '3,3']);
          const out = [];
          for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++)
            if (!enabled.has(key(x, y))) out.push([x, y]);
          return out;
        })(),
      },
      { id: 'D', name: '暂存 D', cols: 4, rows: 3, cellPx: 44, version: 1, disabled: [] },
    ],
    items: [
      mkItem('I1', '长条', 'I3', 1, 'D', [0, 0]),
      mkItem('L2', 'L形', 'L4', 1, 'D', [2, 0]),
    ],
    checklist: [
      { id: 'I1', container: 'C', anchor: [1, 0], rot: 0 },
      { id: 'L2', container: 'C', anchor: [2, 1], rot: 0 },
    ],
  },
};

function loadPreset(name) {
  pushUndo();
  const p = PRESETS[name];
  state = JSON.parse(JSON.stringify({ containers: p.containers, items: p.items }));
  selection.clear();
  activePreset = name;
  log(`已载入「${name === 'swap' ? '可交换摆法' : '方向限定摆法'}」`, 'ok');
  log(p.hint, 'hint');
  render();
}

function loadBlank() {
  pushUndo();
  state = {
    containers: [
      { id: 'A', name: '容器 A', cols: 6, rows: 4, cellPx: 48, version: 1, disabled: [[2, 1], [3, 1]] },
      { id: 'B', name: '容器 B', cols: 4, rows: 5, cellPx: 40, version: 1, disabled: [] },
    ],
    items: [
      mkItem('T1', 'T形', 'T4', 0, 'A', [0, 0]),
      mkItem('S1', 'S形', 'S4', 0, 'B', [0, 0]),
      mkItem('P1', 'P形', 'P5', 0, 'B', [2, 2]),
    ],
  };
  selection.clear();
  activePreset = null;
  log('已载入空白场地（含示例物品）', 'ok');
  render();
}

// 逐件核对：对照清单检查每件物品的容器与占格（占格一致即方向正确）
function runCheck() {
  if (!activePreset) return;
  const p = PRESETS[activePreset];
  let pass = 0;
  for (const entry of p.checklist) {
    const it = itemById(entry.id);
    if (!it) { log(`✗ ${entry.id}：物品不存在`, 'err'); continue; }
    const expected = rotatePts(it.shape, entry.rot)
      .map(([x, y]) => key(x + entry.anchor[0], y + entry.anchor[1])).sort().join(' ');
    const actual = itemCells(it).map(([x, y]) => key(x, y)).sort().join(' ');
    if (it.container === entry.container && actual === expected) {
      log(`✓ 「${it.name}」(${it.id}) 就位：容器 ${it.container}，锚点 (${it.anchor})，方向 rot=${it.rot}`, 'ok');
      pass++;
    } else {
      log(`✗ 「${it.name}」(${it.id}) 未就位：期望在 ${entry.container} 锚点 (${entry.anchor}) rot=${entry.rot}；实际在 ${it.container} 锚点 (${it.anchor}) rot=${it.rot}`, 'err');
    }
  }
  log(pass === p.checklist.length ? `全部 ${pass} 件就位，核对通过！` : `${pass}/${p.checklist.length} 件就位`,
      pass === p.checklist.length ? 'ok' : 'err');
}

document.getElementById('btnPresetSwap').onclick = () => loadPreset('swap');
document.getElementById('btnPresetRotate').onclick = () => loadPreset('rotate');
document.getElementById('btnBlank').onclick = loadBlank;
document.getElementById('btnCheck').onclick = runCheck;

/* ================= 启动 ================= */
loadPreset('swap');
undoStack = []; // 初始摆法不进撤销历史
