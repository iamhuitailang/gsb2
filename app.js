import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ============================================================
// 雾公式（GLSL 与 JS 完全一致，保证主画面 / 雾量图 / 像素读数对得上）
// ============================================================
const FOG_GLSL = /* glsl */`
uniform vec3 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;
uniform float uFogHeightMode;
uniform float uFogFalloff;
uniform float uFogDensity;
float fogFactor(float dist, float y) {
  float span = max(uFogEnd - uFogStart, 1e-4);
  float f = clamp((dist - uFogStart) / span, 0.0, 1.0);
  if (uFogHeightMode > 0.5) {
    float hf = exp(-max(y, 0.0) * uFogFalloff);
    float k = uFogDensity * 3.0 / span;
    float fh = (1.0 - exp(-dist * k)) * hf;
    f = 1.0 - (1.0 - f) * (1.0 - fh);
  }
  return f;
}`;

function fogFactorJS(dist, y, s) {
  const span = Math.max(s.end - s.start, 1e-4);
  let f = Math.min(Math.max((dist - s.start) / span, 0), 1);
  if (s.heightMode) {
    const hf = Math.exp(-Math.max(y, 0) * s.falloff);
    const k = s.density * 3.0 / span;
    const fh = (1 - Math.exp(-dist * k)) * hf;
    f = 1 - (1 - f) * (1 - fh);
  }
  return f;
}

// 共享 uniform 对象：主材质补丁、深度图、雾量图引用同一份，改一处全部生效
const fogUniforms = {
  uFogColor: { value: new THREE.Color('#9db4c8') },
  uFogStart: { value: 60 },
  uFogEnd: { value: 320 },
  uFogHeightMode: { value: 0 },
  uFogFalloff: { value: 0.08 },
  uFogDensity: { value: 1.2 },
};

const DEPTH_MAX = 600; // 深度图白端对应的距离（米）

// ============================================================
// 渲染器与场景
// ============================================================
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.autoClear = true;

const depthCanvas = document.getElementById('depthView');
const depthRenderer = new THREE.WebGLRenderer({ canvas: depthCanvas, antialias: false });
const fogCanvas = document.getElementById('fogView');
const fogRenderer = new THREE.WebGLRenderer({ canvas: fogCanvas, antialias: false });

const scene = new THREE.Scene();
const SKY_COLOR = new THREE.Color('#87a8c8'); // 天空：无几何体，只是背景色
scene.background = SKY_COLOR.clone();

const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 2000);
camera.position.set(0, 1.7, 12);

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 2, -60);
controls.update();

scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x5a5148, 1.0));
const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
sun.position.set(80, 120, 60);
scene.add(sun);

// ============================================================
// 材质雾补丁：把自定义雾注入标准材质
// ============================================================
function makeFoggy(mat) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, fogUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFogWorldPos;')
      .replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvFogWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFogWorldPos;\n' + FOG_GLSL)
      .replace('#include <dithering_fragment>', /* glsl */`
        {
          float fogDist = length(vViewPosition);
          float ff = fogFactor(fogDist, vFogWorldPos.y);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, ff);
        }
        #include <dithering_fragment>`);
  };
  return mat;
}
const foggy = (color, opts = {}) =>
  makeFoggy(new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...opts }));

// ============================================================
// 场景内容：一条路 + 不同距离的标志 + 建筑（制造轮廓重叠）
// ============================================================
const pickables = [];
const signs = [];   // { group, board, baseDist, label, labelCanvas, labelCtx, labelTex, lastText }
const labels = [];  // 调试标签（不被雾影响，辅助图渲染时隐藏）

function addPick(obj, name) { obj.userData.pickName = name; pickables.push(obj); }

// 地面
const ground = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1400), foggy('#5d6b52'));
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -0.02, -300);
addPick(ground, '地面');
scene.add(ground);

// 道路（沿 -Z 延伸）
const road = new THREE.Mesh(new THREE.PlaneGeometry(9, 720), foggy('#3c3f45'));
road.rotation.x = -Math.PI / 2;
road.position.set(0, 0.01, -340);
addPick(road, '道路');
scene.add(road);

