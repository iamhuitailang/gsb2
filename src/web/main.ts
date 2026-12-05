import {
  buildSampleDeck,
  exportDemoPackage,
  findShortestDivergentRoutes,
  foldPath,
  importAndVerifyDemoPackage,
  Navigator,
  traceItem,
  validateDeck,
  type DemoPackage,
  type LayerItem,
  type StepEdge,
} from '../core/index.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface Runtime {
  nav: Navigator;
  pkg: DemoPackage;
}

function main(): void {
  const deck = buildSampleDeck();
  const index = validateDeck(deck);
  const pkg = exportDemoPackage(deck, index);
  const runtime: Runtime = { nav: new Navigator(index, 'p1-main'), pkg };

  const canvas = document.querySelector<SVGSVGElement>('#canvas')!;
  const stepTitle = document.getElementById('step-title')!;
  const stepBreadcrumb = document.getElementById('step-breadcrumb')!;
  const choicesEl = document.getElementById('choices')!;
  const layerListEl = document.getElementById('layer-list')!;
  const traceEl = document.getElementById('trace-panel')!;
  const divergenceEl = document.getElementById('divergence-panel')!;
  const statusEl = document.getElementById('verify-status')!;

  const backBtn = document.getElementById('btn-back') as HTMLButtonElement;
  const rootBtn = document.getElementById('btn-root') as HTMLButtonElement;
  const exportBtn = document.getElementById('btn-export') as HTMLButtonElement;
  const reimportBtn = document.getElementById('btn-reimport') as HTMLButtonElement;

  function render(): void {
    const { nav } = runtime;
    const view = nav.view;
    const pidx = index.pages.get(nav.pageId)!;
    const step = pidx.steps.get(nav.currentStepId)!;
    stepTitle.textContent = step.title;
    stepBreadcrumb.textContent = nav.currentEdgePath.length
      ? nav.currentEdgePath.map((e) => e.label).join(' → ')
      : '（根画面）';

    renderCanvas(canvas, index.deck.items, view.visibleItemIds);
    renderLayerList(layerListEl, index, view.visibleItemIds, view.branchScopedItemIds, view.inheritedVisibleItemIds);
    renderChoices(choicesEl, pidx.outgoing.get(nav.currentStepId) ?? [], (edgeId) => {
      nav.advance(edgeId);
      render();
    });
    renderTracePanel(traceEl, index, view.visibleItemIds);
    renderDivergence(divergenceEl, index, nav.pageId);

    backBtn.disabled = nav.currentEdgePath.length === 0;
    const atRoot = nav.currentStepId === nav.rootStepId;
    rootBtn.disabled = atRoot;
  }

  backBtn.addEventListener('click', () => {
    runtime.nav.back();
    render();
  });
  rootBtn.addEventListener('click', () => {
    runtime.nav.goTo(runtime.nav.rootStepId);
    render();
  });
  exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(runtime.pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'triangle-merge.demo.json';
    a.click();
    URL.revokeObjectURL(url);
  });
  reimportBtn.addEventListener('click', () => {
    const result = importAndVerifyDemoPackage(structuredClone(runtime.pkg));
    statusEl.textContent = result.ok
      ? '✅ 重开复现通过：结构、校验和、全部路径画面一致'
      : `❌ 复现失败：${result.failures.join('；')}`;
    statusEl.className = result.ok ? 'status ok' : 'status bad';
  });

  render();

  // 供控制台手动核对：window.__demo 可调用 foldPath 等纯函数
  window.__demo = { foldPath, pkg };
}

function renderCanvas(svg: SVGSVGElement, items: LayerItem[], visibleIds: string[]): void {
  svg.replaceChildren();
  const visible = new Set(visibleIds);
  for (const item of items) {
    if (!visible.has(item.id)) continue;
    svg.appendChild(renderShape(item));
  }
}

