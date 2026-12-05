/**
 * app.js — 工作台主控制器：控件绑定、重排流水线、拖线、诊断面板、撤销。
 */

import { buildInitialState } from '../engine/sample.js';
import { PAPER_SIZES, MARGIN_PRESETS, resolveGeometry } from '../engine/paper.js';
import { paginate, verifyIntegrity } from '../engine/layout.js';
import { Store } from '../engine/store.js';
import { ReflowScheduler, yieldToBrowser } from '../engine/scheduler.js';
import { MeasureEngine } from './measure.js';
import { Preview } from './preview.js';
import { exportPrintView } from './print.js';

// ---------- 初始化状态 ----------
const initial = buildInitialState();
const defaultMargins = { ...MARGIN_PRESETS.normal };
const store = new Store({
  ...initial,
  geometry: {
    paperKey: 'A4',
    orientation: 'portrait',
    margins: defaultMargins,
    ...resolveGeometry('A4', 'portrait', defaultMargins),
  },
  ui: { zoom: 0.65, showMargins: true, showGuides: true, showBreakMarks: true },
});

// ---------- DOM 句柄 ----------
const $ = (sel) => document.querySelector(sel);
const els = {
  paperSize: $('#paperSize'),
  orientation: $('#orientation'),
  marginPreset: $('#marginPreset'),
  marginTop: $('#marginTop'), marginBottom: $('#marginBottom'),
  marginLeft: $('#marginLeft'), marginRight: $('#marginRight'),
  zoom: $('#zoom'), zoomVal: $('#zoomVal'),
  showMargins: $('#showMargins'), showGuides: $('#showGuides'), showBreakMarks: $('#showBreakMarks'),
  conflictList: $('#conflictList'), conflictCount: $('#conflictCount'),
  undoBtn: $('#undoBtn'), printBtn: $('#printBtn'), resetBtn: $('#resetBtn'),
  reflowBadge: $('#reflowBadge'), integrityBadge: $('#integrityBadge'),
  pageStack: $('#pageStack'), measureHost: $('#measureHost'),
  pagesScroll: $('#pagesScroll'), dragGhost: $('#dragGhost'),
};

// ---------- 控件填充 ----------
for (const [key, p] of Object.entries(PAPER_SIZES)) {
  els.paperSize.add(new Option(p.label, key));
}
for (const [key, m] of Object.entries(MARGIN_PRESETS)) {
  els.marginPreset.add(new Option(m.label, key));
}
els.paperSize.value = 'A4';
els.marginPreset.value = 'normal';

const measure = new MeasureEngine(els.measureHost);
const preview = new Preview(els.pageStack, {
  onToggleKeep: (id) => store.toggleKeep(id),
  onAddBreak: (id) => store.addBreak(id),
  onRemoveBreak: (id) => store.removeBreak(id),
  onSplitDrag: handleSplitDrag,
  onLocate: (id) => preview.scrollToBlock(id),
});
const scheduler = new ReflowScheduler();
let lastLayout = null;
let lastHeights = null;
let lastIntegrity = null;

// ---------- 重排流水线（异步、可取消、不抢焦点） ----------
async function reflow(reason) {
  const state = store.state;
  const g = resolveGeometry(
    state.geometry.paperKey,
    state.geometry.orientation,
    state.geometry.margins,
  );
  state.geometry = { ...state.geometry, ...g };

  scheduler.schedule(
    async (signal) => {
      // 1) 分块测量（内部每块让步），长文档下输入框仍可正常使用
      const heights = await measure.measureAll(
        state.blocks, g.contentWidthPx, signal,
      );
      if (signal.cancelled || !heights) return null;

      // 2) 纯逻辑分页（很快，但若块很多仍切让步，保持响应）
      const measured = state.blocks.map((b) => ({
        id: b.id,
        height: heights.get(b.id) ?? 0,
        keepWithNext: !!b.keepWithNext,
      }));
      const layout = paginate(measured, state.manualBreaks, g.contentHeightPx);

      // 3) 渲染前再让一次，保证浏览器已处理挂起的输入事件与焦点切换
      await yieldToBrowser();
      if (signal.cancelled) return null;
      return { layout, heights };
    },
    {
      onStart: () => {
        els.reflowBadge.hidden = false;
        els.reflowBadge.textContent = `正在重排（${reason}）…`;
      },
      onDone: (result) => {
        if (!result) return;
        lastLayout = result.layout;
        lastHeights = result.heights;
        // 记录重排前的焦点，渲染后若仍在 DOM 中则保持（键控复用下通常不会丢失）
        const activeId = document.activeElement?.dataset?.blockId
          || document.activeElement?.closest?.('[data-block-id]')?.dataset?.blockId
          || null;
        preview.render(store.state, result.layout);
        if (activeId && document.activeElement !== document.body) {
          // 焦点元素仍存在即不做任何干预；仅当其被移除时才尝试恢复
          const stillThere = els.pageStack.querySelector(`[data-block-id="${CSS.escape(activeId)}"]`);
          if (stillThere && !els.pageStack.contains(document.activeElement)) {
            const btn = stillThere.querySelector('button');
            btn?.focus({ preventScroll: true });
          }
        }
        renderConflicts(result.layout);
        updateIntegrity(result.layout);
        els.reflowBadge.hidden = true;
        window.__lastLayout = result.layout; // 供自动化测试读取
        window.__lastIntegrity = lastIntegrity;
      },
      onCancel: () => { els.reflowBadge.hidden = true; },
      onError: (err) => {
        els.reflowBadge.hidden = true;
        console.error('重排失败', err);
      },
    },
  );
}