// 车道虚线
const dashMat = foggy('#d8d8cf');
const dashGeo = new THREE.PlaneGeometry(0.25, 3);
for (let z = 8; z > -700; z -= 10) {
  const dash = new THREE.Mesh(dashGeo, dashMat);
  dash.rotation.x = -Math.PI / 2;
  dash.position.set(0, 0.02, z);
  addPick(dash, '车道线');
  scene.add(dash);
}
// 路缘
const curbMat = foggy('#c8c0b0');
for (const x of [-4.8, 4.8]) {
  const curb = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.25, 720), curbMat);
  curb.position.set(x, 0.12, -340);
  addPick(curb, '路缘');
  scene.add(curb);
}

// 标志牌：不同距离，交替布置在路两侧
const SIGN_DISTS = [20, 40, 60, 100, 150, 200, 300, 450];
const SIGN_COLORS = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e84393'];

function makeLabelSprite() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 80;
  const tex = new THREE.CanvasTexture(c);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sp.scale.set(6, 1.9, 1);
  sp.renderOrder = 999;
  return { sp, c, tex };
}

SIGN_DISTS.forEach((d, i) => {
  const side = i % 2 === 0 ? 1 : -1;
  const g = new THREE.Group();
  g.position.set(side * 6.2, 0, -d);

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 3.2, 10), foggy('#8a8f96'));
  pole.position.y = 1.6;
  addPick(pole, `标志杆 #${i + 1}（${d}m 处）`);
  g.add(pole);

  const boardMat = foggy(SIGN_COLORS[i]);
  const board = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.3, 0.12), boardMat);
  board.position.y = 3.6;
  addPick(board, `标志牌 #${i + 1}（${d}m 处）`);
  g.add(board);

  const { sp, c, tex } = makeLabelSprite();
  sp.position.y = 5.2;
  g.add(sp);
  labels.push(sp);

  scene.add(g);
  signs.push({ group: g, board, baseDist: d, label: sp, labelCanvas: c, labelTex: tex, lastText: '' });
});

// 建筑：其中一栋正好在 60m 标志后方，平视时轮廓重叠，用于核对辅助图对齐
const BUILDINGS = [
  { x: 14, z: -75, w: 16, h: 22, d: 12, c: '#7a6f66' },   // 与 60m 标志轮廓重叠
  { x: -18, z: -130, w: 20, h: 30, d: 16, c: '#6b7a8a' },
  { x: 20, z: -230, w: 24, h: 40, d: 18, c: '#8a7a6b' },
  { x: -26, z: -360, w: 30, h: 55, d: 22, c: '#707a70' },
];
BUILDINGS.forEach((b, i) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), foggy(b.c));
  m.position.set(b.x, b.h / 2, b.z);
  addPick(m, `建筑 #${i + 1}`);
  scene.add(m);
});

// 近处护栏柱：配合近平面滑块演示"近平面裁掉物体"
for (let i = 0; i < 6; i++) {
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.1, 10), foggy('#c0c8d0'));
  post.position.set(-3.5, 0.55, 9 - i * 1.5);
  addPick(post, `近处护栏柱 #${i + 1}`);
  scene.add(post);
}

// 点击命中标记
const hitMarker = new THREE.Mesh(
  new THREE.SphereGeometry(0.35, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xff4d4d, wireframe: true })
);
hitMarker.visible = false;
scene.add(hitMarker);

// ============================================================
// 辅助图 override 材质（与主画面同一相机、同一雾公式）
// ============================================================
const depthOverride = new THREE.ShaderMaterial({
  uniforms: { uDepthMax: { value: DEPTH_MAX } },
  vertexShader: /* glsl */`
    varying float vDist;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDist = length(mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    varying float vDist;
    uniform float uDepthMax;
    void main() {
      float g = clamp(vDist / uDepthMax, 0.0, 1.0);
      gl_FragColor = vec4(vec3(g), 1.0);
    }`,
});

