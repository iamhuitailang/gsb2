'use strict';

/* ============================================================
 * 内置两条操作方案
 * 每张卡: id / 名称 / 工位 / 持续时间(分钟) / 前置动作 deps
 * optional: true 表示属于可选「检查支线」, 未启用时不参与排程
 * ============================================================ */
const PLANS = {
  A: {
    name: '方案 A · 双工位并行',
    stations: ['工位一', '工位二'],
    tasks: [
      { id: 'a1',  name: '开屏准备', station: '工位一', duration: 10, deps: [] },
      { id: 'a2',  name: '通电开屏', station: '工位一', duration: 15, deps: ['a1'] },
      { id: 'a3',  name: '核心装配', station: '工位一', duration: 30, deps: ['a2'] },
      { id: 'a10', name: '工装点检', station: '工位一', duration: 10, deps: [] },
      { id: 'a8',  name: '关机收尾', station: '工位一', duration: 10, deps: ['a3', 'a7'] },
      { id: 'a9',  name: '清场记录', station: '工位一', duration: 5,  deps: ['a8'] },
      { id: 'a4',  name: '参数自检', station: '工位二', duration: 20, deps: ['a2'] },
      { id: 'a5',  name: '外观检查', station: '工位二', duration: 10, deps: ['a4'], optional: true },
      { id: 'a6',  name: '功能复检', station: '工位二', duration: 15, deps: ['a5'], optional: true },
      { id: 'a7',  name: '数据复核', station: '工位二', duration: 10, deps: ['a3', 'a4'] },
    ],
    order: {
      '工位一': ['a1', 'a2', 'a3', 'a10', 'a8', 'a9'],
      '工位二': ['a4', 'a5', 'a6', 'a7'],
    },
  },
  B: {
    name: '方案 B · 装配检验接力',
    stations: ['装配台', '检验台'],
    tasks: [
      { id: 'b1', name: '开屏点检', station: '装配台', duration: 8,  deps: [] },
      { id: 'b2', name: '上电开屏', station: '装配台', duration: 12, deps: ['b1'] },
      { id: 'b3', name: '部件安装', station: '装配台', duration: 25, deps: ['b2'] },
      { id: 'b4', name: '线路整理', station: '装配台', duration: 15, deps: ['b3'] },
      { id: 'b8', name: '断电收尾', station: '装配台', duration: 8,  deps: ['b4', 'b7'] },
      { id: 'b6', name: '性能测试', station: '检验台', duration: 20, deps: ['b2'] },
      { id: 'b5', name: '抽样检查', station: '检验台', duration: 10, deps: ['b3'], optional: true },
      { id: 'b7', name: '老化观察', station: '检验台', duration: 15, deps: ['b6'] },
      { id: 'b9', name: '记录归档', station: '检验台', duration: 5,  deps: ['b8'] },
    ],
    order: {
      '装配台': ['b1', 'b2', 'b3', 'b4', 'b8'],
      '检验台': ['b6', 'b5', 'b7', 'b9'],
    },
  },
};

/* ================= 全局状态 ================= */
let state = null;        // { planKey, name, stations, tasks, order, branchEnabled }
let undoStack = [];      // [{ label, snapshot }]
const expanded = new Set();
let lastResult = null;   // 最近一次 compute 结果

const clone = (o) => JSON.parse(JSON.stringify(o));
const $ = (sel) => document.querySelector(sel);

function loadPlan(key) {
  const p = clone(PLANS[key]);
  state = {
    planKey: key,
    name: p.name,
    stations: p.stations,
    tasks: p.tasks,
    order: p.order,
    branchEnabled: false,
  };
  undoStack = [];
  expanded.clear();
  $('#branchToggle').checked = false;
  clearMessage();
  render();
}

function pushUndo(label) {
  undoStack.push({
    label,
    snapshot: JSON.stringify({
      tasks: state.tasks,
      order: state.order,
      branchEnabled: state.branchEnabled,
    }),
  });
}

function undo() {
  const entry = undoStack.pop();
  if (!entry) return;
  const snap = JSON.parse(entry.snapshot);
  state.tasks = snap.tasks;
  state.order = snap.order;
  state.branchEnabled = snap.branchEnabled;
  $('#branchToggle').checked = snap.branchEnabled;
  showMessage(`已撤销: ${entry.label}`, 'ok');
  render();
}

