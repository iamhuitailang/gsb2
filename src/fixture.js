export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });

  // 统一的逻辑画布空间固定为题面约定的 720×350。
  // 世界坐标 → 逻辑像素 → 后备缓冲 → CSS 显示盒 四级映射彼此独立，
  // 因此高分屏像素密度与布局缩放都不会改变点选对应的地面位置。
  const VIEW_W = 720;
  const VIEW_H = 350;
  const WORLD_W = 2400;
  const WORLD_H = 1200;
  const BACKGROUND = '#e9efed';
  const PALETTE = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'];
  const CELL = 120;

  // 样本数据与初始快照完全一致：编号即数组序号 +1，坐标公式保持不变。
  const scene = Array.from({ length: 96000 }, (_, i) => ({
    id: i + 1, x: (i * 97) % WORLD_W, y: (i * 43) % WORLD_H,
    layer: i % 5, heat: (i * 13 + 7) % 130,
  }));

  // 世界坐标网格索引：绘制裁剪与点选只访问与当前视野相交的桶。
  // 收集范围外扩一个最大点块尺寸，跨网格（图块）接缝的点块不会被裁断，轮廓连续。
  const grid = new Map();
  for (const dot of scene) {
    const key = Math.floor(dot.x / CELL) + ':' + Math.floor(dot.y / CELL);
    let cell = grid.get(key);
    if (!cell) {
      cell = [];
      grid.set(key, cell);
    }
    cell.push(dot);
  }

  // 当前视野状态；revision 即帧序号，每次输入同步递增。
  const view = { x: 0, y: 0, zoom: 1, layer: 4, threshold: 30, revision: 0 };
  // 当前已经上屏的帧所对应的视野，画布像素、状态栏与点选基准始终引用同一份。
  let current = view;

  const isEnabled = (dot, v) => dot.layer <= v.layer && dot.heat >= v.threshold;

  // 与绘制完全一致的点块几何：位置随倍率缩放，边长沿用既有公式 2*zoom+layer。
  const rectOf = (dot, v) => {
    const size = 2 * v.zoom + dot.layer;
    return {
      rx: (dot.x - v.x) * v.zoom,
      ry: (dot.y - v.y) * v.zoom,
      size,
    };
  };

  // 收集当前视野内可能参与画面的点，按 id 升序排列——
  // 这正是初始快照遍历 scene 的顺序，后绘制的点块覆盖先绘制的。
  function visibleDots(v) {
    // 启用点块在世界坐标中的最大边长（layer <= v.layer），作为裁剪外扩量。
    const margin = 2 + v.layer / v.zoom;
    const minX = v.x - margin;
    const minY = v.y - margin;
    const maxX = v.x + VIEW_W / v.zoom + margin;
    const maxY = v.y + VIEW_H / v.zoom + margin;
    const result = [];
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
      for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy++) {
        const cell = grid.get(cx + ':' + cy);
        if (!cell) continue;
        for (const dot of cell) {
          if (!isEnabled(dot, v)) continue;
          if (dot.x < minX || dot.x > maxX || dot.y < minY || dot.y > maxY) continue;
          result.push(dot);
        }
      }
    }
    result.sort((a, b) => a.id - b.id);
    return result;
  }

  // 按 CSS 实际盒尺寸与设备像素密度设置后备缓冲，再把绘图变换统一到逻辑空间。
  // 内联宽高由 stage 内容宽度按 720:350 推导，避免后备缓冲尺寸反过来影响布局。
  function syncBacking() {
    const hostWidth = stage.clientWidth || VIEW_W;
    const cssW = hostWidth;
    const cssH = (hostWidth * VIEW_H) / VIEW_W;
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const backingW = Math.max(1, Math.round(cssW * dpr));
    const backingH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;
    ctx.setTransform(backingW / VIEW_W, 0, 0, backingH / VIEW_H, 0, 0);
  }

  function paint(v) {
    metric('canvas-draw', () => {
      ctx.fillStyle = BACKGROUND;
      ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      for (const dot of visibleDots(v)) {
        const { rx, ry, size } = rectOf(dot, v);
        ctx.fillStyle = PALETTE[dot.layer];
        ctx.fillRect(rx, ry, size, size);
      }
    });
  }

  function publish(v) {
    current = v;
    report('视野 ' + v.x + ',' + v.y + ' · ' + v.zoom + '倍', {
      x: v.x, y: v.y, zoom: v.zoom, frame: v.revision,
      layer: v.layer, threshold: v.threshold,
    });
  }

  // 输入在同一个主线程任务内同步完成状态更新、绘制与上报：
  // 没有延迟回调，也就不存在旧帧迟到覆盖新帧、跨操作报旧编号的问题；
  // 网格裁剪后单次绘制只有视野内的数千个点块，3 倍 CPU 降速下仍远低于 80ms。
  function commit() {
    view.revision += 1;
    syncBacking();
    paint(view);
    publish(view);
  }

  button('left', '平移一格', () => {
    view.x += 160;
    view.y += 30;
    commit();
  });
  button('change', ['再移一格', '切换叠层', '缩放到2倍', '换一张色版', '抬高阈值'][config.mode], () => {
    if (config.mode === 0) view.x += 160;
    if (config.mode === 1) view.layer = view.layer === 4 ? 2 : 4;
    if (config.mode === 2) view.zoom = view.zoom === 1 ? 2 : 1;
    if (config.mode === 3) {
      view.x += 256;
      view.layer = 3;
    }
    if (config.mode === 4) view.threshold += 30;
    commit();
  });

  canvas.addEventListener('click', event => {
    const v = current;
    const rect = canvas.getBoundingClientRect();
    // 客户端坐标先按 CSS 盒比例换算回 720×350 逻辑坐标：
    // offsetX/offsetY 只在画布 CSS 尺寸恰为 720×350 且像素密度为 1 时才等于逻辑坐标，
    // 高分屏缩放或 720 视口下的布局收缩都会让旧算法偏离地面位置。
    const logicalX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    const logicalY = ((event.clientY - rect.top) / rect.height) * VIEW_H;
    const targetX = Math.round(v.x + logicalX / v.zoom);
    const targetY = Math.round(v.y + logicalY / v.zoom);

    // 命中与绘制共用同一份过滤、顺序和矩形几何；倒序查找等价于取光标下最上层点块。
    // 右、下边界采用半开区间，与 fillRect 实际覆盖的像素范围一致，
    // 屏幕边缘和网格接缝两侧的点选归属唯一且连续。
    const order = visibleDots(v);
    let hit = null;
    for (let i = order.length - 1; i >= 0; i--) {
      const dot = order[i];
      const { rx, ry, size } = rectOf(dot, v);
      if (logicalX >= rx && logicalX < rx + size &&
          logicalY >= ry && logicalY < ry + size) {
        hit = dot;
        break;
      }
    }
    report(hit ? config.unit + ' ' + hit.id : '该点无数据', {
      hit: hit?.id ?? '', targetX, targetY,
    });
  });

  // 视口尺寸或像素密度变化后，后备缓冲会被重置，需要按当前视野重绘一帧。
  let relayoutQueued = false;
  function relayout() {
    if (relayoutQueued) return;
    relayoutQueued = true;
    requestAnimationFrame(() => {
      relayoutQueued = false;
      syncBacking();
      paint(current);
    });
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(relayout).observe(stage);
  }
  window.addEventListener('resize', relayout);

  // 首帧：与初始快照一致，revision 为 0。
  syncBacking();
  paint(view);
  publish(view);
}
