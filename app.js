/* global TimelineSolver */
'use strict';

const $ = sel => document.querySelector(sel);
const uid = () => 'id' + Math.random().toString(36).slice(2, 9);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = { events: [], relations: [] };
let lastSolve = null;
let prevDerived = {};
let changedEvents = new Set();

const eventById = id => state.events.find(e => e.id === id);
const relationById = id => state.relations.find(r => r.id === id);
const evName = id => (eventById(id) || {}).name || '?';

/* ---------------- 状态 ---------------- */

function snapshot() {
  return JSON.parse(JSON.stringify({ events: state.events, relations: state.relations }));
}

function persist() {
  try { localStorage.setItem('oh-state', JSON.stringify(snapshot())); } catch (e) { /* ignore */ }
}

function recompute() {
  const res = TimelineSolver.solve(state.events, state.relations);
  changedEvents = new Set();
  if (res.feasible) {
    for (const e of state.events) {
      const p = prevDerived[e.id] || {};
      const c = res.derived[e.id] || {};
      const key = d => [d.lower && d.lower.value, d.upper && d.upper.value].join(',');
      if (key(p) !== key(c)) changedEvents.add(e.id);
    }
    prevDerived = res.derived;
  }
  lastSolve = res;
  persist();
  render();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove('show'), 1800);
}

/* ---------------- 标签 ---------------- */

function edgeLabel(edge) {
  const s = edge.src;
  if (s.kind === 'bound') {
    const name = evName(s.eventId);
    return s.end === 'min'
      ? `直接记录: ${name} 不早于 ${edge.w} 年`
      : `直接记录: ${name} 不晚于 ${-edge.w} 年`;
  }
  const r = relationById(s.id);
  if (!r) return '证词(已删除)';
  return `证词「${r.text}」: ${evName(r.from)} → ${evName(r.to)} 至少相隔 ${r.gap} 年`;
}

function derivedText(id) {
  const d = lastSolve && lastSolve.derived[id];
  if (!lastSolve || !lastSolve.feasible) return '<span class="unknown">推算暂停(存在冲突)</span>';
  const lo = d.lower ? d.lower.value : '未知';
  const hi = d.upper ? d.upper.value : '未知';
  if (!d.lower && !d.upper) return '<span class="unknown">年份未知(仅有相对顺序)</span>';
  return `推算区间: [${lo}, ${hi}]`;
}

/* ---------------- 渲染: 事件 ---------------- */

function renderEvents() {
  const box = $('#event-list');
  box.innerHTML = state.events.map(e => {
    const changed = changedEvents.has(e.id) ? ' flash' : '';
    return `<div class="item${changed}" data-eid="${e.id}">
      <div class="head">
        <span class="name">${esc(e.name)}</span>
        ${e.locked ? '<span class="badge">🔒 已锁定</span>' : ''}
        <button class="mini act-del-event" ${e.locked ? 'disabled' : ''}>删除</button>
      </div>
      <div class="row">
        <input type="number" class="in-min" value="${e.min === null ? '' : e.min}" placeholder="最早(未知)" ${e.locked ? 'disabled' : ''}>
        <input type="number" class="in-max" value="${e.max === null ? '' : e.max}" placeholder="最晚(未知)" ${e.locked ? 'disabled' : ''}>
      </div>
      <div class="derived">${derivedText(e.id)}</div>
      <div class="flags">
        <label><input type="checkbox" class="in-lock" ${e.locked ? 'checked' : ''}> 锁定, 不让改动</label>
      </div>
    </div>`;
  }).join('') || '<p class="hint">还没有事件。</p>';
}

/* ---------------- 渲染: 证词 ---------------- */