/* ============================================================
 * 排程计算
 * 规则: 每个工位同一时刻只做一张卡, 严格按工位内顺序;
 * 卡片开工时间 = max(全部前置的完工时间, 工位空闲时间)
 * 返回 { sched, basis, total, criticalPath } 或 { error, cycle }
 * ============================================================ */
function compute(st) {
  const active = st.tasks.filter((t) => st.branchEnabled || !t.optional);
  const byId = {};
  active.forEach((t) => { byId[t.id] = t; });

  const deps = {};
  active.forEach((t) => { deps[t.id] = t.deps.filter((d) => byId[d]); });

  const queues = {};
  st.stations.forEach((s) => {
    queues[s] = (st.order[s] || []).filter((id) => byId[id]);
  });

  const sched = {}, basis = {}, stationAvail = {}, stationPrev = {};
  st.stations.forEach((s) => { stationAvail[s] = 0; stationPrev[s] = null; });

  const remaining = new Set(active.map((t) => t.id));
  let guard = 0;
  while (remaining.size) {
    let progressed = false;
    for (const s of st.stations) {
      const head = queues[s].find((id) => remaining.has(id));
      if (head === undefined) continue;
      if (!deps[head].every((d) => !remaining.has(d))) continue; // 前置未排完
      const t = byId[head];
      const depEnds = deps[head].map((d) => ({ id: d, name: byId[d].name, end: sched[d].end }));
      const maxDepEnd = depEnds.reduce((m, x) => Math.max(m, x.end), 0);
      const avail = stationAvail[s];
      const start = Math.max(maxDepEnd, avail);
      sched[head] = { start, end: start + t.duration };
      basis[head] = {
        station: s,
        duration: t.duration,
        deps: depEnds,
        stationPred: stationPrev[s],
        stationPredEnd: avail,
        rule: start === 0 ? '起始任务' : (maxDepEnd >= avail ? '等待前置完成' : '等待工位空闲'),
      };
      stationAvail[s] = sched[head].end;
      stationPrev[s] = head;
      remaining.delete(head);
      progressed = true;
    }
    if (!progressed) {
      return { error: '存在循环依赖或顺序死锁', cycle: findDeadlockChain(st, deps, queues, remaining) };
    }
    if (++guard > 10000) return { error: '计算溢出', cycle: [] };
  }

  const total = Math.max(0, ...Object.values(sched).map((x) => x.end));

  // 关键链路: 从完工最晚的卡回溯, 每一步走到“决定开工时间”的前置或同工位前一张卡
  const criticalPath = [];
  let cur = Object.keys(sched).reduce((a, b) => (sched[a].end >= sched[b].end ? a : b));
  while (cur) {
    criticalPath.unshift(cur);
    const b = basis[cur];
    const start = sched[cur].start;
    if (start === 0) break;
    const depHit = b.deps.find((x) => x.end === start);
    if (depHit && start >= b.stationPredEnd) {
      cur = depHit.id;
    } else if (b.stationPred && b.stationPredEnd === start) {
      cur = b.stationPred;
    } else {
      const md = b.deps.reduce((best, x) => (!best || x.end > best.end ? x : best), null);
      cur = md ? md.id : b.stationPred;
      if (!cur) break;
    }
  }
  return { sched, basis, total, criticalPath };
}

/* 在剩余未排卡片上, 把「依赖边 + 工位顺序边」一起找环, 用于定位问题链路 */
function findDeadlockChain(st, deps, queues, remaining) {
  const edges = {};
  remaining.forEach((id) => { edges[id] = []; });
  remaining.forEach((id) => {
    deps[id].forEach((d) => { if (remaining.has(d)) edges[d].push(id); });
  });
  for (const s of st.stations) {
    const q = queues[s].filter((id) => remaining.has(id));
    for (let i = 0; i + 1 < q.length; i++) edges[q[i]].push(q[i + 1]);
  }
  const color = {}, stack = [];
  let cycle = null;
  function dfs(u) {
    color[u] = 1; stack.push(u);
    for (const v of edges[u] || []) {
      if (cycle) return;
      if (color[v] === 1) { cycle = stack.slice(stack.indexOf(v)).concat(v); return; }
      if (!color[v]) dfs(v);
    }
    stack.pop(); color[u] = 2;
  }
  for (const id of remaining) {
    if (cycle) break;
    if (!color[id]) dfs(id);
  }
  return cycle || [...remaining];
}

