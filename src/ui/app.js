// 主控制器：模型加载、切面状态、剖切计算、双向选择联动、单位与导出
import { View3D } from './three-view.js';
import { PlanView } from './plan-view.js';
import { computeSection } from '../core/intersection.js';
import { buildContours } from '../core/contours.js';
import { makeBox, makeOpenBox, makeHoledBox, makeBlindHoleBox, meshBounds } from '../core/meshgen.js';
import { loadMeshFile } from '../core/meshio.js';
import {
  formatLength,
  formatArea,
  areaUnitText,
} from '../core/units.js';
import { exportSVG, exportDXF, exportSettingsJSON, downloadBlob } from '../core/exporters.js';

const SAMPLES = {
  box: () => makeBox(120, 80, 60),
  holed: () => makeHoledBox(120, 80, 60, 18),
  blind: () => makeBlindHoleBox(120, 80, 60, 15, 50),
  open: () => makeOpenBox(120, 80, 60),
};

const state = {
  mesh: null,
  modelName: '',
  plane: { normal: [0, 1, 0], point: [0, 0, 0] },
  tolerance: undefined,
  unit: 'mm',
  section: null,
  result: null,
  selectedContour: null,
};

const $ = (id) => document.getElementById(id);
const view3d = new View3D($('view3d'));
const planView = new PlanView($('planSvg'), (id) => selectContour(id, '2d'));

// ---------- 模型 ----------
function loadSample(key) {
  const mesh = SAMPLES[key]();
  const names = {
    box: '普通盒子 120×80×60',
    holed: '通孔盒子（孔沿 X 轴 r=18）',
    blind: '盲孔盒子（顶面盲孔 r=15 深 50）',
    open: '缺面盒子（缺 +Y 顶面）',
  };
  state.mesh = mesh;
  state.modelName = names[key];
  state.tolerance = undefined; // 走自动容差
  const b = meshBounds(mesh);
  // 切面初始位置放在包围盒中心
  state.plane = { normal: [0, 1, 0], point: [...b.center] };
  state.selectedContour = null;
  view3d.setMesh(mesh);
  syncPlaneInputs();
  updateModelInfo();
  recompute();
}

async function handleFile(file) {
  try {
    const mesh = await loadMeshFile(file);
    state.mesh = mesh;
    state.modelName = mesh.name;
    state.tolerance = undefined;
    const b = meshBounds(mesh);
    state.plane = { normal: [0, 1, 0], point: [...b.center] };
    state.selectedContour = null;
    view3d.setMesh(mesh);
    syncPlaneInputs();
    updateModelInfo();
    recompute();
    setStatus(`已加载 ${mesh.name}，${mesh.indices.length / 3} 个三角形`);
  } catch (err) {
    setStatus('加载失败：' + err.message, true);
  }
}

function updateModelInfo() {
  const b = meshBounds(state.mesh);
  $('modelInfo').textContent =
    `${state.modelName} · ${state.mesh.indices.length / 3} 三角形 · 尺寸 ` +
    b.size.map((v) => formatLength(v, state.unit)).join(' × ') + ' ' + state.unit;
}

// ---------- 剖切 ----------
function recompute() {
  if (!state.mesh) return;
  const opts = state.tolerance ? { tolerance: state.tolerance } : {};
  const section = computeSection(state.mesh, state.plane, opts);
  state.section = section;
  state.tolerance = section.tolerance;
  $('tol').value = section.tolerance.toPrecision(3);

  const result = buildContours(section, state.plane);
  state.result = result;
  view3d.lastPoints = section.points;
  view3d.setSection(section.points, section.segments);
  view3d.setPlane(state.plane);
  planView.render(result, state.unit);
  renderSummary();
  renderContourTable();
  if (state.selectedContour !== null) {
    // 重新计算后尝试保持选择（按 id）
    if (result.contours.some((c) => c.id === state.selectedContour)) {
      applySelection(state.selectedContour);
    } else {
      state.selectedContour = null;
      view3d.clearHighlight();
    }
  }
}

function renderSummary() {
  const s = state.result.summary;
  const u = state.unit;
  $('summary').innerHTML =
    `轮廓 ${s.total} 条：闭合 ${s.closed}（外轮廓/孔洞）· 孔洞 ${s.holes} · 断开边 ${s.open}<br>` +
    `围合总面积 <b>${formatArea(s.totalEnclosedArea, u)} ${areaUnitText(u)}</b>`;
}

function renderContourTable() {
  const tbody = $('contourTable').querySelector('tbody');
  const u = state.unit;
  tbody.innerHTML = '';
  state.result.contours.forEach((c) => {
    const tr = document.createElement('tr');
    tr.className = 'contour-row' + (c.id === state.selectedContour ? ' selected' : '');
    const typeLabel = !c.closed
      ? '<span class="badge open">断开边</span>'
      : c.role === 'hole'
        ? '<span class="badge hole">孔洞</span>'
        : '<span class="badge outer">外轮廓</span>';
    tr.innerHTML =
      `<td>${c.id}</td><td style="text-align:left">${typeLabel}</td>` +
      `<td>${formatLength(c.length, u)}</td>` +
      `<td>${c.regionArea === null ? '—' : formatArea(c.regionArea, u)}</td>`;
    tr.addEventListener('click', () => selectContour(c.id, 'table'));
    tbody.appendChild(tr);
  });
}