function renderRelations() {
  const box = $('#rel-list');
  box.innerHTML = state.relations.map(r => {
    const implied = lastSolve && lastSolve.feasible && lastSolve.dist
      ? lastSolve.dist[r.from][r.to] : -Infinity;
    const impliedTxt = implied !== -Infinity && implied > r.gap
      ? `<div class="implied">经其它证词推算, 实际间隔至少 ${implied} 年</div>` : '';
    return `<div class="item ${r.excluded ? 'excluded' : ''}" data-rid="${r.id}">
      <div class="head">
        <span class="name">${esc(r.text)}</span>
        ${r.locked ? '<span class="badge">🔒 已锁定</span>' : ''}
        ${r.excluded ? '<span class="badge excluded">已暂时排除</span>' : ''}
        <button class="mini act-del-rel" ${r.locked ? 'disabled' : ''}>删除</button>
      </div>
      <div class="row">
        <select class="in-from" ${r.locked ? 'disabled' : ''}>${eventOptions(r.from)}</select>
        <select class="in-to" ${r.locked ? 'disabled' : ''}>${eventOptions(r.to)}</select>
        <input type="number" class="in-gap" value="${r.gap}" step="1" style="max-width:70px" ${r.locked ? 'disabled' : ''}>
      </div>
      <div class="hint">含义: ${esc(evName(r.to))} 至少比 ${esc(evName(r.from))} 晚 ${r.gap} 年${r.gap < 0 ? '(即更早)' : ''}</div>
      ${impliedTxt}
      <div class="flags">
        <label><input type="checkbox" class="in-excl" ${r.excluded ? 'checked' : ''} ${r.locked ? 'disabled' : ''}> 暂时排除</label>
        <label><input type="checkbox" class="in-rlock" ${r.locked ? 'checked' : ''}> 锁定</label>
      </div>
    </div>`;
  }).join('') || '<p class="hint">还没有证词。</p>';
}

function eventOptions(selected) {
  return state.events.map(e =>
    `<option value="${e.id}" ${e.id === selected ? 'selected' : ''}>${esc(e.name)}</option>`).join('');
}

function renderRelForm() {
  $('#rel-from').innerHTML = eventOptions($('#rel-from').value);
  $('#rel-to').innerHTML = eventOptions($('#rel-to').value);
  updateRelHint();
}

function updateRelHint() {
  const f = $('#rel-from').value, t = $('#rel-to').value, g = Number($('#rel-gap').value);
  $('#rel-hint').textContent = (f && t && !Number.isNaN(g))
    ? `含义: ${evName(t)} 至少比 ${evName(f)} 晚 ${g} 年(负数表示更早)`
    : '';
}

/* ---------------- 渲染: 冲突 ---------------- */

function renderConflicts() {
  const box = $('#conflict-panel');
  if (!lastSolve || lastSolve.feasible) { box.innerHTML = ''; return; }
  box.innerHTML = lastSolve.conflicts.map((cyc, i) => {
    const sum = cyc.reduce((s, e) => s + e.w, 0);
    const steps = cyc.map(e => {
      let btn = '';
      if (e.src.kind === 'relation') {
        const r = relationById(e.src.id);
        if (r && !r.locked && !r.excluded)
          btn = `<button class="mini step-actions act-excl" data-rid="${r.id}">暂时排除此证词</button>`;
        else if (r && r.locked)
          btn = '<span class="badge">🔒 已锁定, 不能排除</span>';
      }
      return `<li>${esc(edgeLabel(e))}${btn}</li>`;
    }).join('');
    return `<div class="conflict">
      <h3>矛盾链条 ${i + 1}</h3>
      <ol>${steps}</ol>
      <p class="verdict">沿这条链推一圈, 同一事件要比自己晚 ${sum} 年 —— 自相矛盾。可暂时排除其中一条未锁定的证词再观察。</p>
    </div>`;
  }).join('');
}

/* ---------------- 渲染: 歧义 ---------------- */

function renderAmbiguity() {
  const box = $('#ambiguity-panel');
  if (!lastSolve || !lastSolve.feasible) { box.innerHTML = ''; return; }
  const pairs = lastSolve.ambiguousPairs;
  if (!pairs.length) {
    box.innerHTML = '<div class="card"><h2>顺序歧义</h2><p class="hint">当前所有事件对的先后顺序均被唯一确定。</p></div>';
    return;
  }
  const items = pairs.map(([a, b]) => `<li>${esc(evName(a))} ↔ ${esc(evName(b))}: 先后未定</li>`).join('');
  box.innerHTML = `<div class="card"><h2>顺序歧义(保留, 不强行定序)</h2>
    <ul>${items}</ul>
    <p class="hint">存在多种可行顺序, 以上事件对在当前证词下两种排法都成立。</p></div>`;
}

