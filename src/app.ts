import type { Frame, Scene } from './types';
import { Store } from './store';
import { buildFrame } from './projection';
import { drawTopView, hitTestTop, topViewToWorld } from './render/topView';
import { drawScreenView, hitTestScreen, screenViewToUV } from './render/screenView';
import { drawTimeline, hitTestTimeline, timelineCssHeight, xToBeat } from './render/timeline';
import { stackAt, overlapReport, offScreenPieces } from './query';
import { buildExportData, downloadBlob, stampName } from './export';
import { PRESETS } from './presets';
import { renderSidePanels } from './ui/panels';

type DragMode =
  | { kind: 'top-piece'; id: string; grabDX: number; grabDZ: number }
  | { kind: 'top-light' }
  | { kind: 'screen-piece'; id: string; grabDU: number; grabDV: number }
  | { kind: 'timeline-key'; pieceId: string; beat: number }
  | { kind: 'timeline-seek' }
  | null;

export class App {
  private store: Store;
  private frame: Frame;
  private drag: DragMode = null;
  private playing = false;
  private playStartWall = 0;
  private playStartTime = 0;
  private rafId = 0;
  private queryPoint: { x: number; y: number } | null = null;

  private topCanvas: HTMLCanvasElement;
  private screenCanvas: HTMLCanvasElement;
  private timelineCanvas: HTMLCanvasElement;

  constructor(initial: Scene) {
    this.store = new Store(initial);
    this.frame = buildFrame(this.store.scene, this.store.time);
    this.topCanvas = document.getElementById('topCanvas') as HTMLCanvasElement;
    this.screenCanvas = document.getElementById('screenCanvas') as HTMLCanvasElement;
    this.timelineCanvas = document.getElementById('timelineCanvas') as HTMLCanvasElement;
    this.bindEvents();
    this.renderAll();
  }

  loadScene(scene: Scene): void {
    this.playing = false;
    this.queryPoint = null;
    this.store.load(scene);
    this.refreshFrame();
  }

  selectById(id: string): void {
    this.store.select(id);
    this.renderAll();
  }

  // ---------- 冒烟测试 / 控制台调试用公开接口 ----------

  queryStackPublic(u: number, v: number) {
    return stackAt(this.frame, u, v);
  }

  setTimePublic(t: number): void {
    this.store.setTime(t);
    this.renderAll();
  }

  moveLightPublic(patch: Partial<import('./types').Vec3>): void {
    this.store.moveLight(patch);
    this.renderAll();
  }

  sceneSnapshot(): Scene {
    return this.store.scene;
  }

  exportDataPublic() {
    return buildExportData(this.frame);
  }

  private refreshFrame(): void {
    this.frame = buildFrame(this.store.scene, this.store.time);
  }

  // ---------- 渲染 ----------

  renderAll(): void {
    this.refreshFrame();
    drawTopView(this.topCanvas, this.store.scene, this.frame, this.store.selectedId);
    drawScreenView(this.screenCanvas, this.store.scene, this.frame, this.store.selectedId, this.queryPoint);
    this.timelineCanvas.style.height = `${timelineCssHeight(this.timelineCanvas, this.store.scene)}px`;
    drawTimeline(this.timelineCanvas, this.store.scene, this.store.time, this.store.selectedId);
    renderSidePanels(this.store, this.frame, this.queryPoint);
    document.getElementById('timeLabel')!.textContent = this.store.time.toFixed(2);
  }

  // ---------- 事件 ----------