function renderShape(item: LayerItem): SVGElement {
  if (item.shape === 'dot') {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', String(item.x));
    circle.setAttribute('cy', String(item.y));
    circle.setAttribute('r', '14');
    circle.setAttribute('class', `shape shape-dot ${item.id === 'i-dot-base' ? 'base' : 'branch'}`);
    return circle;
  }
  if (item.shape === 'triangle') {
    const tri = document.createElementNS(SVG_NS, 'polygon');
    const r = 18;
    tri.setAttribute(
      'points',
      `${item.x},${item.y - r} ${item.x - r},${item.y + r} ${item.x + r},${item.y + r}`,
    );
    tri.setAttribute('class', 'shape shape-triangle inherited');
    return tri;
  }
  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('x1', String(item.x - 22));
  line.setAttribute('y1', String(item.y));
  line.setAttribute('x2', String(item.x + 22));
  line.setAttribute('y2', String(item.y));
  line.setAttribute('class', 'shape shape-dash branch');
  return line;
}

function renderChoices(container: HTMLElement, edges: StepEdge[], onPick: (edgeId: string) => void): void {
  container.replaceChildren();
  if (!edges.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = '已到该路线终点，可回退或返回根画面。';
    container.appendChild(p);
    return;
  }
  for (const edge of edges) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'choice';
    btn.textContent = edge.label;
    btn.addEventListener('click', () => onPick(edge.id));
    container.appendChild(btn);
  }
}

function renderLayerList(
  container: HTMLElement,
  index: ReturnType<typeof validateDeck>,
  visibleIds: string[],
  branchIds: string[],
  inheritedIds: string[],
): void {
  container.replaceChildren();
  const branch = new Set(branchIds);
  const inherited = new Set(inheritedIds);
  for (const id of visibleIds) {
    const item = index.deck.items[index.items.get(id)!]!;
    const li = document.createElement('li');
    const tag = branch.has(id) ? '分支项·离开即回收' : inherited.has(id) ? '继承项' : '基础图层';
    li.textContent = `${shapeName(item.shape)}「${item.label ?? item.id}」 — ${tag}`;
    container.appendChild(li);
  }
}

function renderTracePanel(
  container: HTMLElement,
  index: ReturnType<typeof validateDeck>,
  visibleIds: string[],
): void {
  container.replaceChildren();
  for (const id of visibleIds) {
    const trace = traceItem(index, id);
    const li = document.createElement('li');
    const figure = trace.source.figure ? ` ${trace.source.figure}` : '';
    li.textContent = `${id}：${trace.source.book} 第${trace.source.page}页${figure} · 所在页 ${trace.usedOnPages.join('、')}`;
    container.appendChild(li);
  }
}

function renderDivergence(
  container: HTMLElement,
  index: ReturnType<typeof validateDeck>,
  pageId: string,
): void {
  container.replaceChildren();
  const report = findShortestDivergentRoutes(index, pageId);
  if (!report) {
    container.textContent = '本页未发现“同步骤异样貌”。';
    return;
  }
  const heading = document.createElement('p');
  heading.textContent = `步骤 ${report.stepId} 样貌分歧，差异项：${report.differingItemIds.join('、')}`;
  container.appendChild(heading);
  for (const [name, route] of [['路线A（最短）', report.routeA], ['路线B（最短）', report.routeB]] as const) {
    const block = document.createElement('div');
    block.className = 'route';
    const title = document.createElement('strong');
    title.textContent = name;
    const ol = document.createElement('ol');
    route.edgePath.forEach((edge, i) => {
      const li = document.createElement('li');
      li.textContent = `${i + 1}. ${edge.label}`;
      ol.appendChild(li);
    });
    const result = document.createElement('p');
    result.className = 'muted';
    result.textContent = `画面可见：${route.view.visibleItemIds.join('、')}`;
    block.append(title, ol, result);
    container.appendChild(block);
  }
}

function shapeName(shape: LayerItem['shape']): string {
  return shape === 'dot' ? '圆点' : shape === 'triangle' ? '三角' : '短划';
}

declare global {
  interface Window {
    __demo?: { foldPath: typeof foldPath; pkg: DemoPackage };
  }
}

main();
