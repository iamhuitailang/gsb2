// 主控制器：选择/拖动/吸附/模板编辑/历史/导入导出/检查器。
import { Renderer } from './renderer.js';
import { Viewport } from './view.js';
import { History, takeSnapshot } from './history.js';
import { snapPosition } from './geometry.js';
import {
  applyGuideDrag,
  commitTemplateGuideChange,
  createLabel,
  elementOverflow,
  elementText,
  elementWorldRect,
  getTemplate,
  labelGuideWorld,
  labelSheetOverflow,
  labelWorldRect,
  listExceptions,
  moveElementException,
  moveLabel,
  planGuideDrag,
  previewTemplateGuideChange,
  restoreAllExceptions,
  restoreException,
  selectLabels,
  setLabelText,
  toggleLock,
  updateTextStyle,
  updateTemplateDefaultText,
} from './state.js';
import { exportDocument, importDocument, verifyRoundTrip } from './serialize.js';
import { createSampleDocument } from './sample.js';
import { ELEMENT_KEYS, V } from './templates.js';

const SNAP_THRESHOLD_MM = 2.5;

class EditorApp {
  constructor() {
    this.doc = createSampleDocument();
    this.history = new History();
    this.history.push(takeSnapshot(this.doc));
    this.mode = 'layout'; // layout | template
    this.templateDraft = null;
    this.interactions = {};
    this.pointer = null; // 当前拖动状态机

    const svg = document.getElementById('canvas');
    const world = document.getElementById('world');
    this.viewport = new Viewport(svg, world);
    this.renderer = new Renderer(this.doc, {
      labelLayer: document.getElementById('label-layer'),
      guideLayer: document.getElementById('guide-layer'),
      overlayLayer: document.getElementById('overlay-layer'),
      sheetBg: document.getElementById('sheet-bg'),
      sheetGrid: document.getElementById('sheet-grid'),
    });
    this.svg = svg;
    this.dragHint = document.getElementById('drag-hint');
    this.bindEvents();
    this.viewport.fitRect(this.doc.sheet.w, this.doc.sheet.h);
    this.refresh();
  }

  // ---------------------------------------------------------------- 基础
  commit(message) {
    this.history.push(takeSnapshot(this.doc));
    this.refresh();
  }

  undo() {
    const snap = this.history.undo();
    if (snap) { this.doc = snap; this.afterDocSwap(); }
  }

  redo() {
    const snap = this.history.redo();
    if (snap) { this.doc = snap; this.afterDocSwap(); }
  }

  afterDocSwap() {
    this.renderer.doc = this.doc;
    this.templateDraft = null;
    this.refresh();
  }

  refresh() {
    this.renderer.render(this.interactions);
    this.renderInspector();
    document.getElementById('zoom-label').textContent = `${Math.round(this.viewport.zoom * 100)}%`;
    const tplBtn = document.getElementById('btn-template-mode');
    tplBtn.classList.toggle('active', this.mode === 'template');
    document.getElementById('panel-template').classList.toggle('hidden', this.mode !== 'template');
    document.getElementById('panel-mode').classList.toggle('hidden', this.mode === 'template');
  }