/* 沿「被谁依赖」方向找 from → to 的路径, 用于新增依赖时的环路定位 */
function dependentPath(tasks, from, to) {
  const adj = {};
  tasks.forEach((t) => t.deps.forEach((d) => { (adj[d] = adj[d] || []).push(t.id); }));
  const prev = { [from]: null };
  const q = [from];
  while (q.length) {
    const u = q.shift();
    if (u === to) break;
    (adj[u] || []).forEach((v) => {
      if (!(v in prev)) { prev[v] = u; q.push(v); }
    });
  }
  if (!(to in prev)) return null;
  const path = [];
  let c = to;
  while (c !== null && c !== undefined) { path.unshift(c); c = prev[c]; }
  return path;
}

function transitiveDeps(tasks, id) {
  const byId = {};
  tasks.forEach((t) => { byId[t.id] = t; });
  const seen = new Set();
  (function walk(cur) {
    (byId[cur] ? byId[cur].deps : []).forEach((d) => {
      if (!seen.has(d)) { seen.add(d); walk(d); }
    });
  })(id);
  return seen;
}

/* 新增依赖 taskId 依赖 depId 是否成环; 成环时返回链路 */
function checkAddDep(tasks, taskId, depId) {
  const path = dependentPath(tasks, taskId, depId);
  if (path) return { cycle: true, chain: path.concat(taskId) };
  return { cycle: false };
}

/* ================= 渲染 ================= */
function taskById(id) { return state.tasks.find((t) => t.id === id); }
function taskName(id) { const t = taskById(id); return t ? t.name : id; }

function render() {
  lastResult = compute(state);
  renderSummary();
  renderBoard();
  updateUndoBtn();
}

function renderSummary() {
  const el = $('#summary');
  if (lastResult.error) {
    el.innerHTML = `<span class="total" style="color:#cf222e">排程失败: ${lastResult.error}</span>`;
    return;
  }
  const chain = lastResult.criticalPath.map((id) => taskName(id)).join(' → ');
  el.innerHTML =
    `<span class="total">总耗时: ${lastResult.total} 分钟</span>` +
    `<span class="crit-chain">关键链路: ${chain}</span>` +
    `<span>检查支线: ${state.branchEnabled ? '已启用' : '未启用(主流程可独立运行)'}</span>`;
}

function renderBoard() {
  const board = $('#board');
  board.innerHTML = '';
  const res = lastResult;
  for (const station of state.stations) {
    const col = document.createElement('div');
    col.className = 'station';
    col.dataset.station = station;
    const ids = state.order[station] || [];
    const load = res.error ? 0 : ids.reduce((m, id) => {
      const t = taskById(id);
      return m + ((state.branchEnabled || !t.optional) ? t.duration : 0);
    }, 0);
    col.innerHTML = `<h2>${station} <span class="load">负荷 ${load} 分钟</span></h2>`;
    for (const id of ids) col.appendChild(renderCard(taskById(id), res));
    col.addEventListener('dragover', onDragOver);
    col.addEventListener('drop', onDrop);
    board.appendChild(col);
  }
}

function renderCard(task, res) {
  const card = document.createElement('div');
  const inactive = task.optional && !state.branchEnabled;
  card.className = 'card'
    + (res.criticalPath && res.criticalPath.includes(task.id) ? ' crit' : '')
    + (task.optional ? ' optional' : '')
    + (inactive ? ' branch-off' : '');
  card.dataset.id = task.id;
  card.draggable = !inactive;

  const s = res.sched && res.sched[task.id];
  const timeText = inactive ? '支线未启用' : (s ? `${s.start} – ${s.end}` : '—');
  const depNames = task.deps
    .filter((d) => taskById(d))
    .map((d) => taskName(d) + (taskById(d).optional && !state.branchEnabled ? '(支线)' : ''));

  card.innerHTML =
    `<div class="head"><span class="name">${task.name}</span><span class="time">${timeText}</span></div>` +
    `<div class="meta">${task.station} · ${task.duration} 分钟</div>` +
    (depNames.length ? `<div class="deps-line">前置: ${depNames.join('、')}</div>` : '') +
    `<div class="badges">` +
    (task.optional ? `<span class="badge branch">检查支线</span>` : '') +
    (res.criticalPath && res.criticalPath.includes(task.id) ? `<span class="badge crit">关键链路</span>` : '') +
    `</div>` +
    `<div class="card-actions">` +
    `<button class="toggle">${expanded.has(task.id) ? '▾ 收起依赖' : '▸ 展开依赖'}</button>` +
    `<button class="del">删除</button>` +
    `</div>`;

  if (expanded.has(task.id)) card.appendChild(renderDetail(task));

  card.querySelector('.toggle').addEventListener('click', () => {
    expanded.has(task.id) ? expanded.delete(task.id) : expanded.add(task.id);
    render();
  });
  card.querySelector('.del').addEventListener('click', () => requestDelete(task.id));

  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', task.id);
    e.dataTransfer.effectAllowed = 'move';
    draggingId = task.id;
    card.classList.add('dragging');
  });
  card.addEventListener('dragend', () => {
    draggingId = null;
    dragState = null;
    card.classList.remove('dragging');
    clearPreview();
  });
  return card;
}

