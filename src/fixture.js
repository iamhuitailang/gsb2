const COLORS = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'];
const WORLD_W = 2400, WORLD_H = 1200;
const CELL = 100;
const TILE_LATENCY = 25; // 模拟图块加载耗时

export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 350;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });
  const scene = Array.from({ length: 96000 }, (_, i) => ({
    id: i + 1, x: (i * 97) % WORLD_W, y: (i * 43) % WORLD_H,
    layer: i % 5, heat: (i * 13 + 7) % 130,
  }));
  // 空间网格索引: 视口查询只访问相交网格, 不扫描全量数据
  const cols = Math.ceil(WORLD_W / CELL), rows = Math.ceil(WORLD_H / CELL);
  const grid = Array.from({ length: cols * rows }, () => []);
  for (const dot of scene) {
    const col = Math.min(cols - 1, (dot.x / CELL) | 0);
    const row = Math.min(rows - 1, (dot.y / CELL) | 0);
    grid[row * cols + col].push(dot);
  }
  let x = 0, y = 0, zoom = 1, revision = 0, layer = 4, threshold = 30;
  let center;

  // 只收集与本次视口相交的内容, 按图层分桶; 外扩一个最大点尺寸, 避免拼接边缘缺口
  function queryView(capture) {
    const margin = (2 * capture.zoom + 4) / capture.zoom;
    const left = capture.x - margin, top = capture.y - margin;
    const right = capture.x + canvas.width / capture.zoom + margin;
    const bottom = capture.y + canvas.height / capture.zoom + margin;
    const buckets = [[], [], [], [], []];
    const c0 = Math.max(0, (left / CELL) | 0), c1 = Math.min(cols - 1, (right / CELL) | 0);
    const r0 = Math.max(0, (top / CELL) | 0), r1 = Math.min(rows - 1, (bottom / CELL) | 0);
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        for (const dot of grid[row * cols + col]) {
          if (dot.x < left || dot.x > right || dot.y < top || dot.y > bottom) continue;
          if (dot.layer > capture.layer || dot.heat < capture.threshold) continue;
          buckets[dot.layer].push(dot);
        }
      }
    }
    return buckets;
  }

  function render(capture, buckets) {
    metric('canvas-draw', () => {
      ctx.fillStyle = '#e9efed';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (let l = 0; l < buckets.length; l++) {
        const dots = buckets[l];
        if (!dots.length) continue;
        ctx.fillStyle = COLORS[l];
        const size = 2 * capture.zoom + l;
        for (const dot of dots) {
          ctx.fillRect((dot.x - capture.x) * capture.zoom, (dot.y - capture.y) * capture.zoom, size, size);
        }
      }
    });
    center = capture;
    report('视野 ' + capture.x + ',' + capture.y + ' · ' + capture.zoom + '倍', {
      x: capture.x, y: capture.y, zoom: capture.zoom, frame: capture.revision, layer: capture.layer, threshold: capture.threshold,
    });
  }

  // 模拟图块异步加载; 结果返回时若视口已变更则丢弃, 不改动当前图面
  function loadTiles(capture) {
    return new Promise(resolve => setTimeout(() => resolve(queryView(capture)), TILE_LATENCY));
  }

  let queued = false;
  function change() {
    revision++;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const capture = { x, y, zoom, layer, threshold, revision };
      loadTiles(capture).then(buckets => {
        if (capture.revision !== revision) return;
        render(capture, buckets);
      });
    });
  }

  button('left', '平移一格', () => { x += 160; y += 30; change(); });
  button('change', ['再移一格', '切换叠层', '缩放到2倍', '换一张色版', '抬高阈值'][config.mode], () => {
    if (config.mode === 0) x += 160;
    if (config.mode === 1) layer = layer === 4 ? 2 : 4;
    if (config.mode === 2) zoom = zoom === 1 ? 2 : 1;
    if (config.mode === 3) { x += 256; layer = 3; }
    if (config.mode === 4) threshold += 30;
    change();
  });
  canvas.addEventListener('click', event => {
    const targetX = Math.round(center.x + event.offsetX / center.zoom);
    const targetY = Math.round(center.y + event.offsetY / center.zoom);
    const hit = scene.find(dot => Math.abs(dot.x - targetX) <= 3 && Math.abs(dot.y - targetY) <= 3);
    report(hit ? config.unit + ' ' + hit.id : '该点无数据', { hit: hit?.id ?? '', targetX, targetY });
  });
  const initial = { x, y, zoom, layer, threshold, revision };
  render(initial, queryView(initial));
}
