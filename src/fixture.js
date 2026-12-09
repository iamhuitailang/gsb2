export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 350;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });
  const palette = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'];
  const scene = Array.from({ length: 96000 }, (_, i) => ({
    id: i + 1, x: (i * 97) % 2400, y: (i * 43) % 1200,
    layer: i % 5, heat: (i * 13 + 7) % 130,
  }));
  // 空间网格索引：只有当前视口附近的点参与绘制与命中
  const CELL = 120;
  const grid = new Map();
  for (const dot of scene) {
    const key = Math.floor(dot.x / CELL) + ':' + Math.floor(dot.y / CELL);
    const cell = grid.get(key);
    if (cell) cell.push(dot);
    else grid.set(key, [dot]);
  }
  // 已加载视野的底图缓存：回到同一视口时直接贴回，不再重画
  const frames = new Map();
  const FRAME_LIMIT = 8;
  let x = 0, y = 0, zoom = 1, revision = 0, layer = 4, threshold = 30;
  let center;

  const enabled = (dot, view) => dot.layer <= view.layer && dot.heat >= view.threshold;
  const sizeOf = (dot, view) => (2 * view.zoom + dot.layer) / view.zoom;

  function paint(target, view) {
    const maxSize = 2 + 4 / view.zoom;
    const minX = view.x - maxSize, minY = view.y - maxSize;
    const maxX = view.x + canvas.width / view.zoom;
    const maxY = view.y + canvas.height / view.zoom;
    target.fillStyle = '#e9efed';
    target.fillRect(0, 0, canvas.width, canvas.height);
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
      for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy++) {
        const cell = grid.get(cx + ':' + cy);
        if (!cell) continue;
        for (const dot of cell) {
          if (!enabled(dot, view)) continue;
          if (dot.x < minX || dot.x > maxX || dot.y < minY || dot.y > maxY) continue;
          target.fillStyle = palette[dot.layer];
          target.fillRect((dot.x - view.x) * view.zoom, (dot.y - view.y) * view.zoom,
            2 * view.zoom + dot.layer, 2 * view.zoom + dot.layer);
        }
      }
    }
  }

  function render(view) {
    const key = [view.x, view.y, view.zoom, view.layer, view.threshold].join(',');
    metric('canvas-draw', () => {
      let frame = frames.get(key);
      if (frame) {
        frames.delete(key);
        frames.set(key, frame);
        ctx.drawImage(frame, 0, 0);
        return;
      }
      frame = document.createElement('canvas');
      frame.width = canvas.width;
      frame.height = canvas.height;
      paint(frame.getContext('2d'), view);
      frames.set(key, frame);
      if (frames.size > FRAME_LIMIT) frames.delete(frames.keys().next().value);
      ctx.drawImage(frame, 0, 0);
    });
    center = view;
    report('视野 ' + view.x + ',' + view.y + ' · ' + view.zoom + '倍', {
      x: view.x, y: view.y, zoom: view.zoom, frame: view.revision, layer: view.layer, threshold: view.threshold,
    });
  }

  function change() {
    const view = { x, y, zoom, layer, threshold, revision: ++revision };
    setTimeout(() => {
      if (view.revision !== revision) return; // 过期帧直接丢弃，快速开关时叠层顺序不乱
      render(view);
    }, 30);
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
    const view = center;
    const targetX = view.x + event.offsetX / view.zoom;
    const targetY = view.y + event.offsetY / view.zoom;
    // 与绘制同一份启用过滤和点块几何，倒序取最上层优先命中的点
    let hit;
    for (let i = scene.length - 1; i >= 0; i--) {
      const dot = scene[i];
      if (!enabled(dot, view)) continue;
      const size = sizeOf(dot, view);
      if (targetX >= dot.x && targetX <= dot.x + size && targetY >= dot.y && targetY <= dot.y + size) {
        hit = dot;
        break;
      }
    }
    report(hit ? config.unit + ' ' + hit.id : '该点无数据', {
      hit: hit?.id ?? '', targetX: Math.round(targetX), targetY: Math.round(targetY),
    });
  });
  render({ x, y, zoom, layer, threshold, revision });
}