// ---------- 诊断面板 ----------
const CONFLICT_META = {
  'keep-overflow': { tag: '保留失败', label: '保留组超出单页' },
  'keep-conflict': { tag: '规则冲突', label: '分页与保留冲突' },
  'break-stale': { tag: '分页失效', label: '找不到分页锚点' },
  'break-redundant': { tag: '分页冗余', label: '分页没有实际效果' },
  'block-overflow': { tag: '内容溢出', label: '单块超出页面' },
};

function renderConflicts(layout) {
  const list = els.conflictList;
  list.innerHTML = '';
  const conflicts = layout.conflicts;
  els.conflictCount.textContent = String(conflicts.length);
  els.conflictCount.classList.toggle('zero', conflicts.length === 0);
  if (conflicts.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '暂无冲突，所有保留与分页规则均可兼顾。';
    list.appendChild(li);
    return;
  }
  conflicts.forEach((c, idx) => {
    const meta = CONFLICT_META[c.kind] || { tag: c.kind, label: c.kind };
    const li = document.createElement('li');
    li.className = `conflict-item ${c.kind}`;
    const locateId = c.afterBlockId || c.blockId || c.blockIds?.[0];
    li.innerHTML = `
      <div><span class="tag">${meta.tag}</span><strong>${meta.label}</strong></div>
      <div class="reason"></div>
      ${locateId ? '<button type="button" class="locate">在预览中定位 →</button>' : ''}`;
    li.querySelector('.reason').textContent = c.reason;
    li.querySelector('.locate')?.addEventListener('click', () => preview.flash(locateId));
    list.appendChild(li);
  });
}

function updateIntegrity(layout) {
  lastIntegrity = verifyIntegrity(store.state.blocks, layout);
  const badge = els.integrityBadge;
  badge.classList.remove('ok', 'bad');
  if (lastIntegrity.ok) {
    badge.classList.add('ok');
    badge.textContent = `完整性 ✓ ${lastIntegrity.placedCount}/${lastIntegrity.blockCount} 段`;
    badge.title = '每个块在所有页面中恰好出现一次，且顺序与源文档一致';
  } else {
    badge.classList.add('bad');
    const parts = [];
    if (lastIntegrity.missing.length) parts.push(`缺失：${lastIntegrity.missing.join(', ')}`);
    if (lastIntegrity.duplicated.length) parts.push(`重复：${lastIntegrity.duplicated.join(', ')}`);
    if (!lastIntegrity.orderOk) parts.push('顺序错乱');
    badge.textContent = `完整性 ✗ ${parts.join('；')}`;
  }
}

// ---------- 拖线分页 ----------
const drag = { active: false, blockId: null, startY: 0, ghost: els.dragGhost };

function handleSplitDrag(phase, blockId, event, handle) {
  if (phase === 'start') {
    drag.active = true;
    drag.blockId = blockId;
    drag.startY = event.clientY;
    drag.ghost.hidden = false;
    positionGhost(event.clientY);
    document.body.style.cursor = 'row-resize';
    document.addEventListener('keydown', escToCancelDrag);
  } else if (phase === 'move') {
    if (!drag.active) return;
    positionGhost(event.clientY);
  } else if (phase === 'end') {
    if (!drag.active) return;
    finishDrag();
  } else if (phase === 'cancel') {
    abortDrag();
  }
}

function positionGhost(y) {
  drag.ghost.style.top = `${y}px`;
  const nextId = nextBlockId(drag.blockId);
  const label = drag.ghost.querySelector('.drag-ghost-label');
  label.textContent = nextId
    ? `在「${drag.blockId}」后分页：「${nextId}」起移至下一页`
    : '已是最后一段';
}

function escToCancelDrag(e) {
  if (e.key === 'Escape') abortDrag();
}

function abortDrag() {
  drag.active = false;
  drag.ghost.hidden = true;
  document.body.style.cursor = '';
  document.removeEventListener('keydown', escToCancelDrag);
}