function renderDetail(task) {
  const box = document.createElement('div');
  box.className = 'detail';

  const direct = task.deps.filter((d) => taskById(d));
  const all = transitiveDeps(state.tasks, task.id);
  const indirect = [...all].filter((d) => !direct.includes(d) && taskById(d));

  const li = (ids) => ids.length
    ? `<ul>${ids.map((d) => `<li>${taskName(d)}</li>`).join('')}</ul>`
    : '<div>无</div>';

  box.innerHTML =
    `<h3>直接依赖</h3>${li(direct)}` +
    `<h3>间接依赖</h3>${li(indirect)}` +
    `<h3>添加前置动作</h3>`;

  const row = document.createElement('div');
  row.className = 'add-dep';
  const sel = document.createElement('select');
  state.tasks
    .filter((t) => t.id !== task.id && !task.deps.includes(t.id))
    .forEach((t) => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.name} (${t.station})`;
      sel.appendChild(opt);
    });
  const btn = document.createElement('button');
  btn.textContent = '添加';
  btn.addEventListener('click', () => {
    if (!sel.value) return;
    addDependency(task.id, sel.value);
  });
  row.appendChild(sel);
  row.appendChild(btn);
  box.appendChild(row);
  return box;
}

function updateUndoBtn() {
  const btn = $('#undoBtn');
  btn.disabled = undoStack.length === 0;
  const top = undoStack[undoStack.length - 1];
  btn.textContent = top ? `↩ 撤销 (${top.label})` : '↩ 撤销';
}

/* ================= 消息与链路定位 ================= */
function showMessage(text, kind, chainIds) {
  const bar = $('#messageBar');
  bar.hidden = false;
  bar.className = 'message-bar ' + (kind || '');
  bar.innerHTML = `<span>${text}</span>`;
  if (chainIds && chainIds.length) {
    bar.innerHTML += '<span> 链路: </span>';
    chainIds.forEach((id, i) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = taskName(id);
      chip.addEventListener('click', () => flashCard(id));
      bar.appendChild(chip);
      if (i < chainIds.length - 1) bar.appendChild(document.createTextNode(' → '));
    });
  }
}

function clearMessage() {
  const bar = $('#messageBar');
  bar.hidden = true;
  bar.innerHTML = '';
}

function flashCard(id) {
  const el = document.querySelector(`.card[data-id="${id}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

/* ================= 拖拽: 预览 + 校验 ================= */
let dragState = null;   // { id, targetStation, index, order, result }
let draggingId = null;  // dragover 里读不到 dataTransfer.getData, 用模块变量传递

function onDragOver(e) {
  e.preventDefault();
  const id = draggingId;
  if (!id) return;
  const col = e.currentTarget;
  const station = col.dataset.station;
  const index = dropIndex(col, e.clientY);
  const order = tentativeOrder(id, station, index);
  dragState = { id, targetStation: station, index, order, result: compute({ ...state, order }) };
  showDropIndicator(col, index);
  renderPreview(dragState);
}

function onDrop(e) {
  e.preventDefault();
  if (!dragState) return;
  const { id, targetStation, order, result } = dragState;
  clearPreview();
  if (result.error) {
    showMessage(`已拒绝: 该位置会${result.error}`, 'error', result.cycle);
    dragState = null;
    return;
  }
  const task = taskById(id);
  pushUndo(`拖动「${task.name}」到 ${targetStation}`);
  task.station = targetStation;
  state.order = order;
  dragState = null;
  showMessage(`已移动「${task.name}」到 ${targetStation}, 时间已重算`, 'ok');
  render();
}

function dropIndex(col, y) {
  const cards = [...col.querySelectorAll('.card:not(.dragging)')];
  let idx = cards.length;
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) { idx = i; break; }
  }
  // 映射回完整顺序中的下标(含未启用支线卡)
  const station = col.dataset.station;
  const visibleIds = cards.map((c) => c.dataset.id);
  const full = state.order[station];
  if (idx >= visibleIds.length) return full.length;
  return full.indexOf(visibleIds[idx]);
}

