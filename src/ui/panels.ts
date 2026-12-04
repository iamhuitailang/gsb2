import type { Frame, Scene } from '../types';
import type { Store } from '../store';
import { stackAt, overlapReport, offScreenPieces } from '../query';

/** 侧栏渲染：每次状态变化后全量重建（数据量小，简单直接）。 */
export function renderSidePanels(store: Store, frame: Frame, queryPoint: { x: number; y: number } | null): void {
  renderRuleNote(store.scene);
  renderPieceList(store);
  renderPieceEditor(store);
  renderLightEditor(store);
  renderQuery(store, frame, queryPoint);
  renderReport(frame);
}

function renderRuleNote(scene: Scene): void {
  const el = document.getElementById('ruleNote')!;
  const D = scene.screen.distance;
  el.innerHTML = `简化成像：中心投影 <code>k=(D−Lz)/(z−Lz)</code>，D=${D}。片越靠近光源 k 越大、幕上像越大；贴幕（z=${D}）时 k=1 等大。覆盖顺序只看 z：z 小的在前。`;
}

function renderPieceList(store: Store): void {
  const ul = document.getElementById('pieceList')!;
  ul.innerHTML = '';
  for (const p of store.pieces) {
    const li = document.createElement('li');
    li.className = p.id === store.selectedId ? 'selected' : '';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = p.hidden ? '#5b6b85' : p.color;
    const name = document.createElement('span');
    name.className = 'piece-name';
    name.textContent = p.name + (p.hidden ? '（已隐藏）' : '');
    const eye = document.createElement('button');
    eye.className = 'eye-btn';
    eye.textContent = p.hidden ? '显示' : '隐藏';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      store.toggleHidden(p.id);
      // 由主循环统一渲染：派发自定义事件
      window.dispatchEvent(new CustomEvent('scene-changed'));
    });
    li.append(swatch, name, eye);
    li.addEventListener('click', () => {
      store.select(p.id);
      window.dispatchEvent(new CustomEvent('scene-changed'));
    });
    ul.appendChild(li);
  }
}

function numberField(label: string, value: number, step: number, onChange: (v: number) => void): HTMLElement {
  const row = document.createElement('label');
  row.className = 'field-row';
  row.innerHTML = `<span>${label}</span>`;
  const input = document.createElement('input');
  input.type = 'number';
  input.step = String(step);
  input.value = value.toFixed(2).replace(/\.?0+$/, '');
  input.addEventListener('change', () => onChange(Number(input.value)));
  row.appendChild(input);
  return row;
}