const fogOverride = new THREE.ShaderMaterial({
  uniforms: fogUniforms,
  vertexShader: /* glsl */`
    varying float vDist;
    varying float vY;
    void main() {
      vY = (modelMatrix * vec4(position, 1.0)).y;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDist = length(mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: FOG_GLSL + /* glsl */`
    varying float vDist;
    varying float vY;
    void main() {
      float f = fogFactor(vDist, vY);
      gl_FragColor = vec4(vec3(f), 1.0);
    }`,
});

// ============================================================
// 雾设置槽位（A/B）、校验、持久化
// ============================================================
const STORE_KEY = 'fogBench.14737.v1';

const defaultFog = () => ({
  color: '#9db4c8', start: 60, end: 320,
  heightMode: false, falloff: 0.08, density: 1.2,
});

const state = {
  slots: { A: defaultFog(), B: { ...defaultFog(), color: '#c8ccd2', start: 8, end: 90, heightMode: true, density: 1.5, falloff: 0.1 } },
  activeSlot: 'A',
  compare: false,
  resScale: 1,
  near: 0.5,
};

function applyFogUniforms(s) {
  fogUniforms.uFogColor.value.set(s.color);
  fogUniforms.uFogStart.value = s.start;
  fogUniforms.uFogEnd.value = s.end;
  fogUniforms.uFogHeightMode.value = s.heightMode ? 1 : 0;
  fogUniforms.uFogFalloff.value = s.falloff;
  fogUniforms.uFogDensity.value = s.density;
}

// ---- UI 引用 ----
const $ = (id) => document.getElementById(id);
const ui = {
  fogColor: $('fogColor'), fogStart: $('fogStart'), fogEnd: $('fogEnd'),
  heightMode: $('heightMode'), falloff: $('falloff'), density: $('density'),
  falloffVal: $('falloffVal'), densityVal: $('densityVal'),
  warning: $('fogWarning'), slotIndicator: $('slotIndicator'),
  compareToggle: $('compareToggle'), resSelect: $('resSelect'),
  nearPlane: $('nearPlane'), nearPlaneVal: $('nearPlaneVal'),
  pixelInfo: $('pixelInfo'), analysis: $('analysis'),
  compareTagA: $('compareTagA'), compareTagB: $('compareTagB'),
  depthDot: $('depthDot'), fogDot: $('fogDot'),
};

function syncUIFromSlot() {
  const s = state.slots[state.activeSlot];
  ui.fogColor.value = s.color;
  ui.fogStart.value = s.start;
  ui.fogEnd.value = s.end;
  ui.heightMode.checked = s.heightMode;
  ui.falloff.value = s.falloff;
  ui.density.value = s.density;
  ui.falloffVal.textContent = Number(s.falloff).toFixed(2);
  ui.densityVal.textContent = Number(s.density).toFixed(1);
  ui.slotIndicator.textContent = `编辑槽位 ${state.activeSlot}`;
  ui.warning.classList.add('hidden');
}

// 校验：开始距离必须小于结束距离；非法时提示并保留上次有效配置
function commitFogInputs() {
  const s = state.slots[state.activeSlot];
  const start = parseFloat(ui.fogStart.value);
  const end = parseFloat(ui.fogEnd.value);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= 0) {
    ui.warning.textContent = '⚠ 距离必须是非负数字，当前输入未生效，仍使用上次有效配置。';
    ui.warning.classList.remove('hidden');
    return;
  }
  if (start >= end) {
    ui.warning.textContent =
      `⚠ 开始距离（${start}m）不能 ≥ 结束距离（${end}m）。当前输入未生效，渲染仍使用有效配置：${s.start}m ~ ${s.end}m。`;
    ui.warning.classList.remove('hidden');
    return;
  }
  s.start = start;
  s.end = end;
  ui.warning.classList.add('hidden');
  saveState();
  updateAnalysis();
}

function commitSimpleInputs() {
  const s = state.slots[state.activeSlot];
  s.color = ui.fogColor.value;
  s.heightMode = ui.heightMode.checked;
  s.falloff = parseFloat(ui.falloff.value);
  s.density = parseFloat(ui.density.value);
  ui.falloffVal.textContent = s.falloff.toFixed(2);
  ui.densityVal.textContent = s.density.toFixed(1);
  saveState();
  updateAnalysis();
}

ui.fogStart.addEventListener('input', commitFogInputs);
ui.fogEnd.addEventListener('input', commitFogInputs);
ui.fogColor.addEventListener('input', commitSimpleInputs);
ui.heightMode.addEventListener('change', commitSimpleInputs);
ui.falloff.addEventListener('input', commitSimpleInputs);
ui.density.addEventListener('input', commitSimpleInputs);

document.querySelectorAll('input[name="slot"]').forEach((r) => {
  r.addEventListener('change', () => {
    state.activeSlot = r.value;
    syncUIFromSlot();
    saveState();
    updateAnalysis();
  });
});

ui.compareToggle.addEventListener('change', () => {
  state.compare = ui.compareToggle.checked;
  ui.compareTagA.classList.toggle('hidden', !state.compare);
  ui.compareTagB.classList.toggle('hidden', !state.compare);
  saveState();
  resize();
});

ui.resSelect.addEventListener('change', () => {
  state.resScale = parseFloat(ui.resSelect.value);
  saveState();
  resize();
});

ui.nearPlane.addEventListener('input', () => {
  state.near = parseFloat(ui.nearPlane.value);
  ui.nearPlaneVal.textContent = state.near.toFixed(1);
  camera.near = state.near;
  camera.updateProjectionMatrix();
  saveState();
});

// ---- 视角预设 ----
const VIEWS = {
  eye: { pos: [0, 1.7, 12], target: [0, 2, -60] },
  high: { pos: [70, 90, 90], target: [0, 0, -120] },
};
function setView(v) {
  camera.position.fromArray(v.pos);
  controls.target.fromArray(v.target);
  controls.update();
  saveState();
}
$('btnEye').addEventListener('click', () => setView(VIEWS.eye));
$('btnHigh').addEventListener('click', () => setView(VIEWS.high));

// ---- 示例 ----
const PRESETS = {
  light: { color: '#aebfd0', start: 80, end: 420, heightMode: false, falloff: 0.08, density: 1.2 },
  thick: { color: '#c8ccd2', start: 8, end: 90, heightMode: true, falloff: 0.1, density: 1.5 },
};
function applyPreset(name) {
  if (!PRESETS[name]) return;
  state.slots[state.activeSlot] = { ...PRESETS[name] };
  syncUIFromSlot(); saveState(); updateAnalysis();
}
$('btnLightFog').addEventListener('click', () => applyPreset('light'));
$('btnThickFog').addEventListener('click', () => applyPreset('thick'));

$('btnReset').addEventListener('click', () => {
  localStorage.removeItem(STORE_KEY);
  location.reload();
});

// ---- 持久化 ----
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = {
      slots: state.slots,
      activeSlot: state.activeSlot,
      compare: state.compare,
      resScale: state.resScale,
      near: state.near,
      camera: { pos: camera.position.toArray(), target: controls.target.toArray() },
    };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (e) { /* 忽略 */ }
  }, 200);
}

function loadState() {
  let data = null;
  try { data = JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { /* 忽略 */ }
  if (!data) return;
  if (data.slots && data.slots.A && data.slots.B) state.slots = data.slots;
  if (data.activeSlot === 'A' || data.activeSlot === 'B') state.activeSlot = data.activeSlot;
  state.compare = !!data.compare;
  state.resScale = data.resScale || 1;
  state.near = data.near || 0.5;
  if (data.camera) {
    camera.position.fromArray(data.camera.pos);
    controls.target.fromArray(data.camera.target);
    controls.update();
  }
  // 同步 UI
  document.querySelector(`input[name="slot"][value="${state.activeSlot}"]`).checked = true;
  ui.compareToggle.checked = state.compare;
  ui.compareTagA.classList.toggle('hidden', !state.compare);
  ui.compareTagB.classList.toggle('hidden', !state.compare);
  ui.resSelect.value = String(state.resScale);
  ui.nearPlane.value = state.near;
  ui.nearPlaneVal.textContent = state.near.toFixed(1);
  camera.near = state.near;
  camera.updateProjectionMatrix();
}

controls.addEventListener('end', saveState);

// ============================================================
// 布局与渲染循环
// ============================================================
const wrap = document.getElementById('viewportWrap');

function resize() {
  const w = wrap.clientWidth, h = wrap.clientHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * state.resScale);
  renderer.setSize(w, h, false);

  // 对照模式下每栏只有一半宽，相机纵横比与"单栏"一致，保证主画面与辅助图逐像素对应
  const viewW = state.compare ? w / 2 : w;
  camera.aspect = viewW / h;
  camera.updateProjectionMatrix();

  const auxW = depthCanvas.parentElement.clientWidth || 300;
  const auxH = Math.max(1, Math.round(auxW * h / viewW));
  for (const r of [depthRenderer, fogRenderer]) {
    r.setSize(auxW, auxH, false);
    r.setPixelRatio(1);
  }
}
window.addEventListener('resize', resize);

function renderAux() {
  // 辅助图只画几何体：隐藏调试标签与命中标记
  const prevLabels = labels.map((l) => l.visible);
  labels.forEach((l) => (l.visible = false));
  const hitWasVisible = hitMarker.visible;
  hitMarker.visible = false;

  scene.overrideMaterial = depthOverride;
  scene.background = new THREE.Color(0xffffff); // 天空无几何体：深度=最远（白）
  depthRenderer.render(scene, camera);

  scene.overrideMaterial = fogOverride;
  scene.background = new THREE.Color(0x000000); // 天空无几何体：雾量=0（黑）
  fogRenderer.render(scene, camera);

  scene.overrideMaterial = null;
  scene.background = SKY_COLOR;
  labels.forEach((l, i) => (l.visible = prevLabels[i]));
  hitMarker.visible = hitWasVisible;
}

function render() {
  requestAnimationFrame(render);
  updateLabels();

  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (state.compare) {
    renderer.setScissorTest(true);
    applyFogUniforms(state.slots.A);
    renderer.setViewport(0, 0, w / 2, h);
    renderer.setScissor(0, 0, w / 2, h);
    renderer.render(scene, camera);
    applyFogUniforms(state.slots.B);
    renderer.setViewport(w / 2, 0, w / 2, h);
    renderer.setScissor(w / 2, 0, w / 2, h);
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
  } else {
    applyFogUniforms(state.slots[state.activeSlot]);
    renderer.render(scene, camera);
  }
  // 辅助图跟随"当前槽位"（对照模式下点哪一栏就跟哪一栏）
  applyFogUniforms(state.slots[state.activeSlot]);
  renderAux();
}

// ---- 距离标签 ----
function drawLabel(sign, text) {
  const c = sign.labelCanvas;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.fillStyle = 'rgba(10,14,20,0.72)';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.strokeRect(1, 1, c.width - 2, c.height - 2);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c.width / 2, c.height / 2);
  sign.labelTex.needsUpdate = true;
}

function updateLabels() {
  for (const s of signs) {
    const d = camera.position.distanceTo(s.group.position);
    const text = `#${signs.indexOf(s) + 1}  ${d.toFixed(0)}m`;
    if (text !== s.lastText) {
      s.lastText = text;
      drawLabel(s, text);
    }
  }
}