function tentativeOrder(dragId, station, index) {
  const order = clone(state.order);
  for (const s of state.stations) order[s] = order[s].filter((x) => x !== dragId);
  const fromIdx = state.order[station].indexOf(dragId);
  let insertAt = index;
  if (fromIdx !== -1 && fromIdx < index) insertAt = index - 1;
  order[station].splice(insertAt, 0, dragId);
  return order;
}

function showDropIndicator(col, index) {
  removeDropIndicator();
  const ind = document.createElement('div');
  ind.className = 'drop-indicator';
  const cards = [...col.querySelectorAll('.card:not(.dragging)')];
  const station = col.dataset.station;
  const full = state.order[station];
  // 找到插入位置对应的可见卡片
  const visibleIds = cards.map((c) => c.dataset.id);
  let beforeEl = null;
  for (const c of cards) {
    if (full.indexOf(c.dataset.id) >= index) { beforeEl = c; break; }
  }
  col.insertBefore(ind, beforeEl || null);
  void visibleIds;
}

function removeDropIndicator() {
  document.querySelectorAll('.drop-indicator').forEach((el) => el.remove());
}

function renderPreview(ds) {
  const box = $('#preview');
  box.className = '';
  document.querySelectorAll('.card.affected').forEach((el) => el.classList.remove('affected'));
  if (ds.result.error) {
    box.innerHTML = `<div class="invalid">✗ 该位置会${ds.result.error}</div>` +
      `<div>链路: ${ds.result.cycle.map((id) => taskName(id)).join(' → ')}</div>`;
    return;
  }
  const cur = lastResult && !lastResult.error ? lastResult.sched : {};
  const next = ds.result.sched;
  const rows = [];
  for (const id of Object.keys(next)) {
    const before = cur[id];
    const after = next[id];
    if (!before || before.start !== after.start || before.end !== after.end) {
      rows.push({ id, before, after });
      const el = document.querySelector(`.card[data-id="${id}"]`);
      if (el) el.classList.add('affected');
    }
  }
  if (!rows.length) {
    box.innerHTML = '<div>该位置不影响任何卡片的起止时间。</div>';
    return;
  }
  box.innerHTML =
    `<div>放手后将有 ${rows.length} 张卡的时间变化(总耗时 ${lastResult.error ? '—' : lastResult.total} → ${ds.result.total} 分钟):</div>` +
    '<table>' +
    rows.map((r) =>
      `<tr><td>${taskName(r.id)}</td>` +
      `<td class="num">${r.before ? `${r.before.start}–${r.before.end}` : '—'}</td>` +
      `<td class="num">→ ${r.after.start}–${r.after.end}</td></tr>`
    ).join('') +
    '</table>';
}

function clearPreview() {
  removeDropIndicator();
  document.querySelectorAll('.card.affected').forEach((el) => el.classList.remove('affected'));
  $('#preview').innerHTML = '拖动卡片到目标位置, 放手前在此预览受影响的起止时间。';
  $('#preview').className = 'preview-empty';
}

/* ================= 依赖增删 ================= */
function addDependency(taskId, depId) {
  const check = checkAddDep(state.tasks, taskId, depId);
  if (check.cycle) {
    showMessage(`已拒绝: 「${taskName(taskId)}」依赖「${taskName(depId)}」会形成循环`, 'error', check.chain);
    return;
  }
  pushUndo(`添加依赖 ${taskName(depId)} → ${taskName(taskId)}`);
  taskById(taskId).deps.push(depId);
  showMessage(`已添加: 「${taskName(taskId)}」需等待「${taskName(depId)}」完成`, 'ok');
  render();
}