// ---------- 双向选择 ----------
function selectContour(id, source) {
  state.selectedContour = id;
  applySelection(id);
  planView.setSelected(id);
  renderContourTable();
}

function applySelection(id) {
  const contour = state.result.contours.find((c) => c.id === id);
  if (!contour) return;
  // 三维：高亮源网格面 + 该轮廓的截面段
  view3d.highlightFaces(new Set(contour.faces));
  view3d.highlightSection(contour, state.result.segments);
  setStatus(
    `轮廓 #${id}（${contour.closed ? contour.role : '断开边'}）来自原模型 ${contour.faces.length} 个面`
  );
}

// ---------- 切面控制 ----------
function alignNormal(axis) {
  const n = [0, 0, 0];
  n[{ x: 0, y: 1, z: 2 }[axis]] = 1;
  state.plane.normal = n;
  syncPlaneInputs();
  recompute();
}

function syncPlaneInputs() {
  $('nx').value = state.plane.normal[0];
  $('ny').value = state.plane.normal[1];
  $('nz').value = state.plane.normal[2];
  $('px').value = Number(state.plane.point[0].toFixed(4));
  $('py').value = Number(state.plane.point[1].toFixed(4));
  $('pz').value = Number(state.plane.point[2].toFixed(4));
}

function readPlaneInputs() {
  const n = [Number($('nx').value) || 0, Number($('ny').value) || 0, Number($('nz').value) || 0];
  const mag = Math.hypot(...n);
  state.plane.normal = mag > 0 ? n.map((v) => v / mag) : [0, 1, 0];
  state.plane.point = [Number($('px').value) || 0, Number($('py').value) || 0, Number($('pz').value) || 0];
}

// 三维 gizmo 拖拽回调
view3d.onPlaneChange = (plane) => {
  state.plane = plane;
  syncPlaneInputs();
  recompute();
};

// ---------- 单位 ----------
function changeUnit(unit) {
  state.unit = unit;
  if (state.mesh) updateModelInfo();
  if (state.result) {
    planView.render(state.result, unit);
    renderSummary();
    renderContourTable();
  }
}

// ---------- 导出 ----------
function baseName() {
  return (state.modelName || 'section').replace(/[^\w一-龥]+/g, '_');
}

function doSaveSettings() {
  const payload = {
    plane: state.plane,
    tolerance: state.tolerance,
    modelName: state.modelName,
    result: state.result,
  };
  downloadBlob(
    exportSettingsJSON(payload, state.unit),
    `${baseName()}_settings.json`,
    'application/json'
  );
  setStatus('剖切设置已保存（含平面、容差、单位与全部轮廓数据）');
}

function doExportSVG() {
  downloadBlob(exportSVG(state.result, state.unit), `${baseName()}_contours.svg`, 'image/svg+xml');
  setStatus(`平面轮廓已导出 SVG（单位 ${state.unit}）`);
}

function doExportDXF() {
  downloadBlob(exportDXF(state.result, state.unit), `${baseName()}_contours.dxf`, 'application/dxf');
  setStatus(`平面轮廓已导出 DXF R12（单位 ${state.unit}）`);
}

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg;
  el.style.color = isError ? 'var(--open)' : 'var(--muted)';
}

// ---------- 事件绑定 ----------
document.querySelectorAll('[data-sample]').forEach((btn) =>
  btn.addEventListener('click', () => loadSample(btn.dataset.sample))
);
document.querySelectorAll('[data-align]').forEach((btn) =>
  btn.addEventListener('click', () => alignNormal(btn.dataset.align))
);
$('fileInput').addEventListener('change', (e) => {
  if (e.target.files[0]) handleFile(e.target.files[0]);
});
['nx', 'ny', 'nz', 'px', 'py', 'pz'].forEach((id) =>
  $(id).addEventListener('change', () => {
    readPlaneInputs();
    recompute();
  })
);
$('dragMode').addEventListener('change', (e) => {
  view3d.setDragEnabled(e.target.checked);
});
$('tol').addEventListener('change', (e) => {
  const v = Number(e.target.value);
  state.tolerance = v > 0 ? v : undefined;
  recompute();
});
$('unit').addEventListener('change', (e) => changeUnit(e.target.value));
$('saveSettings').addEventListener('click', doSaveSettings);
$('exportSVG').addEventListener('click', doExportSVG);
$('exportDXF').addEventListener('click', doExportDXF);

// ---------- 启动：默认载入盲孔盒（能直接看到外轮廓+孔洞）----------
view3d.setDragEnabled(false);
loadSample('blind');