function finishDrag() {
  const blockId = drag.blockId;
  abortDrag();
  // 已有同样的强制分页则不重复创建
  if (!store.state.manualBreaks.some((br) => br.afterBlockId === blockId)) {
    store.addBreak(blockId); // commit 会触发订阅 → reflow，后续页全部重新排版
  }
}

function nextBlockId(afterId) {
  const idx = store.state.blocks.findIndex((b) => b.id === afterId);
  return idx >= 0 && idx + 1 < store.state.blocks.length ? store.state.blocks[idx + 1].id : null;
}

// ---------- 控件事件 ----------
els.paperSize.addEventListener('change', () => {
  store.setGeometry({ paperKey: els.paperSize.value });
});
els.orientation.addEventListener('change', () => {
  store.setGeometry({ orientation: els.orientation.value });
});
els.marginPreset.addEventListener('change', () => {
  const m = MARGIN_PRESETS[els.marginPreset.value];
  if (!m) return;
  syncMarginInputs(m);
  store.setGeometry({ margins: { ...m } });
});
[els.marginTop, els.marginBottom, els.marginLeft, els.marginRight].forEach((input) => {
  input.addEventListener('change', () => {
    const margins = {
      top: clamp(+els.marginTop.value, 0, 60),
      bottom: clamp(+els.marginBottom.value, 0, 60),
      left: clamp(+els.marginLeft.value, 0, 60),
      right: clamp(+els.marginRight.value, 0, 60),
    };
    syncMarginInputs(margins);
    els.marginPreset.value = matchPreset(margins) || '';
    store.setGeometry({ margins });
  });
});
els.zoom.addEventListener('input', () => {
  const z = +els.zoom.value;
  preview.zoom = z;
  store.state.ui.zoom = z;
  els.zoomVal.textContent = `${Math.round(z * 100)}%`;
  preview.applyZoom(store.state.geometry);
});
els.showMargins.addEventListener('change', () => {
  preview.showMargins = els.showMargins.checked;
  preview.render(store.state, lastLayout);
});
els.showGuides.addEventListener('change', () => {
  preview.showGuides = els.showGuides.checked;
  preview.render(store.state, lastLayout);
});
els.showBreakMarks.addEventListener('change', () => {
  preview.showBreakMarks = els.showBreakMarks.checked;
  preview.render(store.state, lastLayout);
});

els.undoBtn.addEventListener('click', () => {
  const label = store.undo();
  if (label) syncControlsFromState();
});
els.printBtn.addEventListener('click', () => {
  if (!lastLayout) return;
  const integrity = exportPrintView(store.state, lastLayout);
  if (!integrity.ok) {
    alert(`完整性自检未通过，已阻止打印：\n缺失 ${integrity.missing.join(', ') || '无'}\n重复 ${integrity.duplicated.join(', ') || '无'}`);
  }
});
els.resetBtn.addEventListener('click', () => {
  const fresh = buildInitialState();
  store.replaceAll(fresh, '恢复样例初始状态');
  syncControlsFromState();
});

// Ctrl/Cmd+Z 撤销
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    const label = store.undo();
    if (label) syncControlsFromState();
  }
});

// ---------- 状态 -> 控件同步 ----------
function syncMarginInputs(m) {
  els.marginTop.value = m.top;
  els.marginBottom.value = m.bottom;
  els.marginLeft.value = m.left;
  els.marginRight.value = m.right;
}
function matchPreset(m) {
  for (const [key, p] of Object.entries(MARGIN_PRESETS)) {
    if (p.top === m.top && p.bottom === m.bottom && p.left === m.left && p.right === m.right) return key;
  }
  return null;
}
function syncControlsFromState() {
  const { geometry } = store.state;
  els.paperSize.value = geometry.paperKey;
  els.orientation.value = geometry.orientation;
  syncMarginInputs(geometry.margins);
  els.marginPreset.value = matchPreset(geometry.margins) || '';
  els.undoBtn.disabled = !store.canUndo;
}

function clamp(v, min, max) {
  if (Number.isNaN(v)) return min;
  return Math.min(max, Math.max(min, v));
}

// ---------- 订阅状态：任何编辑意图/几何变化都触发后台重排 ----------
store.subscribe((state, meta) => {
  els.undoBtn.disabled = !store.canUndo;
  reflow(meta.label || '状态变更');
});

// ---------- 暴露给自动化测试的钩子 ----------
window.__app = {
  store,
  reflow: () => reflow('测试触发'),
  get layout() { return lastLayout; },
  get integrity() { return lastIntegrity; },
  paginate,
  verifyIntegrity,
  resolveGeometry,
};

// ---------- 启动 ----------
syncMarginInputs(defaultMargins);
syncControlsFromState();
reflow('初始化');