function renderPieceEditor(store: Store): void {
  const box = document.getElementById('pieceEditor')!;
  box.innerHTML = '';
  const piece = store.selected;
  if (!piece) {
    box.textContent = '未选中任何形';
    return;
  }
  const beat = store.snappedBeat();
  const kf = store.getOrCreateKeyframe(piece, beat);
  const info = document.createElement('div');
  info.className = 'editor-info';
  info.textContent = `编辑拍 ${beat}（当前时间 ${store.time.toFixed(2)}，半拍会吸附）`;
  box.appendChild(info);
  box.appendChild(numberField('后台 x（布帘左右）', kf.x, 1, (v) => {
    store.updateKeyframe(piece.id, beat, { x: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  box.appendChild(numberField('后台 y（高度）', kf.y, 1, (v) => {
    store.updateKeyframe(piece.id, beat, { y: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  box.appendChild(numberField('深度 z（越小越靠前）', kf.z, 1, (v) => {
    store.updateKeyframe(piece.id, beat, { z: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  box.appendChild(numberField('片形缩放', kf.shapeScale, 0.05, (v) => {
    store.updateKeyframe(piece.id, beat, { shapeScale: Math.max(0.1, v) });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));

  const interpRow = document.createElement('label');
  interpRow.className = 'field-row';
  interpRow.innerHTML = '<span>过渡方式</span>';
  const sel = document.createElement('select');
  sel.innerHTML = `<option value="linear">等速 linear</option><option value="step">保持到下一拍 step</option>`;
  sel.value = piece.interp;
  sel.addEventListener('change', () => {
    store.setInterp(piece.id, sel.value as 'linear' | 'step');
    window.dispatchEvent(new CustomEvent('scene-changed'));
  });
  interpRow.appendChild(sel);
  box.appendChild(interpRow);

  const beats = document.createElement('div');
  beats.className = 'kf-beats';
  beats.textContent = '关键帧拍点：' + piece.keyframes.map((k) => k.beat).join(', ');
  box.appendChild(beats);
}

function renderLightEditor(store: Store): void {
  const box = document.getElementById('lightEditor')!;
  box.innerHTML = '';
  const L = store.scene.light;
  box.appendChild(numberField('光源 x', L.x, 1, (v) => {
    store.moveLight({ x: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  box.appendChild(numberField('光源 y', L.y, 1, (v) => {
    store.moveLight({ y: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  box.appendChild(numberField('光源 z', L.z, 1, (v) => {
    store.moveLight({ z: v });
    window.dispatchEvent(new CustomEvent('scene-changed'));
  }));
  const note = document.createElement('div');
  note.className = 'kf-beats';
  note.textContent = '移动光源只改变幕上成像，后台关键帧站位不变。';
  box.appendChild(note);
}

function renderQuery(store: Store, frame: Frame, queryPoint: { x: number; y: number } | null): void {
  const box = document.getElementById('queryPanel')!;
  if (!queryPoint) {
    box.innerHTML = '在幕上点一下，列出该像素从前到后的覆盖栈。';
    return;
  }
  const stack = stackAt(frame, queryPoint.x, queryPoint.y);
  const head = document.createElement('div');
  head.className = 'query-head';
  head.textContent = `幕上点 (u=${queryPoint.x.toFixed(1)}, v=${queryPoint.y.toFixed(1)})，命中 ${stack.length} 层：`;
  box.innerHTML = '';
  box.appendChild(head);
  if (stack.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'query-empty';
    empty.textContent = '该像素没有任何投影（含幕外部分也未命中）。';
    box.appendChild(empty);
    return;
  }
  stack.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'stack-row' + (s.hidden ? ' is-hidden' : '');
    row.innerHTML = `<span class="stack-index">${i + 1}</span><span class="swatch" style="background:${s.color}"></span><span class="stack-name">${s.name}</span><span class="stack-meta">z=${s.z.toFixed(0)} k=${s.scale.toFixed(2)}${s.hidden ? ' · 已隐藏（仍在栈内）' : ''}</span>`;
    row.addEventListener('click', () => {
      store.select(s.pieceId);
      window.dispatchEvent(new CustomEvent('scene-changed'));
    });
    box.appendChild(row);
  });
  const tip = document.createElement('div');
  tip.className = 'kf-beats';
  tip.textContent = '提示：用上方「隐藏」按钮单独藏掉前片，被压住的后片不会消失，栈里仍可核对。';
  box.appendChild(tip);
}

function renderReport(frame: Frame): void {
  const box = document.getElementById('reportPanel')!;
  box.innerHTML = '';
  const overlaps = overlapReport(frame);
  const off = offScreenPieces(frame);

  const offHead = document.createElement('h4');
  offHead.textContent = `跨出边缘（${off.length}）`;
  box.appendChild(offHead);
  if (off.length === 0) {
    box.appendChild(text('所有投影都在幕布内。', 'muted'));
  } else {
    for (const p of off) {
      const row = document.createElement('div');
      row.className = 'report-row warn';
      row.textContent = `⚠ ${p.name}：${p.outsidePoints.length} 个顶点在幕外，点幕上红菱形可定位`;
      row.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('select-piece', { detail: p.id }));
      });
      box.appendChild(row);
    }
  }

  const ovHead = document.createElement('h4');
  ovHead.textContent = `互相遮挡（${overlaps.length}）`;
  box.appendChild(ovHead);
  if (overlaps.length === 0) {
    box.appendChild(text('当前帧没有互相遮挡。', 'muted'));
  } else {
    for (const o of overlaps) {
      const row = document.createElement('div');
      row.className = 'report-row';
      row.innerHTML = `<b>${o.frontName}</b> 盖住 <b>${o.backName}</b>，幕上覆盖面积 ≈ ${o.coveredArea.toFixed(0)}`;
      box.appendChild(row);
    }
  }
}

function text(t: string, cls: string): HTMLElement {
  const d = document.createElement('div');
  d.className = cls;
  d.textContent = t;
  return d;
}
