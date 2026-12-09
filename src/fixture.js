export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 350;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  const WIDTH = 720;
  const HEIGHT = 350;
  const WORLD_W = 2400;
  const WORLD_H = 1200;
  const BACKGROUND = '#e9efed';
  const PALETTE = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'];
  const CELL = 120;
  const FRAME_LIMIT = 12;

  // 样本数据保持不变；绘制与取样共用同一份数据和过滤规则
  const scene = Array.from({ length: 96000 }, (_, i) => ({
    id: i + 1, x: (i * 97) % WORLD_W, y: (i * 43) % WORLD_H,
    layer: i % 5, heat: (i * 13 + 7) % 130,
  }));

  // 空间网格索引：视口渲染与点选都只访问与当前视野相交的网格
  const grid = new Map();
  for (const dot of scene) {
    const key = Math.floor(dot.x / CELL) + ':' + Math.floor(dot.y / CELL);
    const cell = grid.get(key);
    if (cell) cell.push(dot);
    else grid.set(key, [dot]);
  }

  let x = 0, y = 0, zoom = 1, revision = 0, layer = 4, threshold = 30;
  // 当前已经完整上屏的视野：画布像素、状态栏和点选坐标始终引用它
  let currentView = null;
  // 按视野内容缓存完整帧（离屏画布），回到同一校版区域时原样贴回
  const frameCache = new Map();

  const isEnabled = (dot, view) => dot.layer <= view.layer && dot.heat >= view.threshold;

  // 与绘制完全一致的几何：位置随倍率缩放，点块尺寸沿用既有公式
  const rectOf = (dot, view) => {
    const size = 2 * view.zoom + dot.layer;
    return {
      rx: (dot.x - view.x) * view.zoom,
      ry: (dot.y - view.y) * view.zoom,
      size,
    };
  };

  // 收集当前视野内可能影响画布的点，按 id 升序即原始绘制顺序，
  // 外扩一个最大点块宽度，保证跨越视口/网格接边的点块不被漏掉
  function visibleDots(view) {
    const margin = 2 + view.layer / view.zoom;
    const minX = view.x - margin;
    const minY = view.y - margin;
    const maxX = view.x + WIDTH / view.zoom + margin;
    const maxY = view.y + HEIGHT / view.zoom + margin;
    const c0 = Math.floor(minX / CELL);
    const c1 = Math.floor(maxX / CELL);
    const r0 = Math.floor(minY / CELL);
    const r1 = Math.floor(maxY / CELL);
    const picked = [];
    for (let cx = c0; cx <= c1; cx++) {
      for (let cy = r0; cy <= r1; cy++) {
        const cell = grid.get(cx + ':' + cy);
        if (!cell) continue;
        for (const dot of cell) {
          if (!isEnabled(dot, view)) continue;
          if (dot.x < minX || dot.x > maxX || dot.y < minY || dot.y > maxY) continue;
          picked.push(dot);
        }
      }
    }
    picked.sort((a, b) => a.id - b.id);
    return picked;
  }

  // 渲染一帧完整画面到离屏画布；相同视野复用缓存帧
  function paintFrame(view) {
    const key = [view.x, view.y, view.zoom, view.layer, view.threshold].join(',');
    const cached = frameCache.get(key);
    if (cached) {
      frameCache.delete(key);
      frameCache.set(key, cached);
      return cached;
    }
    const frame = document.createElement('canvas');
    frame.width = WIDTH;
    frame.height = HEIGHT;
    const fctx = frame.getContext('2d', { alpha: false });
    fctx.fillStyle = BACKGROUND;
    fctx.fillRect(0, 0, WIDTH, HEIGHT);
    for (const dot of visibleDots(view)) {
      const { rx, ry, size } = rectOf(dot, view);
      fctx.fillStyle = PALETTE[dot.layer];
      fctx.fillRect(rx, ry, size, size);
    }
    frameCache.set(key, frame);
    if (frameCache.size > FRAME_LIMIT) frameCache.delete(frameCache.keys().next().value);
    return frame;
  }

  function render(view) {
    let frame;
    metric('canvas-draw', () => {
      frame = paintFrame(view);
      // 完整帧一次性贴到主画布：不会出现半幅旧画面或接边浅缝
      ctx.drawImage(frame, 0, 0);
    });
    // 像素上屏后再提交当前视野与取样基准，三者永远属于同一区域
    currentView = view;
    report('视野 ' + view.x + ',' + view.y + ' · ' + view.zoom + '倍', {
      x: view.x, y: view.y, zoom: view.zoom, frame: view.revision,
      layer: view.layer, threshold: view.threshold,
    });
  }

  function change() {
    // 每次输入都以最新状态同步渲染：没有延迟回调，旧校版区域不可能迟到回写
    revision += 1;
    render({ x, y, zoom, layer, threshold, revision });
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
    const view = currentView;
    if (!view) return;
    const rect = canvas.getBoundingClientRect();
    // 画布内部分辨率固定 720×350，CSS 若缩放则换算回画布像素
    const bx = (event.clientX - rect.left) * (canvas.width / rect.width);
    const by = (event.clientY - rect.top) * (canvas.height / rect.height);
    const targetX = Math.round(view.x + bx / view.zoom);
    const targetY = Math.round(view.y + by / view.zoom);
    // 与绘制共用过滤、顺序和矩形几何；倒序取最后绘制（最上层）的点块。
    // 右、下边界用半开区间，与 fillRect 实际覆盖的像素范围一致
    let hit = null;
    const order = visibleDots(view);
    for (let i = order.length - 1; i >= 0; i--) {
      const dot = order[i];
      const { rx, ry, size } = rectOf(dot, view);
      if (bx >= rx && bx < rx + size && by >= ry && by < ry + size) {
        hit = dot;
        break;
      }
    }
    report(hit ? config.unit + ' ' + hit.id : '该点无数据', {
      hit: hit?.id ?? '', targetX, targetY,
    });
  });

  render({ x, y, zoom, layer, threshold, revision });
}
