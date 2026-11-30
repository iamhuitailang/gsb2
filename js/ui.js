// UI 层:所有 DOM 交互。布局/状态规则全部来自 core.js,本文件只负责渲染与事件。
import {
  BP_IDS,
  BREAKPOINTS,
  applyPerCardOverrides,
  cellMetrics,
  computeLayout,
  createSampleState,
  deserialize,
  effectiveCard,
  lockGroup,
  moveSelected,
  reorderTo,
  runSelfChecks,
  serialize,
  unlockGroup,
  updateShared,
} from './core.js';
import { Store } from './store.js';

const $ = (sel, root = document) => root.querySelector(sel);

let store;
let toastTimer = null;
const marquee = { active: false, startX: 0, startY: 0, additive: false };

function toast(msg, kind = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function flash(ids) {
  for (const id of ids) {
    const node = $(`[data-card-id="${id}"]`);
    if (!node) continue;
    node.classList.remove('flash');
    void node.offsetWidth; // 重启动画
    node.classList.add('flash');
  }
}

function state() {
  return store.present;
}

function bpMeta(bpId) {
  return BREAKPOINTS.find((b) => b.id === bpId);
}

function groupMap(s) {
  const m = new Map();
  for (const g of s.groups) for (const id of g.cardIds) m.set(id, g);
  return m;
}

// ---------- 渲染入口 ----------

function render() {
  const s = state();
  renderTopbar(s);
  renderSidebar(s);
  renderCanvas(s);
}

function renderTopbar(s) {
  $('#bp-tabs').innerHTML = BREAKPOINTS.map((b) => {
    const active = b.id === s.activeBp ? 'active' : '';
    return `<button class="tab ${active}" data-bp="${b.id}">${b.label}<span class="tab-sub">${b.stageWidth}px · ${s.shared.columns[b.id]}列</span></button>`;
  }).join('');

  $('#btn-undo').disabled = !store.canUndo();
  $('#btn-redo').disabled = !store.canRedo();
  const hist = store.historyLabels();
  $('#btn-undo').title = hist.past.length ? `撤销:${hist.past[hist.past.length - 1]}` : '没有可撤销的操作';
  $('#btn-redo').title = hist.future.length ? `重做:${hist.future[hist.future.length - 1]}` : '没有可重做的操作';
}

function renderSidebar(s) {
  const bp = s.activeBp;
  const sh = s.shared;

  // --- 共用配置(三种屏宽共用) ---
  $('#shared-columns').innerHTML = BREAKPOINTS.map(
    (b) => `
    <label class="mini-field">
      <span>${b.label}列数</span>
      <input type="number" min="1" max="6" data-shared-col="${b.id}" value="${sh.columns[b.id]}">
    </label>`,
  ).join('');
  $('#shared-gap').value = sh.gap;
  $('#shared-padding').value = sh.padding;

  // --- 选中卡片批量编辑 ---
  const sel = s.selection;
  const panel = $('#selected-panel');
  if (sel.length === 0) {
    panel.innerHTML = `<p class="hint">未选中卡片。单击选择,按住 Shift / ⌘ 单击加选;在画布空白处按住拖拽可框选。</p>`;
  } else {
    const gmap = groupMap(s);
    const touchedGroups = new Set(sel.map((id) => gmap.get(id)?.id).filter(Boolean));
    panel.innerHTML = `
      <div class="sel-head">已选 <strong>${sel.length}</strong> 张:${sel.map((id) => `<code>${id}</code>`).join(' ')}</div>
      <div class="field-row">
        <label class="mini-field"><span>留白(内边距 px)</span>
          <input type="number" min="0" max="64" id="batch-padding" placeholder="共用 ${sh.padding}"></label>
        <label class="mini-field"><span>占列数(1–6)</span>
          <input type="number" min="1" max="6" id="batch-span" placeholder="默认 ${sh.columns[bp]}"></label>
      </div>
      <div class="field-block">
        <span class="field-label">比例(写入${bpMeta(bp).label}独立配置)</span>
        <div class="preset-row" id="ratio-presets">
          <button data-r="3,4">竖 3:4</button>
          <button data-r="2,3">竖 2:3</button>
          <button data-r="1,1">方 1:1</button>
          <button data-r="4,3">横 4:3</button>
          <button data-r="3,2">横 3:2</button>
          <button data-r="16,9">横 16:9</button>
        </div>
        <div class="field-row">
          <label class="mini-field"><span>自定义 宽</span><input type="number" min="1" id="ratio-w" placeholder="W"></label>
          <label class="mini-field"><span>自定义 高</span><input type="number" min="1" id="ratio-h" placeholder="H"></label>
          <button class="btn small" id="apply-ratio-custom">应用</button>
        </div>
      </div>
      <div class="field-row">
        <button class="btn small" id="btn-lock">${touchedGroups.size ? '解除所在组锁定' : '锁定为一组(相对位置)'}</button>
        <button class="btn small" id="btn-clear-overrides">清除本屏宽独立值</button>
      </div>
      <p class="hint">键盘:<b>← →</b> 移位(组整体移动)、<b>[ ]</b> 调占列、<b>Esc</b> 取消选择、<b>⌘/Ctrl+Z</b> 撤销。</p>`;

    $('#batch-padding').addEventListener('change', (e) => {
      const v = toIntOrNull(e.target.value);
      commitOverrides(sel, { padding: v }, v == null ? '清除留白独立值' : `批量改留白 → ${v}px`);
    });
    $('#batch-span').addEventListener('change', (e) => {
      const v = toIntOrNull(e.target.value);
      commitOverrides(sel, { span: v }, v == null ? '清除占列独立值' : `批量改占列 → ${v}列`);
    });
    $('#ratio-presets').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-r]');
      if (!btn) return;
      const [w, h] = btn.dataset.r.split(',').map(Number);
      commitOverrides(sel, { ratioW: w, ratioH: h }, `批量改比例 → ${w}:${h}`);
    });
    $('#apply-ratio-custom').addEventListener('click', () => {
      const w = parseInt($('#ratio-w').value, 10);
      const h = parseInt($('#ratio-h').value, 10);
      if (!(w > 0 && h > 0)) return toast('比例的宽、高必须是正整数', 'warn');
      commitOverrides(sel, { ratioW: w, ratioH: h }, `批量改比例 → ${w}:${h}`);
    });
    $('#btn-lock').addEventListener('click', () => {
      if (touchedGroups.size) {
        let next = s;
        for (const gid of touchedGroups) next = unlockGroup(next, gid);
        store.commit('解除组锁定', next);
        toast(`已解除 ${touchedGroups.size} 个锁定组`);
      } else {
        store.commit('锁定卡片相对位置', lockGroup(s, sel));
        toast(`已将 ${sel.length} 张卡锁定为一组,重排时整体移动`);
      }
    });
    $('#btn-clear-overrides').addEventListener('click', () => {
      commitOverrides(sel, { span: null, padding: null, ratioW: null, ratioH: null }, '清除独立配置,回归共用值');
    });
  }

  // --- 当前屏宽的独立修改清单(明确展示哪些值被保留) ---
  const rows = [];
  for (const id of s.order) {
    const ov = s.per[bp]?.[id];
    if (!ov) continue;
    const chips = Object.entries(ov).map(
      ([k, v]) =>
        `<span class="ov-chip">${overrideLabel(k)}=<b>${k.startsWith('ratio') ? v : v}</b>
          <button data-reset-card="${id}" data-reset-key="${k}" title="移除该独立值,回归共用">×</button></span>`,
    );
    rows.push(`<div class="ov-row"><code>${id}</code> ${chips.join('')}</div>`);
  }
  $('#override-list').innerHTML = rows.length
    ? rows.join('')
    : `<p class="hint">${bpMeta(bp).label}暂无独立修改,所有卡片跟随共用配置。</p>`;

  $('#override-list').querySelectorAll('button[data-reset-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const patch = { [btn.dataset.resetKey]: null };
      commitOverrides([btn.dataset.resetCard], patch, `清除 ${btn.dataset.resetCard} 的${overrideLabel(btn.dataset.resetKey)}独立值`);
    });
  });
}

