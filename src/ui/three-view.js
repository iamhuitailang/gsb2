// 三维视图：网格渲染、可拖拽切面 gizmo、截面交线、源面高亮
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

export class View3D {
  constructor(container) {
    this.container = container;
    this.selectedFaceSet = new Set();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x17181d);
    this.scene = scene;

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10000);
    camera.position.set(160, 120, 180);
    this.camera = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.orbit = new OrbitControls(camera, renderer.domElement);
    this.orbit.enableDamping = true;

    // 切面变换 gizmo（默认平移模式，用于拖切面位置）
    this.transform = new TransformControls(camera, renderer.domElement);
    this.transform.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
    });
    this.transform.addEventListener('objectChange', () => {
      if (this._suppressCallback) return;
      if (this.onPlaneChange) this.onPlaneChange(this.getPlane());
    });
    // r170 起 TransformControls 不是 Object3D，需通过 getHelper() 入场景
    this.transformHelper = this.transform.getHelper();
    scene.add(this.transformHelper);

    scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const dir = new THREE.DirectionalLight(0xffffff, 0.8);
    dir.position.set(100, 200, 150);
    scene.add(dir);
    const grid = new THREE.GridHelper(400, 40, 0x3a3e49, 0x2a2d34);
    scene.add(grid);

    this.meshGroup = new THREE.Group();
    this.sectionGroup = new THREE.Group();
    this.planeGroup = new THREE.Group();
    scene.add(this.meshGroup, this.sectionGroup, this.planeGroup);

    this._buildPlaneGizmo();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this._animate();
  }

  _buildPlaneGizmo() {
    // 半透明大平面 + 边框，表示当前切平面
    const size = 400;
    const geo = new THREE.PlaneGeometry(size, size);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x4f8cff,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.planeMesh = new THREE.Mesh(geo, mat);
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0x4f8cff })
    );
    this.planeMesh.add(edge);
    this.planeGroup.add(this.planeMesh);
    this.transform.attach(this.planeMesh);
    this.transform.showX = this.transform.showY = this.transform.showZ = true;
    // 默认不启用拖拽，隐藏 gizmo（半透明切面本身仍可见）
    this.transform.enabled = false;
    this.transform.visible = false;
    if (this.transformHelper) this.transformHelper.visible = false;
  }

  // 载入网格 mesh（核心数据结构 {positions, indices}）
  setMesh(mesh) {
    this.clearGroup(this.meshGroup);
    this.coreMesh = mesh;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
    if (mesh.indices) geo.setIndex(mesh.indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xb8c2d4,
      metalness: 0.1,
      roughness: 0.75,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    this.meshObject = new THREE.Mesh(geo, mat);
    this.meshGroup.add(this.meshObject);

    // 源面高亮覆盖层（初始隐藏）
    const hlGeo = new THREE.BufferGeometry();
    hlGeo.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
    if (mesh.indices) hlGeo.setIndex([]);
    const hlMat = new THREE.MeshBasicMaterial({
      color: 0xffc83d,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
    });
    this.highlightObject = new THREE.Mesh(hlGeo, hlMat);
    this.meshGroup.add(this.highlightObject);

    this._frameCamera();
  }

  // 高亮给定面索引集合（来自轮廓的 faces）
  highlightFaces(faceSet) {
    this.selectedFaceSet = faceSet;
    if (!this.coreMesh || !this.highlightObject) return;
    const idx = this.coreMesh.indices;
    const sub = [];
    for (const f of faceSet) {
      sub.push(idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]);
    }
    this.highlightObject.geometry.setIndex(sub);
    this.highlightObject.geometry.computeVertexNormals();
    this.highlightObject.visible = sub.length > 0;
  }

  clearHighlight() {
    this.selectedFaceSet = new Set();
    if (this.highlightObject) this.highlightObject.visible = false;
  }

  // 渲染截面交线段
  setSection(points, segments) {
    this.clearGroup(this.sectionGroup);
    const positions = [];
    for (const seg of segments) {
      const a = points[seg.a];
      const b = points[seg.b];
      positions.push(...a, ...b);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({ color: 0xffc83d, linewidth: 2 });
    const lines = new THREE.LineSegments(geo, mat);
    this.sectionGroup.add(lines);
    this.sectionLines = lines;
  }

  // 高亮某条轮廓对应的截面段（联动选择）
  highlightSection(contour, allSegments) {
    if (!this.sectionLines) return;
    const positions = [];
    contour.segmentIndices.forEach((si) => {
      const seg = allSegments[si];
      const a = this.lastPoints[seg.a];
      const b = this.lastPoints[seg.b];
      positions.push(...a, ...b);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.sectionLines.geometry.dispose();
    this.sectionLines.geometry = geo;
    this.sectionLines.material.color.set(0xff5d5d);
  }

  setPlane(plane) {
    // 程序化设置切面时屏蔽回调，避免 setPlane -> onPlaneChange -> recompute 反馈环
    this._suppressCallback = true;
    const n = new THREE.Vector3(...plane.normal).normalize();
    this.planeMesh.position.set(...plane.point);
    this.planeMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    this._suppressCallback = false;
  }

  getPlane() {
    const normal = new THREE.Vector3(0, 0, 1)
      .applyQuaternion(this.planeMesh.quaternion)
      .toArray();
    return {
      normal: normal.map((v) => Math.abs(v) < 1e-9 ? 0 : v),
      point: this.planeMesh.position.toArray(),
    };
  }

  setDragEnabled(on) {
    this.transform.enabled = on;
    this.transform.visible = on;
    if (this.transformHelper) this.transformHelper.visible = on;
    this.planeMesh.material.opacity = on ? 0.18 : 0.1;
  }

  _frameCamera() {
    if (!this.meshObject) return;
    const box = new THREE.Box3().setFromObject(this.meshObject);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    this.orbit.target.copy(center);
    this.camera.position.copy(center).add(new THREE.Vector3(size * 0.8, size * 0.6, size));
    this.camera.near = size / 100;
    this.camera.far = size * 10;
    this.camera.updateProjectionMatrix();
    this.orbit.update();
  }

  clearGroup(group) {
    while (group.children.length) {
      const obj = group.children.pop();
      obj.geometry?.dispose();
      if (obj.material) obj.material.dispose?.();
    }
  }

  _resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    this.orbit.update();
    this.renderer.render(this.scene, this.camera);
  }
}
