// 浏览器入口：画面 + 编号图双画布，点击命中查询，拖动/旋转子窗B，
// 图层显隐开关，预置点旋转前后对比测试。
//
// 关键：画面和编号图都由同一个 ownerAt() 逐像素求值生成，
// 因此两张图的孔洞和剪掉的边必然一一对应；每次状态变化都整体重算，
// 隐藏再恢复不会残留旧遮挡。

import { Vec2 } from './geometry.js';
import {
  Check,
  Layer,
  Scene,
  buildScene,
  evalChain,
  flatten,
  ownerAt,
} from './scene.js';

const scene: Scene = buildScene();
const { root, layerB, presets, size } = scene;
const layers = flatten(root);

const canvasView = document.getElementById('view') as HTMLCanvasElement;
const canvasIdMap = document.getElementById('idmap') as HTMLCanvasElement;
const reportEl = document.getElementById('report') as HTMLElement;
const controlsEl = document.getElementById('layer-toggles') as HTMLElement;
canvasView.width = canvasView.height = size;
canvasIdMap.width = canvasIdMap.height = size;
const ctxView = canvasView.getContext('2d')!;
const ctxIdMap = canvasIdMap.getContext('2d')!;

const BG: [number, number, number] = [24, 24, 28];
const idColorOf = new Map<number, [number, number, number]>([[0, BG]]);
const viewColorOf = new Map<number, [number, number, number]>([[0, BG]]);
const nameOf = new Map<number, string>([[0, '背景']]);
for (const l of layers) {
  idColorOf.set(l.id, l.idColor);
  viewColorOf.set(l.id, l.color);
  nameOf.set(l.id, l.name);
}

let lastClick: Vec2 | null = null;
let showPresets = true;

// ---------- 渲染 ----------

function render(): void {
  const imgView = ctxView.createImageData(size, size);
  const imgId = ctxIdMap.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const owner = ownerAt(root, { x: x + 0.5, y: y + 0.5 });
      const i = (y * size + x) * 4;
      const cv = viewColorOf.get(owner)!;
      imgView.data[i] = cv[0];
      imgView.data[i + 1] = cv[1];
      imgView.data[i + 2] = cv[2];
      imgView.data[i + 3] = 255;
      const ci = idColorOf.get(owner)!;
      imgId.data[i] = ci[0];
      imgId.data[i + 1] = ci[1];
      imgId.data[i + 2] = ci[2];
      imgId.data[i + 3] = 255;
    }
  }
  ctxView.putImageData(imgView, 0, 0);
  ctxIdMap.putImageData(imgId, 0, 0);
  drawOutlines();
  if (showPresets) drawPresets();
  if (lastClick) drawMarker(lastClick);
}

function drawOutlines(): void {
  ctxView.lineWidth = 1;
  ctxView.strokeStyle = 'rgba(0,0,0,0.55)';
  const walk = (l: Layer, parentVisible: boolean): void => {
    ctxView.save();
    ctxView.translate(l.transform.tx, l.transform.ty);
    ctxView.rotate(l.transform.rot);
    const vis = parentVisible && l.visible;
    if (vis) {
      strokeShape(l.contour);
      for (const h of l.holes) strokeShape(h);
    }
    for (const c of l.children) walk(c, vis);
    ctxView.restore();
  };
  walk(root, true);
}

function strokeShape(s: import('./geometry.js').Shape): void {
  ctxView.beginPath();
  if (s.kind === 'circle') {
    ctxView.arc(s.cx, s.cy, s.r, 0, Math.PI * 2);
  } else {
    s.points.forEach((p, i) => (i === 0 ? ctxView.moveTo(p.x, p.y) : ctxView.lineTo(p.x, p.y)));
    ctxView.closePath();
  }
  ctxView.stroke();
}

function drawPresets(): void {
  ctxView.font = '10px monospace';
  presets.forEach((p, i) => {
    ctxView.beginPath();
    ctxView.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctxView.fillStyle = '#fff';
    ctxView.fill();
    ctxView.strokeStyle = '#000';
    ctxView.stroke();
    ctxView.fillStyle = '#fff';
    ctxView.fillText(`P${i + 1}`, p.x + 5, p.y - 4);
  });
}