function requestDelete(id) {
  const direct = state.tasks.filter((t) => t.deps.includes(id));
  const impacted = new Set(direct.map((t) => t.id));
  // 间接影响: 沿被依赖方向传播
  let grew = true;
  while (grew) {
    grew = false;
    state.tasks.forEach((t) => {
      if (!impacted.has(t.id) && t.id !== id && t.deps.some((d) => impacted.has(d))) {
        impacted.add(t.id);
        grew = true;
      }
    });
  }
  const indirect = [...impacted].filter((x) => !direct.some((t) => t.id === x));

  if (!direct.length && !indirect.length) {
    pushUndo(`删除「${taskName(id)}」`);
    doDelete(id);
    showMessage(`已删除「${taskName(id)}」`, 'ok');
    render();
    return;
  }

  $('#modalTitle').textContent = `删除「${taskName(id)}」前的依赖影响`;
  $('#modalBody').innerHTML =
    `<div class="warn">以下 ${impacted.size} 张卡依赖它, 删除后这些前置引用会一并移除:</div>` +
    `<h3>直接依赖 (${direct.length})</h3>` +
    (direct.length ? `<ul>${direct.map((t) => `<li>${t.name} (${t.station})</li>`).join('')}</ul>` : '<div>无</div>') +
    `<h3>间接影响 (${indirect.length})</h3>` +
    (indirect.length ? `<ul>${indirect.map((x) => `<li>${taskName(x)} (${taskById(x).station})</li>`).join('')}</ul>` : '<div>无</div>');
  $('#modalMask').hidden = false;
  $('#modalOk').onclick = () => {
    pushUndo(`删除「${taskName(id)}」`);
    doDelete(id);
    $('#modalMask').hidden = true;
    showMessage(`已删除「${taskName(id)}」, ${impacted.size} 处前置引用已移除`, 'ok');
    render();
  };
  $('#modalCancel').onclick = () => { $('#modalMask').hidden = true; };
}

function doDelete(id) {
  state.tasks = state.tasks.filter((t) => t.id !== id);
  state.tasks.forEach((t) => { t.deps = t.deps.filter((d) => d !== id); });
  for (const s of state.stations) state.order[s] = state.order[s].filter((x) => x !== id);
  expanded.delete(id);
}