// ============================================================
// 像素拾取：距离、雾量、选中的物体
// ============================================================
const raycaster = new THREE.Raycaster();

function findPickName(obj) {
  let o = obj;
  while (o) {
    if (o.userData.pickName) return o.userData.pickName;
    o = o.parent;
  }
  return '未知物体';
}

canvas.addEventListener('pointerdown', (e) => {
  const rect = canvas.getBoundingClientRect();
  const px = e.clientX - rect.left;
  const py = e.clientY - rect.top;

  // 对照模式下判断点在哪一栏，并切换当前槽位
  let vpX = 0, vpW = rect.width;
  if (state.compare) {
    if (px < rect.width / 2) { vpW = rect.width / 2; state.activeSlot = 'A'; }
    else { vpX = rect.width / 2; vpW = rect.width / 2; state.activeSlot = 'B'; }
    document.querySelector(`input[name="slot"][value="${state.activeSlot}"]`).checked = true;
    syncUIFromSlot();
    saveState();
  }

  const ndc = new THREE.Vector2(
    ((px - vpX) / vpW) * 2 - 1,
    -((py / rect.height) * 2 - 1)
  );
  raycaster.setFromCamera(ndc, camera);
  raycaster.near = camera.near; // 与近平面裁切保持一致：被裁掉的物体不可拾取
  raycaster.far = 2000;
  const hits = raycaster.intersectObjects(pickables, false);

  // 辅助图上的对应位置（百分比坐标，与主画面同一相机）
  const fx = (px - vpX) / vpW, fy = py / rect.height;
  for (const dot of [ui.depthDot, ui.fogDot]) {
    dot.classList.remove('hidden');
    dot.style.left = `${fx * 100}%`;
    dot.style.top = `${fy * 100}%`;
  }

  if (hits.length === 0) {
    // 天空：无几何体。深度图=白（最远），雾量图=黑（雾量 0）
    hitMarker.visible = false;
    ui.pixelInfo.innerHTML =
      `<div><span class="k">像素</span><b>(${Math.round(px)}, ${Math.round(py)})</b>［槽位 ${state.activeSlot}］</div>` +
      `<div><span class="k">对象</span><b>天空（无几何体）</b></div>` +
      `<div><span class="k">距离</span><b>∞</b>（深度图显示为白 = 远端正）</div>` +
      `<div><span class="k">雾量</span><b>不参与雾计算</b>（雾量图显示为黑）</div>`;
    return;
  }

  const hit = hits[0];
  const dist = hit.distance;
  const y = hit.point.y;
  const s = state.slots[state.activeSlot];
  const fog = fogFactorJS(dist, y, s);
  const name = findPickName(hit.object);

  hitMarker.position.copy(hit.point);
  hitMarker.visible = true;

  ui.pixelInfo.innerHTML =
    `<div><span class="k">像素</span><b>(${Math.round(px)}, ${Math.round(py)})</b>［槽位 ${state.activeSlot}］</div>` +
    `<div><span class="k">对象</span><b>${name}</b></div>` +
    `<div><span class="k">距离</span><b>${dist.toFixed(1)} m</b>（命中点高度 ${y.toFixed(1)} m）</div>` +
    `<div><span class="k">雾量</span><b>${(fog * 100).toFixed(1)}%</b>（当前槽位雾设置）</div>` +
    `<div><span class="k">深度图</span><b>灰度 ${(Math.min(dist / DEPTH_MAX, 1) * 255).toFixed(0)}/255</b></div>`;
});