/* ---------------- 渲染: 时间轴 ---------------- */

function renderTimeline() {
  const box = $('#timeline');
  if (!state.events.length) { box.innerHTML = '<p class="hint">先添加事件。</p>'; return; }
  if (!lastSolve.feasible) {
    box.innerHTML = '<p class="hint">证词存在冲突, 先处理上面的矛盾链条, 时间轴才可绘制。</p>';
    return;
  }
  let lo = Infinity, hi = -Infinity;
  for (const e of state.events) {
    const d = lastSolve.derived[e.id];
    if (d.lower) lo = Math.min(lo, d.lower.value);
    if (d.upper) hi = Math.max(hi, d.upper.value);
  }
  if (!isFinite(lo)) { box.innerHTML = '<p class="hint">所有事件年份均未知, 只有相对顺序(见左侧推算与下方歧义列表)。</p>'; return; }
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = Math.max(1, Math.round((hi - lo) * 0.2));
  const x0 = lo - pad, x1 = hi + pad;

  const W = 820, ML = 110, MR = 24, MT = 26, RH = 38, MB = 8;
  const H = MT + state.events.length * RH + MB;
  const plotW = W - ML - MR;
  const sx = v => ML + (v - x0) / (x1 - x0) * plotW;

  const span = x1 - x0;
  const step = span > 60 ? 10 : span > 25 ? 5 : span > 12 ? 2 : 1;
  let ticks = '';
  for (let y = Math.ceil(x0 / step) * step; y <= x1; y += step) {
    ticks += `<line x1="${sx(y)}" y1="${MT - 6}" x2="${sx(y)}" y2="${H - MB}" />
              <text x="${sx(y)}" y="${MT - 10}" text-anchor="middle">${y}</text>`;
  }

  const rows = state.events.map((e, i) => {
    const cy = MT + i * RH + RH / 2;
    const d = lastSolve.derived[e.id];
    const label = `<text class="row-label" x="${ML - 8}" y="${cy + 4}" text-anchor="end">${esc(e.name)}${e.locked ? ' 🔒' : ''}</text>`;
    if (!d.lower && !d.upper)
      return `<g>${label}<text class="row-note" x="${ML + 10}" y="${cy + 4}">年份未知(仅有相对顺序)</text></g>`;
    const L = d.lower ? sx(d.lower.value) : ML;
    const R = d.upper ? sx(d.upper.value) : W - MR;
    let body = '';
    if (d.lower && d.upper && d.lower.value === d.upper.value) {
      body = `<rect class="bar point" x="${L - 4}" y="${cy - 7}" width="8" height="14" transform="rotate(45 ${L} ${cy})"/>`;
    } else {
      body = `<rect class="bar" x="${L}" y="${cy - 7}" width="${Math.max(R - L, 2)}" height="14" rx="3"/>`;
    }
    if (!d.lower)
      body += `<polygon class="bar-open" points="${ML},${cy} ${ML + 12},${cy - 8} ${ML + 12},${cy + 8}"/>`;
    if (!d.upper)
      body += `<polygon class="bar-open" points="${W - MR},${cy} ${W - MR - 12},${cy - 8} ${W - MR - 12},${cy + 8}"/>`;
    const handles =
      (d.lower ? `<circle class="endpoint" cx="${L}" cy="${cy}" r="5" data-eid="${e.id}" data-end="lower"><title>最早 ${d.lower.value} 年, 点击查看出处</title></circle>` : '') +
      (d.upper ? `<circle class="endpoint" cx="${R}" cy="${cy}" r="5" data-eid="${e.id}" data-end="upper"><title>最晚 ${d.upper.value} 年, 点击查看出处</title></circle>` : '');
    const cls = changedEvents.has(e.id) ? ' class="flash"' : '';
    return `<g${cls}>${label}${body}${handles}</g>`;
  }).join('');

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="时间轴">
    <g class="axis">${ticks}</g>${rows}</svg>`;
}

/* ---------------- 渲染: 出处 ---------------- */

function showProvenance(eventId, end) {
  const box = $('#provenance');
  if (!lastSolve.feasible) { box.innerHTML = '<p class="hint">存在冲突, 暂无推算结果。</p>'; return; }
  const ev = eventById(eventId);
  const b = lastSolve.derived[eventId][end];
  const which = end === 'lower' ? '最早' : '最晚';
  if (!b) {
    box.innerHTML = `<p>事件「${esc(ev.name)}」的${which}年份: <span class="value">未知</span> —— 没有任何说法撑住这一端。</p>`;
    return;
  }
  const items = b.chain.map((e, i) => `<li>${esc(edgeLabel(e))}</li>`).join('');
  box.innerHTML = `<p>事件「${esc(ev.name)}」的${which}年份 = <span class="value">${b.value}</span>, 由以下说法撑住(从直接记录沿链推出):</p>
    <ol>${items}</ol>`;
}

/* ---------------- 渲染总入口 ---------------- */

function render() {
  renderEvents();
  renderRelations();
  renderRelForm();
  renderConflicts();
  renderTimeline();
  renderAmbiguity();
}

/* ---------------- 交互 ---------------- */

$('#event-form').addEventListener('submit', ev => {
  ev.preventDefault();
  const name = $('#ev-name').value.trim();
  if (!name) return;
  const num = id => ($(id).value === '' ? null : Number($(id).value));
  state.events.push({ id: uid(), name, min: num('#ev-min'), max: num('#ev-max'), locked: false });
  $('#ev-name').value = ''; $('#ev-min').value = ''; $('#ev-max').value = '';
  recompute();
});

$('#rel-form').addEventListener('submit', ev => {
  ev.preventDefault();
  const text = $('#rel-text').value.trim();
  const from = $('#rel-from').value, to = $('#rel-to').value;
  const gap = Number($('#rel-gap').value);
  if (!text || !from || !to || Number.isNaN(gap)) return;
  if (from === to) { toast('起点和终点不能是同一事件'); return; }
  state.relations.push({ id: uid(), text, from, to, gap, locked: false, excluded: false });
  $('#rel-text').value = '';
  recompute();
});

['#rel-from', '#rel-to', '#rel-gap'].forEach(s => $(s).addEventListener('input', updateRelHint));

$('#event-list').addEventListener('change', ev => {
  const item = ev.target.closest('.item');
  if (!item) return;
  const e = eventById(item.dataset.eid);
  if (!e) return;
  if (ev.target.classList.contains('in-min')) e.min = ev.target.value === '' ? null : Number(ev.target.value);
  else if (ev.target.classList.contains('in-max')) e.max = ev.target.value === '' ? null : Number(ev.target.value);
  else if (ev.target.classList.contains('in-lock')) e.locked = ev.target.checked;
  else return;
  recompute();
});

$('#event-list').addEventListener('click', ev => {
  if (!ev.target.classList.contains('act-del-event')) return;
  const id = ev.target.closest('.item').dataset.eid;
  state.events = state.events.filter(e => e.id !== id);
  state.relations = state.relations.filter(r => r.from !== id && r.to !== id);
  recompute();
});

$('#rel-list').addEventListener('change', ev => {
  const item = ev.target.closest('.item');
  if (!item) return;
  const r = relationById(item.dataset.rid);
  if (!r) return;
  if (ev.target.classList.contains('in-from')) r.from = ev.target.value;
  else if (ev.target.classList.contains('in-to')) r.to = ev.target.value;
  else if (ev.target.classList.contains('in-gap')) r.gap = Number(ev.target.value);
  else if (ev.target.classList.contains('in-excl')) r.excluded = ev.target.checked;
  else if (ev.target.classList.contains('in-rlock')) r.locked = ev.target.checked;
  else return;
  recompute();
});

$('#rel-list').addEventListener('click', ev => {
  if (!ev.target.classList.contains('act-del-rel')) return;
  const id = ev.target.closest('.item').dataset.rid;
  state.relations = state.relations.filter(r => r.id !== id);
  recompute();
});

$('#conflict-panel').addEventListener('click', ev => {
  if (!ev.target.classList.contains('act-excl')) return;
  const r = relationById(ev.target.dataset.rid);
  if (r) { r.excluded = true; recompute(); toast(`已暂时排除「${r.text}」`); }
});

$('#timeline').addEventListener('click', ev => {
  const t = ev.target.closest('.endpoint');
  if (t) showProvenance(t.dataset.eid, t.dataset.end);
});

/* ---------------- 工具栏 ---------------- */

$('#btn-sample').addEventListener('click', () => { loadSample(); toast('已载入内置示例'); });

$('#btn-lock-a').addEventListener('click', () => {
  const a = state.events.find(e => e.name === 'A');
  if (!a) { toast('当前没有名为 A 的事件, 请先载入内置示例'); return; }
  a.min = 12; a.max = 12;
  recompute();
  toast('已把 A 锁定为 12 年, 查看矛盾链条');
});

function saveDraft(slot) {
  try {
    localStorage.setItem('oh-draft-' + slot, JSON.stringify(snapshot()));
    toast(`已存为草稿${slot}`);
  } catch (e) { toast('保存失败'); }
}

function loadDraft(slot) {
  const raw = localStorage.getItem('oh-draft-' + slot);
  if (!raw) { toast(`草稿${slot}还是空的`); return; }
  const s = JSON.parse(raw);
  state.events = s.events || [];
  state.relations = s.relations || [];
  prevDerived = {};
  recompute();
  toast(`已读入草稿${slot}`);
}

$('#btn-save-a').addEventListener('click', () => saveDraft('甲'));
$('#btn-load-a').addEventListener('click', () => loadDraft('甲'));
$('#btn-save-b').addEventListener('click', () => saveDraft('乙'));
$('#btn-load-b').addEventListener('click', () => loadDraft('乙'));

$('#btn-clear').addEventListener('click', () => {
  if (!confirm('清空当前所有事件与证词?')) return;
  state = { events: [], relations: [] };
  prevDerived = {};
  recompute();
});

$('#btn-export').addEventListener('click', () => {
  const res = lastSolve;
  const data = {
    exportedAt: new Date().toISOString(),
    events: state.events.map(e => ({
      name: e.name,
      recordedMin: e.min,
      recordedMax: e.max,
      locked: e.locked,
      derived: res.feasible ? {
        lower: res.derived[e.id].lower && res.derived[e.id].lower.value,
        upper: res.derived[e.id].upper && res.derived[e.id].upper.value,
        lowerSupportedBy: res.derived[e.id].lower ? res.derived[e.id].lower.chain.map(edgeLabel) : [],
        upperSupportedBy: res.derived[e.id].upper ? res.derived[e.id].upper.chain.map(edgeLabel) : [],
      } : null,
    })),
    testimonies: state.relations.map(r => ({
      text: r.text,
      from: evName(r.from),
      to: evName(r.to),
      minGapYears: r.gap,
      locked: r.locked,
      status: r.excluded ? '暂时排除' : '起作用',
    })),
    feasible: res.feasible,
    conflicts: res.conflicts.map(cyc => cyc.map(edgeLabel)),
    ambiguousPairs: res.ambiguousPairs.map(([a, b]) => [evName(a), evName(b)]),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '口述史时间轴-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
  toast('已导出(含起作用的证词与暂时排除项)');
});

/* ---------------- 内置示例(需求 5) ---------------- */

function loadSample() {
  const A = uid(), B = uid(), C = uid();
  state = {
    events: [
      { id: A, name: 'A', min: 10, max: 12, locked: false },
      { id: B, name: 'B', min: null, max: null, locked: false },
      { id: C, name: 'C', min: null, max: 14, locked: false },
    ],
    relations: [
      { id: uid(), text: '证词一: B 至少比 A 晚 2 年', from: A, to: B, gap: 2, locked: false, excluded: false },
      { id: uid(), text: '证词二: C 至少比 B 晚 1 年', from: B, to: C, gap: 1, locked: false, excluded: false },
    ],
  };
  prevDerived = {};
  recompute();
}

/* ---------------- 启动 ---------------- */

(function init() {
  let restored = null;
  try { restored = JSON.parse(localStorage.getItem('oh-state')); } catch (e) { /* ignore */ }
  if (restored && (restored.events.length || restored.relations.length)) {
    state.events = restored.events;
    state.relations = restored.relations;
    recompute();
  } else {
    loadSample();
  }
})();