/* ================= 导出 ================= */
function exportJSON() {
  const res = lastResult;
  const byId = {};
  state.tasks.forEach((t) => { byId[t.id] = t; });
  const payload = {
    方案: state.name,
    导出时间: new Date().toISOString(),
    检查支线: state.branchEnabled ? '启用' : '未启用',
    总耗时分钟: res.error ? null : res.total,
    关键链路: res.error ? null : res.criticalPath.map((id) => ({ id, 名称: taskName(id) })),
    工位顺序: state.order,
    卡片: state.tasks.map((t) => ({
      id: t.id,
      名称: t.name,
      工位: t.station,
      时长分钟: t.duration,
      前置: t.deps,
      检查支线: !!t.optional,
      排程: res.sched && res.sched[t.id] ? res.sched[t.id] : null,
    })),
    计算依据: res.error ? { 错误: res.error, 链路: res.cycle } :
      Object.fromEntries(Object.keys(res.sched).map((id) => {
        const b = res.basis[id];
        return [id, {
          名称: taskName(id),
          开工: res.sched[id].start,
          完工: res.sched[id].end,
          开工规则: b.rule,
          前置完工: Object.fromEntries(b.deps.map((d) => [d.name, d.end])),
          同工位前一张: b.stationPred ? { id: b.stationPred, 名称: taskName(b.stationPred), 完工: b.stationPredEnd } : null,
        }];
      })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `排程计算依据-${state.planKey}-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  showMessage('已导出 JSON, 含每张卡的开工规则、前置完工时间与关键链路, 可供核对。', 'ok');
}

/* ================= 自检 ================= */
function runSelfChecks() {
  const results = [];
  const ok = (name, cond, detail) => results.push({ name, pass: !!cond, detail });

  // 样例总耗时与关键链路(两个可并行工位)
  {
    const st = freshState('A');
    const r = compute(st);
    ok('方案A 主流程总耗时 = 80 分钟', !r.error && r.total === 80, `实际 ${r.error || r.total}`);
    ok('方案A 关键链路 = 开屏准备→通电开屏→核心装配→数据复核→关机收尾→清场记录',
      !r.error && r.criticalPath.join(',') === 'a1,a2,a3,a7,a8,a9',
      r.error ? r.error : r.criticalPath.map((id) => PLANS.A.tasks.find((t) => t.id === id).name).join('→'));
  }

  // 合法重排: 工装点检移到工位一最前
  {
    const st = freshState('A');
    const before = compute(st);
    const snap = JSON.stringify({ tasks: st.tasks, order: st.order });
    const ord = st.order['工位一'].filter((x) => x !== 'a10');
    ord.unshift('a10');
    st.order['工位一'] = ord;
    const r = compute(st);
    ok('合法重排: 工装点检提到最前, 无冲突且总耗时 = 90 分钟',
      !r.error && r.total === 90 && r.sched.a1.start === 10,
      r.error ? r.error : `总耗时 ${before.total} → ${r.total}, 开屏准备开工 ${r.sched.a1.start}`);
    // 撤销恢复
    const restored = JSON.parse(snap);
    st.tasks = restored.tasks; st.order = restored.order;
    const r2 = compute(st);
    ok('撤销重排后恢复: 总耗时回到 80 分钟', !r2.error && r2.total === 80, `实际 ${r2.error || r2.total}`);
  }

  // 循环请求: 让「开屏准备」依赖「核心装配」
  {
    const st = freshState('A');
    const chk = checkAddDep(st.tasks, 'a1', 'a3');
    ok('循环请求被拒绝: 开屏准备 ⇢ 核心装配',
      chk.cycle && chk.chain.join(',') === 'a1,a2,a3,a1',
      chk.cycle ? `链路 ${chk.chain.join('→')}` : '未检出循环');
  }

  // 死锁重排: 数据复核拖到参数自检之前(它依赖参数自检)
  {
    const st = freshState('A');
    const ord = st.order['工位二'].filter((x) => x !== 'a7');
    ord.unshift('a7');
    st.order['工位二'] = ord;
    const r = compute(st);
    ok('死锁重排被拦截: 数据复核不能排在参数自检之前',
      !!r.error && r.cycle.includes('a7') && r.cycle.includes('a4'),
      r.error ? `链路 ${r.cycle.join('→')}` : '未检出');
  }

  // 检查支线: 启用后下游起点随实际完成时间调整
  {
    const st = freshState('A');
    const off = compute(st);
    st.branchEnabled = true;
    const on = compute(st);
    ok('支线未启用时主流程可运行(总耗时 80)', !off.error && off.total === 80, `实际 ${off.error || off.total}`);
    ok('启用支线后数据复核开工 55 → 70, 总耗时 80 → 95',
      !on.error && on.sched.a7.start === 70 && on.total === 95,
      on.error ? on.error : `数据复核 ${off.sched.a7.start}→${on.sched.a7.start}, 总耗时 ${off.total}→${on.total}`);
  }

  // 方案B
  {
    const st = freshState('B');
    const off = compute(st);
    st.branchEnabled = true;
    const on = compute(st);
    ok('方案B 总耗时: 支线关 73 分钟 / 开 83 分钟',
      !off.error && off.total === 73 && !on.error && on.total === 83,
      `实际 ${off.error || off.total} / ${on.error || on.total}`);
  }

  const box = $('#checks');
  box.className = '';
  box.innerHTML = '<table>' + results.map((r) =>
    `<tr class="${r.pass ? 'pass' : 'fail'}"><td>${r.pass ? '✓' : '✗'}</td>` +
    `<td>${r.name}</td><td>${r.detail}</td></tr>`
  ).join('') + '</table>';
  const failed = results.filter((r) => !r.pass).length;
  showMessage(failed ? `自检完成: ${failed} 项未通过` : `自检全部通过 (${results.length} 项)`, failed ? 'error' : 'ok');
}

function freshState(key) {
  const p = clone(PLANS[key]);
  return { planKey: key, name: p.name, stations: p.stations, tasks: p.tasks, order: p.order, branchEnabled: false };
}

/* ================= 事件绑定 ================= */
function init() {
  const sel = $('#planSelect');
  Object.keys(PLANS).forEach((k) => {
    const opt = document.createElement('option');
    opt.value = k;
    opt.textContent = PLANS[k].name;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => loadPlan(sel.value));
  $('#branchToggle').addEventListener('change', (e) => {
    pushUndo(e.target.checked ? '启用检查支线' : '停用检查支线');
    state.branchEnabled = e.target.checked;
    showMessage(e.target.checked
      ? '已启用检查支线, 后续依赖卡片的起点已按实际完成时间重算'
      : '已停用检查支线, 主流程不受影响', 'ok');
    render();
  });
  $('#undoBtn').addEventListener('click', undo);
  $('#exportBtn').addEventListener('click', exportJSON);
  $('#checkBtn').addEventListener('click', runSelfChecks);
  loadPlan('A');
}

init();