function overrideLabel(key) {
  return { span: '占列', padding: '留白', ratioW: '比例宽', ratioH: '比例高' }[key] || key;
}

function commitOverrides(ids, patch, label) {
  const bp = state().activeBp;
  store.commit(label, (s) => applyPerCardOverrides(s, bp, ids, patch));
  toast(`${label}(${bpMeta(bp).label},${ids.length} 张)`);
  flash(ids);
}

function toIntOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

// ---------- 画布 ----------

function renderCanvas(s) {
  const bp = s.activeBp;
  const meta = bpMeta(bp);
  const layout = computeLayout(s, bp, meta.stageWidth);
  const { unit, gap, columns } = layout;

  const stage = $('#stage');
  stage.style.width = `${meta.stageWidth}px`;
  stage.style.gridTemplateColumns = `repeat(${columns}, 1fr)`;
  stage.style.gap = `${gap}px`;
  stage.style.gridAutoRows = `${unit}px`;
  stage.classList.toggle('show-ruler', s.showRuler);
  $('#stage-meta').textContent = `${meta.label}模拟屏宽 ${meta.stageWidth}px · ${columns} 列 · 列宽单位 ${unit.toFixed(1)}px · 间距 ${gap}px`;

  // 列参考线
  const ruler = $('#ruler');
  ruler.style.width = `${meta.stageWidth}px`;
  ruler.innerHTML = Array.from({ length: columns }, (_, i) => `<span style="left:${i * (unit + gap)}px;width:${unit}px">列${i + 1}</span>`).join('');

  const gmap = groupMap(s);
  const selected = new Set(s.selection);

  stage.innerHTML = [...layout.placements.values()]
    .map((p) => {
      const e = effectiveCard(s, p.cardId, bp);
      const card = e.values;
      const group = gmap.get(p.cardId);
      const ovCount = Object.values(e.overrides).filter(Boolean).length;
      const cls = [
        'card',
        selected.has(p.cardId) ? 'selected' : '',
        p.overflow ? 'overflow' : '',
        p.wrapsGroup ? 'group-wrapped' : '',
        group ? 'locked' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const ratioText = `${card.ratioW}:${card.ratioH}`;
      return `
      <div class="${cls}" data-card-id="${p.cardId}" draggable="true"
           style="grid-column:${p.col} / span ${p.span};grid-row:${p.row} / span ${p.rowSpan};padding:${card.padding}px">
        <div class="card-inner" style="aspect-ratio:${card.ratioW} / ${card.ratioH}">
          <div class="card-head">
            <span class="card-name">${p.cardId} · ${e.card.name}</span>
            ${group ? `<span class="badge group">组 ${group.id}#${p.groupIndex + 1}</span>` : ''}
            ${ovCount ? `<span class="badge ov" title="本屏宽有 ${ovCount} 项独立修改">独立×${ovCount}</span>` : ''}
          </div>
          <div class="card-badges">
            <span class="badge pos">行${p.row} 列${p.col} · 占${p.span}×${p.rowSpan}</span>
            <span class="badge ratio">${ratioText}${p.span !== p.requestedSpan ? ` · 申请${p.requestedSpan}列` : ''}</span>
            ${p.overflow ? `<span class="badge danger">超宽:需${p.requestedSpan}列 &gt; ${columns}列,已收窄</span>` : ''}
            ${p.wrapsGroup ? `<span class="badge warn">组内换行</span>` : ''}
          </div>
        </div>
      </div>`;
    })
    .join('');

  // 告警区
  const warn = $('#warnings');
  if (layout.warnings.length === 0) {
    warn.innerHTML = `<span class="warn-ok">✓ 当前屏宽无超宽/换行告警</span>`;
  } else {
    warn.innerHTML = layout.warnings
      .map((w) => `<span class="warn-item ${w.type}">⚠ ${w.message}</span>`)
      .join('');
  }

  bindCardEvents(s);
}

function bindCardEvents(s) {
  const stage = $('#stage');
  stage.querySelectorAll('.card').forEach((cardEl) => {
    const id = cardEl.dataset.cardId;

    cardEl.addEventListener('click', (e) => {
      if (marquee.active) return;
      const sel = new Set(state().selection);
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        sel.has(id) ? sel.delete(id) : sel.add(id);
      } else {
        sel.clear();
        sel.add(id);
      }
      store.replace({ ...state(), selection: [...sel] });
    });

    // HTML5 拖拽重排
    cardEl.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', id);
      e.dataTransfer.effectAllowed = 'move';
      cardEl.classList.add('dragging');
    });
    cardEl.addEventListener('dragend', () => {
      cardEl.classList.remove('dragging');
      $('#insert-line')?.remove();
    });
    cardEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      const rect = cardEl.getBoundingClientRect();
      const before = e.clientX < rect.left + rect.width / 2;
      showInsertLine(rect, before);
      e.dataTransfer.dropEffect = 'move';
      cardEl.dataset.dropBefore = before ? '1' : '0';
    });
    cardEl.addEventListener('drop', (e) => {
      e.preventDefault();
      const dragged = e.dataTransfer.getData('text/plain');
      const before = cardEl.dataset.dropBefore !== '0';
      $('#insert-line')?.remove();
      const next = reorderTo(state(), dragged, id, before);
      if (next !== state()) {
        store.commit(before ? '拖拽前移卡片' : '拖拽后移卡片', next);
        const gmap = groupMap(state());
        const g = gmap.get(dragged);
        toast(g ? `锁定组 ${g.id} 整体移动,组内相对位置不变` : `卡片 ${dragged} 已重排`);
      }
    });
  });
}

function showInsertLine(rect, before) {
  let line = $('#insert-line');
  if (!line) {
    line = document.createElement('div');
    line.id = 'insert-line';
    document.body.appendChild(line);
  }
  line.style.display = 'block';
  line.style.left = `${before ? rect.left : rect.right}px`;
  line.style.top = `${rect.top}px`;
  line.style.height = `${rect.height}px`;
}

function onMarqueeStart(e) {
  if (e.target.closest('.card') && !e.shiftKey) return;
  if (e.button !== 0) return;
  const stage = $('#stage');
  const scrollRect = $('.canvas-scroll').getBoundingClientRect();
  marquee.active = true;
  marquee.additive = e.shiftKey || e.metaKey || e.ctrlKey;
  marquee.startX = e.clientX - scrollRect.left;
  marquee.startY = e.clientY - scrollRect.top;

  const box = $('#marquee');
  box.style.display = 'block';
  box.style.left = `${marquee.startX}px`;
  box.style.top = `${marquee.startY}px`;
  box.style.width = '0px';
  box.style.height = '0px';

  const move = (ev) => {
    const x = ev.clientX - scrollRect.left;
    const y = ev.clientY - scrollRect.top;
    box.style.left = `${Math.min(x, marquee.startX)}px`;
    box.style.top = `${Math.min(y, marquee.startY)}px`;
    box.style.width = `${Math.abs(x - marquee.startX)}px`;
    box.style.height = `${Math.abs(y - marquee.startY)}px`;
  };
  const up = (ev) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    box.style.display = 'none';
    marquee.active = false;
    const stageRect = stage.getBoundingClientRect();
    const x = ev.clientX - scrollRect.left;
    const y = ev.clientY - scrollRect.top;
    const l = Math.min(x, marquee.startX);
    const t = Math.min(y, marquee.startY);
    const r = Math.max(x, marquee.startX);
    const btm = Math.max(y, marquee.startY);
    const hits = [];
    stage.querySelectorAll('.card').forEach((el) => {
      const cr = el.getBoundingClientRect();
      const cl = cr.left - scrollRect.left;
      const ct = cr.top - scrollRect.top;
      const intersects = cl < r && cl + cr.width > l && ct < btm && ct + cr.height > t && cl >= stageRect.left - scrollRect.left - 1;
      if (intersects) hits.push(el.dataset.cardId);
    });
    const sel = new Set(marquee.additive ? state().selection : []);
    hits.forEach((id) => sel.add(id));
    store.replace({ ...state(), selection: [...sel] });
    if (hits.length) toast(`框选 ${hits.length} 张卡片,可在左侧批量改留白/比例`);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
}

// ---------- 预览下一屏宽 ----------

function openPreview() {
  const s = state();
  const idx = BP_IDS.indexOf(s.activeBp);
  const nextBp = BREAKPOINTS[(idx + 1) % BREAKPOINTS.length];
  const layout = computeLayout(s, nextBp.id, nextBp.stageWidth);
  const ordered = s.order.map((id) => layout.placements.get(id));
  const wrapIds = new Set();
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].row > ordered[i - 1].row) wrapIds.add(ordered[i].cardId);
  }

  const cards = [...layout.placements.values()]
    .map((p) => {
      const e = effectiveCard(s, p.cardId, nextBp.id);
      return `<div class="mini-card ${p.overflow ? 'overflow' : ''} ${wrapIds.has(p.cardId) ? 'wraps' : ''}"
        style="grid-column:${p.col} / span ${p.span};grid-row:${p.row} / span ${p.rowSpan}">
        <b>${p.cardId}</b><span>行${p.row}列${p.col} · ${p.span}×${p.rowSpan}</span>
        ${wrapIds.has(p.cardId) ? '<em class="tag">换行</em>' : ''}
        ${p.overflow ? `<em class="tag danger">超宽收窄</em>` : ''}
        <small>${e.values.ratioW}:${e.values.ratioH}</small>
      </div>`;
    })
    .join('');

  const modal = $('#preview-modal');
  modal.classList.add('open');
  $('#preview-title').textContent = `下一屏宽预览:${nextBp.label}(${nextBp.stageWidth}px · ${layout.columns} 列)`;
  const grid = $('#preview-grid');
  grid.style.width = `${Math.min(nextBp.stageWidth, 640)}px`;
  grid.style.gridTemplateColumns = `repeat(${layout.columns}, 1fr)`;
  grid.style.gap = `${layout.gap}px`;
  grid.style.gridAutoRows = `${cellMetrics(nextBp.stageWidth, layout.columns, layout.gap).unit}px`;
  grid.innerHTML = cards;
  $('#preview-warnings').innerHTML = layout.warnings.length
    ? layout.warnings.map((w) => `<span class="warn-item ${w.type}">⚠ ${w.message}</span>`).join('')
    : '<span class="warn-ok">✓ 下一屏宽无告警</span>';
}

// ---------- 自检 ----------

function openSelfCheck() {
  const results = runSelfChecks();
  const panel = $('#selfcheck-panel');
  panel.classList.add('open');
  $('#selfcheck-results').innerHTML = results
    .map(
      (r) => `
    <div class="check-row ${r.ok ? 'ok' : 'fail'}">
      <span>${r.ok ? '✓' : '✖'}</span>
      <div><b>${r.name}</b>${r.ok ? '' : `<p class="err">${r.error}</p>`}</div>
    </div>`,
    )
    .join('');
  const failed = results.filter((r) => !r.ok).length;
  toast(failed ? `自检发现 ${failed} 项失败` : `全部 ${results.length} 项自检通过`, failed ? 'warn' : 'ok');
}

// ---------- 导入 / 导出 ----------

function exportConfig() {
  const blob = new Blob([serialize(state())], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'wall-sample-grid.config.json';
  a.click();
  URL.revokeObjectURL(url);
  toast('配置已导出;重新导入后三种屏宽布局应与当前一致');
}

function importConfigText(text, sourceName) {
  try {
    const restored = deserialize(text);
    store.commit(`导入配置(${sourceName})`, restored);
    toast('配置已导入,三种屏宽状态已还原(可用撤销回到导入前)');
  } catch (err) {
    toast(`导入失败:${err.message}`, 'warn');
  }
}

// ---------- 事件绑定 ----------

export function boot() {
  const initial = Store.load(createSampleState());
  store = new Store(initial);
  store.subscribe(render);
  render();

  // 屏宽切换(不进历史:属于视图切换,撤销只还原编辑状态)
  $('#bp-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-bp]');
    if (!btn) return;
    store.replace({ ...state(), activeBp: btn.dataset.bp });
  });

  // 共用配置
  $('#shared-columns').addEventListener('change', (e) => {
    const input = e.target.closest('input[data-shared-col]');
    if (!input) return;
    const bp = input.dataset.sharedCol;
    const n = toIntOrNull(input.value);
    if (!(n >= 1 && n <= 6)) return toast('列数需在 1–6 之间', 'warn');
    const before = state();
    const retained = [];
    for (const id of before.order) if (before.per[bp]?.[id]?.span != null) retained.push(id);
    store.commit(`修改共用列数(${bpMeta(bp).label}→${n})`, (s) => updateShared(s, { columns: { [bp]: n } }));
    flash(before.order.filter((id) => !retained.includes(id)));
    toast(
      retained.length
        ? `${bpMeta(bp).label}列数改为 ${n};${retained.length} 张卡的独立占列保留(${retained.join(', ')})`
        : `${bpMeta(bp).label}列数改为 ${n},该屏宽全部卡片跟随`,
      retained.length ? 'ok' : 'info',
    );
  });
  $('#shared-gap').addEventListener('change', (e) => {
    const n = toIntOrNull(e.target.value);
    if (!(n >= 0 && n <= 60)) return toast('间距需在 0–60px 之间', 'warn');
    store.commit('修改共用间距', (s) => updateShared(s, { gap: n }));
    toast(`共用间距改为 ${n}px,三种屏宽同时生效`);
  });
  $('#shared-padding').addEventListener('change', (e) => {
    const n = toIntOrNull(e.target.value);
    if (!(n >= 0 && n <= 64)) return toast('留白需在 0–64px 之间', 'warn');
    const before = state();
    const bp = before.activeBp;
    const retained = before.order.filter((id) => before.per[bp]?.[id]?.padding != null);
    store.commit('修改共用留白', (s) => updateShared(s, { padding: n }));
    flash(before.order.filter((id) => !retained.includes(id)));
    toast(
      retained.length
        ? `共用留白改为 ${n}px;${retained.length} 张卡的独立留白保留(${retained.join(', ')})`
        : `共用留白改为 ${n}px,未独立修改的卡片全部跟随`,
      retained.length ? 'ok' : 'info',
    );
  });

  // 顶部按钮
  $('#btn-undo').addEventListener('click', () => {
    const label = store.undo();
    if (label) toast(`已撤销:${label}(三种屏宽状态一并复原)`);
  });
  $('#btn-redo').addEventListener('click', () => {
    const label = store.redo();
    if (label) toast(`已重做:${label}`);
  });
  $('#btn-preview').addEventListener('click', openPreview);
  $('#preview-close').addEventListener('click', () => $('#preview-modal').classList.remove('open'));
  $('#preview-modal').addEventListener('click', (e) => {
    if (e.target.id === 'preview-modal') e.currentTarget.classList.remove('open');
  });
  $('#btn-selfcheck').addEventListener('click', openSelfCheck);
  $('#selfcheck-close').addEventListener('click', () => $('#selfcheck-panel').classList.remove('open'));
  $('#btn-ruler').addEventListener('click', () => store.replace({ ...state(), showRuler: !state().showRuler }));
  $('#btn-reset').addEventListener('click', () => {
    if (!confirm('恢复内置固定样例?当前配置可通过撤销找回。')) return;
    store.commit('恢复固定样例', createSampleState());
    toast('已恢复固定样例:中屏 c2 大卡换行、窄屏 c5 独立留白');
  });
  $('#btn-export').addEventListener('click', exportConfig);
  $('#btn-import').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((text) => importConfigText(text, file.name));
    e.target.value = '';
  });

  // 拖拽文件导入
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer.files?.[0];
    if (!file || !file.name.endsWith('.json')) return;
    e.preventDefault();
    file.text().then((text) => importConfigText(text, file.name));
  });

  // 键盘
  const stage = $('#stage');
  stage.tabIndex = 0;
  stage.addEventListener('pointerdown', onMarqueeStart); // 框选只绑定一次,卡片事件在每次渲染时绑定
  stage.addEventListener('keydown', (e) => {
    const s = state();
    if (e.key === 'Escape') {
      store.replace({ ...s, selection: [] });
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      store.redo();
      return;
    }
    if (s.selection.length === 0) return;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const dir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      const next = moveSelected(s, dir);
      if (next === s) return toast('已到端点,无法继续移动', 'warn');
      store.commit(dir < 0 ? '键盘前移卡片' : '键盘后移卡片', next);
      const gmap = groupMap(next);
      const groupIds = new Set(s.selection.map((id) => gmap.get(id)?.id).filter(Boolean));
      const movedIds = groupIds.size
        ? next.groups.filter((g) => groupIds.has(g.id)).flatMap((g) => g.cardIds)
        : s.selection;
      flash(movedIds);
      toast(`${dir < 0 ? '← 前移' : '→ 后移'}:${movedIds.join(', ')}${groupIds.size ? '(锁定组整体移动)' : ''}`, 'ok');
      return;
    }
    if (e.key === '[' || e.key === ']') {
      e.preventDefault();
      const bp = s.activeBp;
      const delta = e.key === '[' ? -1 : 1;
      const patch = {};
      for (const id of s.selection) {
        const cur = effectiveCard(s, id, bp).values.span;
        patch[id] = Math.min(6, Math.max(1, cur + delta));
      }
      let next = s;
      for (const [id, span] of Object.entries(patch)) next = applyPerCardOverrides(next, bp, [id], { span });
      store.commit(delta < 0 ? '键盘减小占列' : '键盘增大占列', next);
      flash(s.selection);
      toast(`${e.key} 占列调整:${Object.entries(patch).map(([id, v]) => `${id}→${v}列`).join('; ')}`);
    }
  });
}

// 模块以 <script type="module"> 引入,DOM 已解析完成,直接启动
boot();