  private bindEvents(): void {
    this.bindTopView();
    this.bindScreenView();
    this.bindTimeline();
    this.bindToolbar();
    this.bindPresets();

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && (e.target as HTMLElement)?.tagName !== 'INPUT') {
        e.preventDefault();
        this.togglePlay();
      }
    });
    window.addEventListener('resize', () => this.renderAll());
  }

  private canvasPos(e: PointerEvent | MouseEvent, canvas: HTMLCanvasElement) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bindTopView(): void {
    const c = this.topCanvas;
    c.addEventListener('pointerdown', (e) => {
      const p = this.canvasPos(e, c);
      const hit = hitTestTop(c, this.store.scene, this.frame, p.x, p.y);
      if (!hit) return;
      c.setPointerCapture(e.pointerId);
      if (hit === 'light') {
        this.drag = { kind: 'top-light' };
      } else {
        this.store.select(hit);
        const w = topViewToWorld(c, p.x, p.y);
        const piece = this.frame.pieces.find((f) => f.id === hit)!;
        this.drag = { kind: 'top-piece', id: hit, grabDX: w.x - piece.x, grabDZ: w.y - piece.z };
      }
      this.renderAll();
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const p = this.canvasPos(e, c);
      const w = topViewToWorld(c, p.x, p.y);
      if (this.drag.kind === 'top-light') {
        // 只动光源，后台站位关键帧完全不碰
        this.store.moveLight({ x: Math.round(w.x), z: Math.round(w.y) });
      } else if (this.drag.kind === 'top-piece') {
        this.store.snapTimeToBeat();
        this.store.updateSelectedAtCurrentBeat({
          x: Math.round(w.x - this.drag.grabDX),
          z: Math.round(w.y - this.drag.grabDZ),
        });
      }
      this.renderAll();
    });
    const end = (e: PointerEvent) => {
      if (!this.drag) return;
      c.releasePointerCapture(e.pointerId);
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  private bindScreenView(): void {
    const c = this.screenCanvas;
    c.addEventListener('pointerdown', (e) => {
      const p = this.canvasPos(e, c);
      const hit = hitTestScreen(this.frame, c, this.store.scene, p.x, p.y);
      if (!hit) {
        // 点空白：做点查但不拖动
        const uv = screenViewToUV(c, this.store.scene, p.x, p.y);
        this.queryPoint = uv;
        this.renderAll();
        return;
      }
      c.setPointerCapture(e.pointerId);
      this.store.select(hit.id);
      const uv = screenViewToUV(c, this.store.scene, p.x, p.y);
      this.queryPoint = uv;
      this.drag = { kind: 'screen-piece', id: hit.id, grabDU: uv.x, grabDV: uv.y };
      this.renderAll();
    });
    c.addEventListener('pointermove', (e) => {
      if (this.drag?.kind !== 'screen-piece') return;
      const p = this.canvasPos(e, c);
      const uv = screenViewToUV(c, this.store.scene, p.x, p.y);
      const du = uv.x - this.drag.grabDU;
      const dv = uv.y - this.drag.grabDV;
      this.drag.grabDU = uv.x;
      this.drag.grabDV = uv.y;
      this.movePieceByScreenDelta(this.drag.id, du, dv);
      this.renderAll();
    });
    const end = (e: PointerEvent) => {
      if (this.drag) c.releasePointerCapture(e.pointerId);
      this.drag = null;
      this.renderAll();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  /**
   * 幕上拖动：位移增量 (du,dv) 按当前缩放 k 反投影成后台位移再写关键帧。
   * 光源移动不会改站位；这里写的始终是后台 x/y（z 保持）。
   */
  private movePieceByScreenDelta(id: string, du: number, dv: number): void {
    const fp = this.frame.pieces.find((f) => f.id === id)!;
    const wx = fp.x + du / fp.scale;
    const wy = fp.y + dv / fp.scale;
    this.store.snapTimeToBeat();
    this.store.updateSelectedAtCurrentBeat({ x: Math.round(wx), y: Math.round(wy) });
  }

  private bindTimeline(): void {
    const c = this.timelineCanvas;
    c.addEventListener('pointerdown', (e) => {
      const p = this.canvasPos(e, c);
      const hit = hitTestTimeline(c, this.store.scene, p.x, p.y);
      c.setPointerCapture(e.pointerId);
      if (hit.type === 'keyframe' && hit.pieceId !== undefined) {
        this.store.select(hit.pieceId);
        this.drag = { kind: 'timeline-key', pieceId: hit.pieceId, beat: hit.beat! };
      } else {
        this.drag = { kind: 'timeline-seek' };
        this.store.setTime(xToBeat(c, this.store.scene, p.x));
      }
      this.renderAll();
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const p = this.canvasPos(e, c);
      if (this.drag.kind === 'timeline-seek') {
        this.store.setTime(xToBeat(c, this.store.scene, p.x));
      } else if (this.drag.kind === 'timeline-key') {
        // 拖关键帧 = 移到新拍（吸附整数拍），站位数据不变；撞拍自动合并
        const pieceId = this.drag.pieceId;
        const oldBeat = this.drag.beat;
        const beat = Math.round(xToBeat(c, this.store.scene, p.x));
        this.store.moveKeyframe(pieceId, oldBeat, beat);
        this.drag = { kind: 'timeline-key', pieceId, beat };
        this.store.setTime(beat);
      }
      this.renderAll();
    });
    const end = (e: PointerEvent) => {
      if (this.drag) c.releasePointerCapture(e.pointerId);
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  private bindToolbar(): void {
    document.getElementById('playBtn')!.addEventListener('click', () => this.togglePlay());
    document.getElementById('hideOthersBtn')!.addEventListener('click', () => {
      if (this.store.selectedId) this.store.hideOthers(this.store.selectedId);
      this.renderAll();
    });
    document.getElementById('showAllBtn')!.addEventListener('click', () => {
      this.store.showAll();
      this.renderAll();
    });
    document.getElementById('swapDepthBtn')!.addEventListener('click', () => {
      this.store.snapTimeToBeat();
      this.store.swapDepth();
      this.renderAll();
    });
    document.getElementById('exportFrameBtn')!.addEventListener('click', () => this.exportFrame());
    document.getElementById('exportSceneBtn')!.addEventListener('click', () => {
      downloadBlob(new Blob([this.store.serialize()], { type: 'application/json' }), 'shadow-scene.json');
    });
    document.getElementById('importScene')!.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      file.text().then((txt) => {
        try {
          this.loadScene(JSON.parse(txt) as Scene);
        } catch (err) {
          alert('场景文件解析失败：' + (err as Error).message);
        }
      });
      input.value = '';
    });
  }

  private bindPresets(): void {
    const wrap = document.getElementById('presetBtns')!;
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.textContent = preset.label;
      btn.addEventListener('click', () => this.loadScene(preset.build()));
      wrap.appendChild(btn);
    }
  }

  // ---------- 播放 ----------

  togglePlay(): void {
    if (this.playing) {
      this.playing = false;
      cancelAnimationFrame(this.rafId);
      document.getElementById('playBtn')!.textContent = '▶ 播放';
      return;
    }
    if (this.store.time >= this.store.scene.totalBeats) this.store.setTime(0);
    this.playing = true;
    this.playStartWall = performance.now();
    this.playStartTime = this.store.time;
    document.getElementById('playBtn')!.textContent = '⏸ 暂停';
    // 1 拍 = 0.8 秒
    const tick = (now: number) => {
      if (!this.playing) return;
      const elapsed = (now - this.playStartWall) / 1000 / 0.8;
      const t = this.playStartTime + elapsed;
      if (t >= this.store.scene.totalBeats) {
        this.store.setTime(this.store.scene.totalBeats);
        this.playing = false;
        document.getElementById('playBtn')!.textContent = '▶ 播放';
        this.renderAll();
        return;
      }
      this.store.setTime(t);
      this.renderAll();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  // ---------- 导出 ----------

  /** 把幕上成像 + 时间/大小比/裁切标注绘到独立画布，PNG 下载与预览共用。 */
  buildExportCanvas(): HTMLCanvasElement {
    const out = document.createElement('canvas');
    const W = 900;
    const H = 720;
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = '#0f1726';
    ctx.fillRect(0, 0, W, H);

    const pad = 24;
    const drawW = W - pad * 2;
    const drawH = 520;
    ctx.drawImage(this.screenCanvas, pad, pad, drawW, drawH);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '14px sans-serif';
    let y = pad + drawH + 28;
    ctx.fillText(`时间 t = ${this.frame.time.toFixed(2)} 拍`, pad, y);
    y += 22;
    for (const p of this.frame.pieces) {
      const cropTxt = p.offScreen
        ? `跨出边缘：幕外顶点 ${p.outsidePoints.length} 个`
        : '完整在幕内';
      ctx.fillStyle = p.color;
      ctx.fillText(
        `■ ${p.name}：后台 z=${p.z.toFixed(1)}，大小比 k=${p.scale.toFixed(3)}，${cropTxt}${p.hidden ? '（已隐藏）' : ''}`,
        pad,
        y,
      );
      y += 20;
    }
    return out;
  }

  private exportFrame(): void {
    const data = buildExportData(this.frame);
    const json = JSON.stringify(data, null, 2);
    downloadBlob(new Blob([json], { type: 'application/json' }), stampName(this.store.time, 'json'));
    this.buildExportCanvas().toBlob((blob) => {
      if (blob) downloadBlob(blob, stampName(this.store.time, 'png'));
    }, 'image/png');
  }

  get overlaps() {
    return overlapReport(this.frame);
  }

  get offscreen() {
    return offScreenPieces(this.frame);
  }
}
