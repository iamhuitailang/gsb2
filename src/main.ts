import './styles.css';
import { getState, initState, setCanvasSize, subscribe, update } from './ui/state.ts';
import { createViewport, type Viewport } from './ui/viewport.ts';
import { attachCanvas, bindSpaceKey } from './ui/controller.ts';
import { renderSheet } from './ui/render/sheet.ts';
import { renderOverlay } from './ui/render/overlay.ts';
import { renderWorld } from './ui/render/world.ts';
import { buildSidebar, refreshSidebar } from './ui/panel.ts';

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <header class="toolbar">
    <span class="brand">描图板对位工具<small>相似变换（平移 · 旋转 · 等比缩放）配准 · 纯前端 Canvas/TypeScript</small></span>
    <span class="hint">所有数据只在本机浏览器内存中，刷新即清空；需要留存请用导出。</span>
  </header>
  <div class="canvas-area">
    <div class="canvas-card">
      <h3>底稿 A（原透明描图板）</h3>
      <canvas data-canvas="A"></canvas>
    </div>
    <div class="canvas-card">
      <h3>底稿 B（缩小后的新底稿）</h3>
      <canvas data-canvas="B"></canvas>
    </div>
    <div class="canvas-card overlay">
      <h3>配准叠图（B 局部坐标系：A 经变换叠加，箭头为逐点残差）</h3>
      <canvas data-canvas="overlay"></canvas>
    </div>
  </div>
  <aside class="panel" id="sidebar"></aside>
  <div class="world-overlay" id="world-overlay">
    <div class="world-frame">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong>原纸世界坐标视图</strong>
        <button id="world-close">关闭</button>
      </div>
      <canvas data-canvas="world"></canvas>
    </div>
  </div>
`;

// 先用占位逻辑尺寸建状态，挂载后按真实 CSS 尺寸重建视口
initState(640, 460);

const canvasA = document.querySelector<HTMLCanvasElement>('[data-canvas="A"]')!;
const canvasB = document.querySelector<HTMLCanvasElement>('[data-canvas="B"]')!;
const canvasO = document.querySelector<HTMLCanvasElement>('[data-canvas="overlay"]')!;
const canvasW2 = document.querySelector<HTMLCanvasElement>('[data-canvas="world"]')!;

const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

interface Sized {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  cssW: number;
  cssH: number;
}

function resizeCanvas(canvas: HTMLCanvasElement): Sized {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(1, Math.round(rect.width));
  const cssH = Math.max(1, Math.round(rect.height));
  const physW = Math.round(cssW * dpr);
  const physH = Math.round(cssH * dpr);
  if (canvas.width !== physW || canvas.height !== physH) {
    canvas.width = physW;
    canvas.height = physH;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx, cssW, cssH };
}

const sizes = new Map<HTMLCanvasElement, Sized>();

const ro = new ResizeObserver(() => {
  for (const c of [canvasA, canvasB, canvasO, canvasW2]) {
    const sized = resizeCanvas(c);
    sizes.set(c, sized);
  }
  const a = sizes.get(canvasA)!;
  const b = sizes.get(canvasB)!;
  const o = sizes.get(canvasO)!;
  const wv = sizes.get(canvasW2)!;
  setCanvasSize(a.cssW, a.cssH);
  update((st) => {
    st.vpA = createViewport(a.cssW, a.cssH, st.sheetA.width, st.sheetA.height);
    st.vpB = createViewport(b.cssW, b.cssH, st.sheetB.width, st.sheetB.height);
    st.vpOverlay = createViewport(o.cssW, o.cssH, st.sheetB.width, st.sheetB.height);
    st.vpWorld = createViewport(wv.cssW, wv.cssH, 1100, 900);
  });
});
for (const c of [canvasA, canvasB, canvasO, canvasW2]) ro.observe(c);

attachCanvas(canvasA, 'A');
attachCanvas(canvasB, 'B');
attachCanvas(canvasO, 'overlay');
attachCanvas(canvasW2, 'world');
bindSpaceKey();

buildSidebar(document.querySelector('#sidebar')!, getState());
refreshSidebar();
subscribe(refreshSidebar);

document.querySelector('#world-close')!.addEventListener('click', () =>
  document.querySelector('#world-overlay')!.classList.remove('open'),
);
document.querySelector('#world-overlay')!.addEventListener('click', (e) => {
  if (e.target === e.currentTarget) (e.currentTarget as HTMLElement).classList.remove('open');
});

function frame(): void {
  const s = getState();
  const sa = sizes.get(canvasA);
  const sb = sizes.get(canvasB);
  const so = sizes.get(canvasO);
  const sw = sizes.get(canvasW2);
  if (!sa || !sb || !so || !sw) {
    requestAnimationFrame(frame);
    return;
  }
  const commonOpts = {
    highlightCorrId: s.selectedCorrId,
    pulseAt: s.locatePulse?.at ?? null,
    showWorldStrokes: true,
  };
  sa.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sb.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  so.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sw.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  renderSheet(sa.ctx, s, 'A', s.vpA, commonOpts, sa.cssW, sa.cssH);
  renderSheet(sb.ctx, s, 'B', s.vpB, commonOpts, sb.cssW, sb.cssH);
  renderOverlay(so.ctx, s, s.vpOverlay, so.cssW, so.cssH);
  if (document.querySelector('#world-overlay')!.classList.contains('open')) {
    renderWorld(sw.ctx, s, s.vpWorld, sw.cssW, sw.cssH);
  }
  // 脉冲动画需要持续刷新
  requestAnimationFrame(frame);
}
frame();