  // ---------------------------------------------------------------- 事件
  bindEvents() {
    document.querySelectorAll('.topbar [data-act]').forEach((btn) => {
      btn.addEventListener('click', () => this.dispatch(btn.dataset.act));
    });

    const vp = document.getElementById('canvas-viewport');
    vp.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    vp.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });

    document.addEventListener('keydown', (e) => this.onKeyDown(e));
    document.getElementById('import-file').addEventListener('change', (e) => this.onImportFile(e));
  }

  dispatch(act) {
    switch (act) {
      case 'add-large': this.addLabel('tpl-large'); break;
      case 'add-small': this.addLabel('tpl-small'); break;
      case 'undo': this.undo(); break;
      case 'redo': this.redo(); break;
      case 'zoom-in': this.viewport.zoomBy(1.2, this.viewportCenter()); this.refresh(); break;
      case 'zoom-out': this.viewport.zoomBy(1 / 1.2, this.viewportCenter()); this.refresh(); break;
      case 'zoom-fit': this.viewport.fitRect(this.doc.sheet.w, this.doc.sheet.h); this.refresh(); break;
      case 'zoom-reset': this.viewport.reset(); this.refresh(); break;
      case 'template-mode': this.toggleTemplateMode(); break;
      case 'tpl-apply': this.commitTemplateEdit(); break;
      case 'tpl-cancel': this.cancelTemplateEdit(); break;
      case 'export': this.exportJson(); break;
      case 'import': document.getElementById('import-file').click(); break;
      case 'selftest': this.runSelfTest(); break;
      case 'sample': this.loadSample(); break;
      default: break;
    }
  }

  viewportCenter() {
    const r = this.svg.getBoundingClientRect();
    return { x: r.width / 2, y: r.height / 2 };
  }

  addLabel(templateId) {
    const tpl = getTemplate(this.doc, templateId);
    const n = this.doc.labels.filter((l) => l.templateId === templateId).length;
    const x = 20 + (n % 5) * (tpl.w + 14);
    const y = 20 + Math.floor(n / 5) * (tpl.h + 14);
    const label = createLabel(this.doc, templateId, x, y);
    this.doc.labels.push(label);
    this.doc.selection = [label.id];
    this.commit('新增展签');
  }

  loadSample() {
    this.doc = createSampleDocument();
    this.history = new History();
    this.history.push(takeSnapshot(this.doc));
    this.mode = 'layout';
    this.afterDocSwap();
  }

  // ---------------------------------------------------------------- 滚轮/快捷键
  onWheel(e) {
    e.preventDefault();
    const screen = this.viewport.toSvgPoint(e);
    if (e.ctrlKey || e.metaKey) {
      this.viewport.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, screen);
    } else {
      this.viewport.panBy(-e.deltaX, -e.deltaY);
    }
    this.refresh();
  }

  onKeyDown(e) {
    const key = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && key === 'z') {
      e.preventDefault();
      e.shiftKey ? this.redo() : this.undo();
    } else if ((e.metaKey || e.ctrlKey) && key === 'y') {
      e.preventDefault();
      this.redo();
    } else if (e.key === 'Escape') {
      this.cancelActiveDrag();
      if (this.mode === 'template') this.cancelTemplateEdit();
    }
  }

  // ---------------------------------------------------------------- 指针状态机
  onPointerDown(e) {
    if (e.button === 1 || e.button === 2 || e.altKey) {
      this.startPan(e);
      return;
    }
    const world = this.viewport.screenToWorld(this.viewport.toSvgPoint(e));
    // 世界坐标几何命中，避免文字/参考线元素互相遮挡事件
    const hit = this.hitTest(world);

    if (this.mode === 'template' && hit?.kind === 'guide') {
      this.startTemplateGuideDrag(e, hit.guideId, hit.labelId);
      return;
    }
    if (hit?.kind === 'guide') {
      this.startGuideDrag(e, hit.guideId);
      return;
    }
    if (hit?.kind === 'element') {
      this.startElementDrag(e, hit.labelId, hit.key);
      return;
    }
    if (hit?.kind === 'label') {
      this.resolveSelection(hit.labelId, e);
      this.startLabelDrag(e, hit.labelId);
      return;
    }
    this.startPan(e);
  }

  /**
   * 命中优先级：参考线（容差按世界 mm，随 zoom 换算）> 文字元素矩形 > 展签卡片。
   * 参考线容差在世界坐标固定（约 1.5mm），任何倍率下手感一致（需求 4）。
   */
  hitTest(world) {
    const guideTol = 1.5;
    // 1) 参考线
    for (let i = this.doc.labels.length - 1; i >= 0; i--) {
      const label = this.doc.labels[i];
      const rect = labelWorldRect(label);
      if (!pointInRect(world, rect, guideTol)) continue;
      for (const def of this.doc.guideDefs) {
        const pos = labelGuideWorld(this.doc, label, def.id);
        const on = def.orient === V
          ? Math.abs(world.x - pos) <= guideTol && world.y >= rect.y && world.y <= rect.y + rect.h
          : Math.abs(world.y - pos) <= guideTol && world.x >= rect.x && world.x <= rect.x + rect.w;
        if (on) return { kind: 'guide', guideId: def.id, labelId: label.id };
      }
    }
    // 2) 文字元素
    for (let i = this.doc.labels.length - 1; i >= 0; i--) {
      const label = this.doc.labels[i];
      for (const key of ELEMENT_KEYS) {
        const r = elementWorldRect(this.doc, label, key);
        if (pointInRect(world, r, 0)) return { kind: 'element', labelId: label.id, key };
      }
    }
    // 3) 展签卡片
    for (let i = this.doc.labels.length - 1; i >= 0; i--) {
      const label = this.doc.labels[i];
      if (pointInRect(world, labelWorldRect(label), 0)) return { kind: 'label', labelId: label.id };
    }
    return null;
  }

  resolveSelection(labelId, e) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const set = new Set(this.doc.selection);
      set.has(labelId) ? set.delete(labelId) : set.add(labelId);
      this.doc.selection = [...set];
    } else if (!this.doc.selection.includes(labelId)) {
      selectLabels(this.doc, [labelId]);
    }
    this.refresh();
  }

  startPan(e) {
    this.pointer = {
      kind: 'pan',
      startScreen: this.viewport.toSvgPoint(e),
      startView: { x: this.viewport.x, y: this.viewport.y },
    };
    document.getElementById('canvas-viewport').classList.add('panning');
  }

  startGuideDrag(e, guideId) {
    const plan = planGuideDrag(this.doc, guideId, this.doc.selection);
    if (plan.followers.length === 0) {
      this.flashHint(this.planHint(guideId, plan, null));
      // 没有跟随者也允许开始（只显示提示），但不产生改动
    }
    const labels = plan.followers.map((id) => this.doc.labels.find((l) => l.id === id));
    this.pointer = {
      kind: 'guide',
      guideId,
      plan,
      snapshot: takeSnapshot(this.doc),
      startWorld: this.viewport.screenToWorld(this.viewport.toSvgPoint(e)),
      orient: plan.orient,
      labels,
      moved: false,
    };
    this.interactions.dragPlan = {
      guideId,
      followers: new Set(plan.followers),
      locked: new Set(plan.locked),
      excepted: new Set(plan.excepted),
    };
    this.showHint(this.planHint(guideId, plan, null));
    this.refresh();
  }

  startElementDrag(e, labelId, key) {
    const label = this.doc.labels.find((l) => l.id === labelId);
    if (label.locked) {
      this.flashHint(`<span class="tag lock">锁定</span>展签已锁定，无法移动文字元素`);
      return;
    }
    this.pointer = {
      kind: 'element',
      labelId,
      key,
      snapshot: takeSnapshot(this.doc),
      lastWorld: this.viewport.screenToWorld(this.viewport.toSvgPoint(e)),
      moved: false,
    };
  }

  startLabelDrag(e, labelId) {
    const label = this.doc.labels.find((l) => l.id === labelId);
    if (label.locked) {
      this.flashHint(`<span class="tag lock">锁定</span>展签已锁定，无法移动`);
      return;
    }
    const ids = this.doc.selection.includes(labelId) ? this.doc.selection : [labelId];
    this.pointer = {
      kind: 'label',
      ids,
      snapshot: takeSnapshot(this.doc),
      lastWorld: this.viewport.screenToWorld(this.viewport.toSvgPoint(e)),
      moved: false,
    };
  }

  startTemplateGuideDrag(e, guideId, labelId) {
    const tplId = this.templateDraft.templateId;
    const tplLabels = this.doc.labels.filter((l) => l.templateId === tplId);
    const anyLabel = labelId
      ? this.doc.labels.find((l) => l.id === labelId)
      : tplLabels[0];
    if (!anyLabel) return;
    this.pointer = {
      kind: 'template-guide',
      guideId,
      snapshot: takeSnapshot(this.doc),
      lastWorld: this.viewport.screenToWorld(this.viewport.toSvgPoint(e)),
      orient: this.doc.guideDefs.find((g) => g.id === guideId).orient,
      moved: false,
    };
    this.updateTemplatePreview(guideId, this.templateDraft.guides[guideId]);
  }

  onPointerMove(e) {
    if (!this.pointer) return;
    const p = this.pointer;
    const screen = this.viewport.toSvgPoint(e);
    const world = this.viewport.screenToWorld(screen);

    if (p.kind === 'pan') {
      this.viewport.x = p.startView.x + (screen.x - p.startScreen.x);
      this.viewport.y = p.startView.y + (screen.y - p.startScreen.y);
      this.viewport.apply();
      return;
    }

    if (p.kind === 'guide') {
      p.moved = true;
      const axis = p.orient === V ? 'x' : 'y';
      const startPos = p.startWorld[axis];
      // 吸附在世界坐标判定；吸附后位移 = 目标世界位置 - 起始位置，
      // 这样指针在吸附点附近移动时参考线稳定停在目标，不会来回跳变
      const snap = this.computeGuideSnap(p.guideId, p.orient, p.labels, world[axis]);
      const endPos = snap.snapped ? snap.pos : world[axis];
      const delta = endPos - startPos;
      // 用快照重放，保证拖动是可逆的连续位移
      this.restoreSnapshot(p.snapshot);
      applyGuideDrag(this.doc, p.guideId, p.plan.followers, delta);
      this.interactions.snapMarker = snap.snapped
        ? { orient: p.orient, pos: snap.pos, bounds: this.dragBounds(p.labels, p.orient) }
        : null;
      this.showHint(this.planHint(p.guideId, p.plan, snap, delta));
      this.refresh();
      return;
    }

    if (p.kind === 'element' || p.kind === 'label') {
      p.moved = true;
      const dWorld = { x: world.x - p.lastWorld.x, y: world.y - p.lastWorld.y };
      if (p.kind === 'element') {
        const label = this.doc.labels.find((l) => l.id === p.labelId);
        moveElementException(this.doc, label, p.key, dWorld.x, dWorld.y);
        const over = elementOverflow(this.doc, label, p.key);
        if (over) this.flashHint(`<span class="tag over">越界</span>「${this.elementName(p.key)}」超出展签边界 ${over.total.toFixed(1)}mm`);
      } else {
        for (const id of p.ids) {
          const label = this.doc.labels.find((l) => l.id === id);
          moveLabel(this.doc, label, dWorld.x, dWorld.y);
        }
        const overLabels = p.ids
          .map((id) => this.doc.labels.find((l) => l.id === id))
          .filter((l) => labelSheetOverflow(this.doc, l));
        if (overLabels.length) {
          this.flashHint(`<span class="tag over">越界</span>${overLabels.length} 张展签超出画板边界`);
        }
      }
      p.lastWorld = world;
      this.refresh();
      return;
    }

    if (p.kind === 'template-guide') {
      p.moved = true;
      const axis = p.orient === V ? 'x' : 'y';
      const dWorld = world[axis] - p.lastWorld[axis];
      const next = clampLocal(this.templateDraft.guides[p.guideId] + dWorld, p.orient, this.templateDraft.tpl);
      this.templateDraft.guides[p.guideId] = next;
      p.lastWorld = world;
      this.updateTemplatePreview(p.guideId, next);
      this.syncTemplateGuideInputs();
      this.refresh();
    }
  }

  onPointerUp() {
    if (!this.pointer) return;
    const p = this.pointer;
    document.getElementById('canvas-viewport').classList.remove('panning');
    if ((p.kind === 'guide' || p.kind === 'element' || p.kind === 'label') && p.moved) {
      this.history.push(takeSnapshot(this.doc));
    }
    if (p.kind === 'guide') {
      this.interactions.dragPlan = null;
      this.interactions.snapMarker = null;
      this.hideHintSoon();
    }
    this.pointer = null;
    this.refresh();
  }

  cancelActiveDrag() {
    if (!this.pointer) return;
    if (this.pointer.snapshot) this.restoreSnapshot(this.pointer.snapshot);
    this.interactions.dragPlan = null;
    this.interactions.snapMarker = null;
    this.interactions.templatePreview = null;
    this.pointer = null;
    this.hideHint();
    this.refresh();
  }

  restoreSnapshot(snapshot) {
    const cloned = structuredClone(snapshot);
    for (const k of Object.keys(this.doc)) delete this.doc[k];
    Object.assign(this.doc, cloned);
  }

  // ---------------------------------------------------------------- 吸附
  computeGuideSnap(guideId, orient, movingLabels, candidateWorldPos) {
    const movingIds = new Set(movingLabels.map((l) => l.id));
    const targets = [];
    for (const label of this.doc.labels) {
      if (movingIds.has(label.id)) continue;
      targets.push({ id: label.id, pos: labelGuideWorld(this.doc, label, guideId) });
    }
    return snapPosition(candidateWorldPos, targets, SNAP_THRESHOLD_MM);
  }

  dragBounds(labels, orient) {
    const xs = labels.map((l) => l.x);
    const ys = labels.map((l) => l.y);
    const ws = labels.map((l) => l.w);
    const hs = labels.map((l) => l.h);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      w: Math.max(...xs.map((x, i) => x + ws[i])) - Math.min(...xs),
      h: Math.max(...ys.map((y, i) => y + hs[i])) - Math.min(...ys),
    };
  }

  // ---------------------------------------------------------------- 提示
  planHint(guideId, plan, snap, delta) {
    const def = this.doc.guideDefs.find((g) => g.id === guideId);
    const parts = [
      `<b>${def.label}</b> 批量调整`,
      `<span class="tag follow">跟随</span>${plan.followers.length} 张`,
      `<span class="tag lock">锁定</span>${plan.locked.length} 张`,
      `<span class="tag except">例外</span>${plan.excepted.length} 张`,
    ];
    if (snap?.snapped) parts.push(`<span class="tag snap">吸附</span>对齐到展签参考线`);
    if (typeof delta === 'number') parts.push(`位移 <span class="kv">${delta.toFixed(2)}mm</span>`);
    if (plan.followers.length === 0) parts.push(`<br/>没有可跟随的展签（锁定或已手调），本次拖动不会产生改动`);
    return parts.join('　');
  }

  showHint(html) {
    this.dragHint.innerHTML = html;
    this.dragHint.classList.remove('hidden');
  }

  flashHint(html) {
    this.showHint(html);
    clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => this.hideHint(), 2200);
  }

  hideHintSoon() {
    clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => this.hideHint(), 900);
  }

  hideHint() {
    this.dragHint.classList.add('hidden');
  }

  elementName(key) {
    return { number: '编号', title: '标题', desc: '说明' }[key];
  }

  // ---------------------------------------------------------------- 模板编辑
  toggleTemplateMode() {
    if (this.mode === 'layout') {
      this.mode = 'template';
      const tplId = this.doc.templates[0].id;
      this.beginTemplateDraft(tplId);
    } else {
      this.cancelTemplateEdit();
      this.mode = 'layout';
    }
    this.refresh();
  }

  beginTemplateDraft(templateId) {
    this.templateDraft = {
      templateId,
      tpl: getTemplate(this.doc, templateId),
      guides: { ...this.doc.templateGuideLocal[templateId] },
      keep: new Set(),
    };
    this.interactions.templatePreview = null;
    this.buildTemplatePanel();
    const firstGuide = this.doc.guideDefs[0].id;
    this.updateTemplatePreview(firstGuide, this.templateDraft.guides[firstGuide]);
  }

  cancelTemplateEdit() {
    this.mode = 'layout';
    this.templateDraft = null;
    this.interactions.templatePreview = null;
    this.refresh();
  }

  updateTemplatePreview(guideId, newLocal) {
    const tplId = this.templateDraft.templateId;
    const preview = previewTemplateGuideChange(this.doc, tplId, guideId, newLocal);
    const orient = this.doc.guideDefs.find((g) => g.id === guideId).orient;
    this.interactions.templatePreview = preview.map((p) => ({
      ...p,
      orient,
      keep: this.templateDraft.keep.has(p.labelId),
    }));
    this.renderKeepList(preview, guideId);
  }

  /** 模板预览的受影响展签清单：可逐项勾选「保留旧位置」 */
  renderKeepList(preview, guideId) {
    const box = document.getElementById('tpl-keep-list');
    if (!box) return;
    box.innerHTML = '';
    if (!preview.length) {
      box.innerHTML = '<p class="hint">该模板下暂无展签。</p>';
      return;
    }
    const def = this.doc.guideDefs.find((g) => g.id === guideId);
    for (const p of preview) {
      const label = this.doc.labels.find((l) => l.id === p.labelId);
      const row = document.createElement('div');
      row.className = 'exc-row';
      const state = p.locked ? '锁定（不跟随）' : p.keptException ? '已有手调例外（自动保留）' : '普通';
      const disabled = p.locked || p.keptException;
      const checked = disabled || this.templateDraft.keep.has(p.labelId);
      row.innerHTML = `<span>${getTemplate(this.doc, label.templateId).name} <span class="kv">${state}</span><br/>
        <span class="kv">${def.label}: ${p.from.toFixed(1)} → ${p.to.toFixed(1)}mm</span></span>`;
      const wrap = document.createElement('label');
      wrap.className = 'keep-check';
      wrap.innerHTML = `<input type="checkbox" data-keep-label="${p.labelId}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}/> 保留`;
      row.appendChild(wrap);
      box.appendChild(row);
    }
  }

  syncTemplateGuideInputs() {
    if (!this.templateDraft) return;
    for (const [id, val] of Object.entries(this.templateDraft.guides)) {
      const input = document.querySelector(`[data-guide-input="${id}"]`);
      if (input) input.value = val.toFixed(1);
    }
  }

  buildTemplatePanel() {
    const draft = this.templateDraft;
    const select = document.getElementById('tpl-select');
    select.innerHTML = '';
    for (const tpl of this.doc.templates) {
      const opt = document.createElement('option');
      opt.value = tpl.id;
      opt.textContent = tpl.name;
      opt.selected = tpl.id === draft.templateId;
      select.appendChild(opt);
    }
    select.onchange = () => this.beginTemplateDraft(select.value);

    const guideBox = document.getElementById('tpl-guide-editor');
    guideBox.innerHTML = '';
    for (const def of this.doc.guideDefs) {
      const row = document.createElement('div');
      row.className = 'guide-edit-row';
      const span = document.createElement('span');
      span.textContent = `${def.label}（${def.orient === V ? '竖线 x' : '横线 y'}，mm）`;
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '0.5';
      input.value = draft.guides[def.id].toFixed(1);
      input.dataset.guideInput = def.id;
      input.oninput = () => {
        const v = parseFloat(input.value);
        if (Number.isFinite(v)) {
          draft.guides[def.id] = v;
          this.updateTemplatePreview(def.id, v);
          this.refresh();
        }
      };
      row.append(span, input);
      guideBox.appendChild(row);
    }

    // 共用文字样式
    const styleBox = document.getElementById('tpl-style-editor');
    styleBox.innerHTML = '';
    for (const key of ELEMENT_KEYS) {
      const wrap = document.createElement('div');
      wrap.className = 'style-grid';
      const st = this.doc.textStyles[key];
      wrap.append(
        this.styleField(`${this.elementName(key)}字号`, st.fontSize, 'number', (v) => updateTextStyle(this.doc, key, { fontSize: parseFloat(v) })),
        this.styleField('字重', st.fontWeight, 'number', (v) => updateTextStyle(this.doc, key, { fontWeight: parseInt(v, 10) })),
        this.styleField('颜色', st.color, 'color', (v) => updateTextStyle(this.doc, key, { color: v })),
      );
      styleBox.appendChild(wrap);
    }

    // 模板默认文字
    const textBox = document.getElementById('tpl-text-editor');
    textBox.innerHTML = '';
    for (const key of ELEMENT_KEYS) {
      const field = document.createElement('label');
      field.className = 'field';
      field.innerHTML = `${this.elementName(key)}默认文字`;
      const input = document.createElement('input');
      input.value = draft.tpl.defaultText[key];
      // onchange（失焦/回车）才入历史栈，避免每个按键都产生快照
      input.onchange = () => {
        updateTemplateDefaultText(this.doc, draft.templateId, key, input.value);
        this.commit('修改模板默认文字');
      };
      field.appendChild(input);
      textBox.appendChild(field);
    }
    this.refresh();
  }

  styleField(label, value, type, onChange) {
    const field = document.createElement('label');
    field.className = 'field';
    field.innerHTML = label;
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.oninput = () => { onChange(input.value); this.refresh(); };
    input.onchange = () => this.history.push(takeSnapshot(this.doc));
    field.appendChild(input);
    return field;
  }

  commitTemplateEdit() {
    const draft = this.templateDraft;
    for (const [guideId, newLocal] of Object.entries(draft.guides)) {
      const current = this.doc.templateGuideLocal[draft.templateId][guideId];
      if (Math.abs(current - newLocal) > 1e-9) {
        commitTemplateGuideChange(this.doc, draft.templateId, guideId, newLocal, [...draft.keep]);
      }
    }
    this.mode = 'layout';
    this.templateDraft = null;
    this.interactions.templatePreview = null;
    this.commit('应用模板改动');
  }

  // ---------------------------------------------------------------- 检查器
  renderInspector() {
    document.getElementById('sel-count').textContent = this.doc.selection.length;
    const list = document.getElementById('sel-list');
    list.innerHTML = '';
    for (const id of this.doc.selection) {
      const label = this.doc.labels.find((l) => l.id === id);
      if (!label) continue;
      const row = document.createElement('div');
      row.className = 'sel-item';
      const cls = label.locked ? 'locked-dot' : this.hasManual(label) ? 'manual' : 'normal';
      const state = label.locked ? '锁定' : this.hasManual(label) ? '手调' : '普通';
      row.innerHTML = `<span><span class="dot ${cls}"></span>${getTemplate(this.doc, label.templateId).name}</span>
        <span class="meta">${state} · (${label.x.toFixed(0)}, ${label.y.toFixed(0)})</span>`;
      list.appendChild(row);
    }

    const detail = document.getElementById('detail-body');
    const primary = this.doc.selection.length
      ? this.doc.labels.find((l) => l.id === this.doc.selection[0])
      : null;
    if (!primary) {
      detail.innerHTML = '<p class="hint">未选中展签</p>';
      return;
    }
    detail.innerHTML = '';
    if (this.doc.selection.length > 1) {
      const note = document.createElement('p');
      note.className = 'hint';
      note.innerHTML = `多选 ${this.doc.selection.length} 张，以下编辑作用于主选中项；批量参考线调整作用于全部选中展签。`;
      detail.appendChild(note);
    }

    // 锁定开关
    const lockRow = document.createElement('div');
    lockRow.className = 'row';
    const lockBtn = document.createElement('button');
    lockBtn.className = 'btn';
    lockBtn.textContent = primary.locked ? '解锁展签' : '锁定展签';
    lockBtn.onclick = () => { toggleLock(primary); this.commit('切换锁定'); };
    lockRow.appendChild(lockBtn);

    const restoreBtn = document.createElement('button');
    restoreBtn.className = 'btn';
    restoreBtn.textContent = '全部恢复模板';
    restoreBtn.onclick = () => { restoreAllExceptions(this.doc, primary); this.commit('恢复全部例外'); };
    lockRow.appendChild(restoreBtn);
    detail.appendChild(lockRow);

    // 越界提示
    const sheetOver = labelSheetOverflow(this.doc, primary);
    if (sheetOver) {
      const warn = document.createElement('p');
      warn.className = 'hint';
      warn.innerHTML = `<span class="status-pill bad">越界</span> 展签超出画板：左 ${sheetOver.left.toFixed(1)} 上 ${sheetOver.top.toFixed(1)} 右 ${sheetOver.right.toFixed(1)} 下 ${sheetOver.bottom.toFixed(1)} mm`;
      detail.appendChild(warn);
    }

    // 文字编辑
    for (const key of ELEMENT_KEYS) {
      const field = document.createElement('label');
      field.className = 'field';
      field.innerHTML = `${this.elementName(key)}文字${primary.textOverrides[key] !== undefined ? ' <span class="status-pill warn">手调</span>' : ''}`;
      const input = document.createElement('input');
      input.value = elementText(this.doc, primary, key);
      input.disabled = primary.locked;
      input.onchange = () => { setLabelText(this.doc, primary, key, input.value); this.commit('编辑文字'); };
      field.appendChild(input);
      detail.appendChild(field);
      const over = elementOverflow(this.doc, primary, key);
      if (over) {
        const w = document.createElement('p');
        w.className = 'hint';
        w.innerHTML = `<span class="status-pill bad">越界</span> ${this.elementName(key)}超出边界 ${over.total.toFixed(1)}mm`;
        detail.appendChild(w);
      }
    }

    // 例外清单（逐项恢复）
    const exceptions = listExceptions(this.doc, primary);
    if (exceptions.length) {
      const h = document.createElement('h4');
      h.textContent = '例外项（可逐项恢复模板位置）';
      detail.appendChild(h);
      for (const item of exceptions) {
        const row = document.createElement('div');
        row.className = 'exc-row';
        row.innerHTML = `<span>${item.label}</span>`;
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.textContent = '恢复';
        btn.disabled = primary.locked;
        btn.onclick = () => { restoreException(this.doc, primary, item.kind, item.id); this.commit('恢复例外'); };
        row.appendChild(btn);
        detail.appendChild(row);
      }
    }
  }

  hasManual(label) {
    return Object.keys(label.guideOverrides).length
      || Object.keys(label.elementExceptions).length
      || Object.keys(label.textOverrides).length
      || Object.keys(label.templateOverrides.guides).length;
  }

  // ---------------------------------------------------------------- 导入导出
  exportJson() {
    const payload = exportDocument(this.doc);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `label-layout-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  onImportFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const doc = importDocument(JSON.parse(reader.result));
        this.doc = doc;
        this.history = new History();
        this.history.push(takeSnapshot(this.doc));
        this.mode = 'layout';
        this.afterDocSwap();
        this.flashHint('导入成功：已按导出包重建全部参考线与例外');
      } catch (err) {
        this.flashHint(`<span class="tag over">导入失败</span>${err.message}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  runSelfTest() {
    const exported = exportDocument(this.doc);
    const result = verifyRoundTrip(exported);
    const box = document.getElementById('selftest-body');
    box.innerHTML = '';
    const head = document.createElement('p');
    head.innerHTML = result.ok
      ? `<span class="status-pill ok">通过</span> 共 ${result.checks} 项断言，${exported.labels.length} 张展签位置与文字全部保留`
      : `<span class="status-pill bad">失败</span> ${result.failures.length} 项不一致：${result.failures.join('，')}`;
    box.appendChild(head);

    for (const d of result.perLabel) {
      const line = document.createElement('div');
      line.className = 'selftest-line';
      const label = this.doc.labels.find((l) => l.id === d.labelId);
      const name = label ? getTemplate(this.doc, label.templateId).name : d.labelId;
      const state = label?.locked ? '锁定' : this.hasManual(label) ? '手调' : '普通';
      if (d.diffs.length === 0) {
        line.innerHTML = `<span class="ok">✓</span> ${name} <span class="kv">(${state})</span>：矩形/对齐/文字一致`;
      } else {
        line.innerHTML = `<span class="bad">✗</span> ${name}：${d.diffs.map((x) => x.kind).join(', ')}`;
      }
      box.appendChild(line);
    }
  }
}

function clampLocal(v, orient, tpl) {
  const max = orient === V ? tpl.w : tpl.h;
  return Math.min(max, Math.max(0, v));
}

function pointInRect(p, r, tol) {
  return p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol;
}

// 模板编辑面板里「保留旧位置」勾选表在 preview 刷新后重建
// （挂在 Renderer 之外，通过事件委托处理）
document.addEventListener('change', (e) => {
  if (e.target.matches?.('[data-keep-label]')) {
    const app = window.__editor;
    const id = e.target.dataset.keepLabel;
    if (app?.templateDraft) {
      e.target.checked ? app.templateDraft.keep.add(id) : app.templateDraft.keep.delete(id);
      app.refresh();
    }
  }
});

window.__editor = new EditorApp();