function drawMarker(p: Vec2): void {
  for (const ctx of [ctxView, ctxIdMap]) {
    ctx.beginPath();
    ctx.moveTo(p.x - 6, p.y);
    ctx.lineTo(p.x + 6, p.y);
    ctx.moveTo(p.x, p.y - 6);
    ctx.lineTo(p.x, p.y + 6);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

// ---------- 命中报告 ----------

function hitReport(p: Vec2): string {
  const lines: string[] = [];
  let owner = 0;
  for (const l of layers) {
    const checks: Check[] = [];
    const vis = evalChain(l, p, checks);
    if (vis) owner = l.id;
    const trace = checks.map((c) => `${c.label}${c.pass ? '✓' : '✗'}`).join('  ');
    lines.push(`  #${l.id} ${l.name}: ${trace}${vis ? '  → 覆盖此点' : ''}`);
  }
  const head =
    owner === 0
      ? `点 (${p.x}, ${p.y}) → 无归属（背景/窗外）`
      : `点 (${p.x}, ${p.y}) → 最终属于 #${owner} ${nameOf.get(owner)}`;
  return [head, ...lines].join('\n');
}

function showReport(text: string): void {
  reportEl.textContent = text;
}

// ---------- 交互 ----------

function canvasPos(e: MouseEvent): Vec2 {
  const r = canvasView.getBoundingClientRect();
  return {
    x: Math.round(((e.clientX - r.left) / r.width) * size),
    y: Math.round(((e.clientY - r.top) / r.height) * size),
  };
}

let dragging = false;
let dragLast: Vec2 | null = null;
let moved = false;

canvasView.addEventListener('mousedown', (e) => {
  const p = canvasPos(e);
  const owner = ownerAt(root, p);
  const bIds = new Set([layerB.id, ...layerB.children.map((c) => c.id)]);
  if (layerB.visible && bIds.has(owner)) {
    dragging = true;
    dragLast = p;
    moved = false;
  } else {
    lastClick = p;
    render();
    showReport(hitReport(p));
  }
});

window.addEventListener('mousemove', (e) => {
  if (!dragging || !dragLast) return;
  const r = canvasView.getBoundingClientRect();
  const p: Vec2 = {
    x: ((e.clientX - r.left) / r.width) * size,
    y: ((e.clientY - r.top) / r.height) * size,
  };
  const dx = p.x - dragLast.x;
  const dy = p.y - dragLast.y;
  if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
  layerB.transform.tx += dx;
  layerB.transform.ty += dy;
  dragLast = p;
  render();
});

window.addEventListener('mouseup', () => {
  if (dragging && !moved && dragLast) {
    lastClick = dragLast;
    render();
    showReport(hitReport(dragLast));
  }
  dragging = false;
  dragLast = null;
});

canvasView.addEventListener('wheel', (e) => {
  e.preventDefault();
  layerB.transform.rot += (e.deltaY > 0 ? 5 : -5) * (Math.PI / 180);
  render();
});

canvasIdMap.addEventListener('mousedown', (e) => {
  const r = canvasIdMap.getBoundingClientRect();
  const p: Vec2 = {
    x: Math.round(((e.clientX - r.left) / r.width) * size),
    y: Math.round(((e.clientY - r.top) / r.height) * size),
  };
  lastClick = p;
  render();
  showReport(hitReport(p));
});

// ---------- 控件 ----------

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function buildControls(): void {
  for (const l of layers) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.addEventListener('change', () => {
      l.visible = cb.checked;
      render(); // 整体重算，隐藏/恢复无残留
    });
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = `rgb(${l.color.join(',')})`;
    label.append(cb, sw, ` #${l.id} ${l.name}`);
    controlsEl.append(label);
  }

  const bar = document.getElementById('buttons')!;
  bar.append(
    button('B 逆时针 5°', () => rotateB(-5)),
    button('B 顺时针 5°', () => rotateB(5)),
    button('复位 B', () => {
      layerB.transform = { tx: 78, ty: 18, rot: 0 };
      render();
    }),
    button('预置点：旋转前后对比', runPresetTest),
    button(showPresets ? '隐藏预置点标记' : '显示预置点标记', function (this: HTMLButtonElement) {
      showPresets = !showPresets;
      this.textContent = showPresets ? '隐藏预置点标记' : '显示预置点标记';
      render();
    })
  );

  // 编号图图例
  const legend = document.getElementById('legend')!;
  for (const [id, name] of nameOf) {
    const item = document.createElement('span');
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = `rgb(${idColorOf.get(id)!.join(',')})`;
    item.append(sw, ` #${id} ${name} `);
    legend.append(item);
  }
}

function rotateB(deg: number): void {
  layerB.transform.rot += (deg * Math.PI) / 180;
  render();
}

function runPresetTest(): void {
  const savedRot = layerB.transform.rot;
  const before = presets.map((p) => ownerAt(root, { x: p.x, y: p.y }));
  layerB.transform.rot = savedRot + (35 * Math.PI) / 180;
  render();
  const after = presets.map((p) => ownerAt(root, { x: p.x, y: p.y }));
  const lines = [`预置点命中对比（B 旋转 ${Math.round((savedRot * 180) / Math.PI)}° → ${Math.round((savedRot * 180) / Math.PI) + 35}°，当前保持旋转后状态，可点"复位 B"还原）：`];
  presets.forEach((p, i) => {
    const mark = before[i] === after[i] ? ' ' : '*';
    lines.push(
      `${mark} ${p.label} (${p.x},${p.y}): 前 #${before[i]} ${nameOf.get(before[i])} → 后 #${after[i]} ${nameOf.get(after[i])}`
    );
  });
  lines.push('', '逐点轨迹可点击画面查看。');
  showReport(lines.join('\n'));
}

buildControls();
render();
showReport('点击画面任意像素查看命中报告；拖动子窗B移动它，滚轮或按钮旋转它。');