// ============================================================
// 标志可见度分析
// ============================================================
function classify(f) {
  if (f < 0.3) return ['清晰', 'st-clear'];
  if (f < 0.7) return ['开始模糊', 'st-hazy'];
  return ['难以分辨', 'st-lost'];
}

// 数值求解：在标志牌高度（约 3.6m）上，雾量达到 70% 的距离
function solveLostDistance(s) {
  let lo = 0, hi = 2000;
  if (fogFactorJS(hi, 3.6, s) < 0.7) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (fogFactorJS(mid, 3.6, s) < 0.7) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function updateAnalysis() {
  const s = state.slots[state.activeSlot];
  const rows = signs.map((sign, i) => {
    const d = camera.position.distanceTo(sign.group.position);
    const f = fogFactorJS(d, 3.6, s);
    const [txt, cls] = classify(f);
    return `<tr><td>标志 #${i + 1}</td><td>${d.toFixed(0)} m</td>` +
      `<td>${(f * 100).toFixed(0)}%</td><td class="${cls}">${txt}</td></tr>`;
  }).join('');

  const lost = solveLostDistance(s);
  const begin = s.start;
  const summary = lost === null
    ? `槽位 ${state.activeSlot}：雾量从 ${begin.toFixed(0)}m 起开始累积，但 2000m 内雾量不到 70%，标志始终可分辨。`
    : `槽位 ${state.activeSlot}：${begin.toFixed(0)}m 以内清晰；约 <b>${lost.toFixed(0)}m</b> 以外雾量超过 70%，道路标志开始不容易分辨。`;

  ui.analysis.innerHTML =
    `<div class="summary">${summary}</div>` +
    `<table><tr><th>对象</th><th>距镜头</th><th>雾量</th><th>状态</th></tr>${rows}</table>`;
}
setInterval(updateAnalysis, 400); // 相机移动时跟随刷新

// ============================================================
// 启动
// ============================================================
loadState();
// 支持 ?preset=light|thick&compare=1 直接复现某个天气组合（便于分享链接）
const params = new URLSearchParams(location.search);
if (params.get('preset')) applyPreset(params.get('preset'));
if (params.get('compare') === '1') {
  state.compare = true;
  ui.compareToggle.checked = true;
  ui.compareTagA.classList.remove('hidden');
  ui.compareTagB.classList.remove('hidden');
}
syncUIFromSlot();
resize();
updateAnalysis();
render();
