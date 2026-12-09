const COLORS = ['#173e41', '#253c72', '#ad5031', '#8c6930', '#4a7e65'];
const TILE = 256;            // 瓦片边长（世界坐标）
const DEBOUNCE_MS = 120;     // 阈值/图层输入合并窗口，保证 250ms 内收敛到最后一次输入
const HOT_CACHE_LIMIT = 10;  // 热区桶缓存条目（按 阈值|图层 维度）
const TILE_CACHE_LIMIT = 10; // 瓦片位图缓存条目（按 缩放|阈值|图层 维度）
const SCENE_SIZE = 96000;
const INIT_CHUNK = 12000;    // 初始化分片大小，每片之间让出主线程，避免启动长任务

const yieldToMain = () => new Promise(resolve => setTimeout(resolve, 0));

export function fixture({ config, stage, button, report, metric }) {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 350;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', config.unit + '观察图');
  stage.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#e9efed';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 静态空间索引：世界按 120x120 切成 20x10 个桶，点只入桶一次
  const BUCKET = 120;
  const BUCKETS_X = 20;
  const BUCKETS_Y = 10;

  let scene = [];
  let grid = [];
  let hotCaches;
  let tileCaches;

  // 热区结果缓存：同一 阈值|图层 下，每个桶过滤后的点只计算一次。
  // 平移只触及新进入视野的桶，视野内结果原样保留，不再整图重算。
  function hotCache() {
    const key = view.threshold + '|' + view.layer;
    let cache = hotCaches.get(key);
    if (cache) {
      hotCaches.delete(key);
      hotCaches.set(key, cache);
      return cache;
    }
    cache = new Map();
    hotCaches.set(key, cache);
    if (hotCaches.size > HOT_CACHE_LIMIT) {
      hotCaches.delete(hotCaches.keys().next().value);
    }
    return cache;
  }
  function hotBucket(cache, bx, by) {
    const index = by * BUCKETS_X + bx;
    let dots = cache.get(index);
    if (!dots) {
      dots = grid[index].filter(dot => dot.layer <= view.layer && dot.heat >= view.threshold);
      cache.set(index, dots);
    }
    return dots;
  }

  // 瓦片位图缓存：同一 缩放|阈值|图层 下，每块世界区域只绘制一次离屏位图；
  // 平移时主画布仅 drawImage 复用，重复输入不产生重复绘制。
  function tileCache() {
    const key = view.zoom + '|' + view.threshold + '|' + view.layer;
    let cache = tileCaches.get(key);
    if (cache) {
      tileCaches.delete(key);
      tileCaches.set(key, cache);
      return cache;
    }
    cache = new Map();
    tileCaches.set(key, cache);
    if (tileCaches.size > TILE_CACHE_LIMIT) {
      tileCaches.delete(tileCaches.keys().next().value);
    }
    return cache;
  }
  function ensureTile(tiles, hot, tx, ty) {
    const id = tx + ',' + ty;
    let tile = tiles.get(id);
    if (tile) return tile;
    tile = document.createElement('canvas');
    tile.width = TILE * view.zoom;
    tile.height = TILE * view.zoom;
    const tctx = tile.getContext('2d', { alpha: false });
    metric('tile-build', () => {
      tctx.fillStyle = '#e9efed';
      tctx.fillRect(0, 0, tile.width, tile.height);
      const originX = tx * TILE;
      const originY = ty * TILE;
      // 点可能越过瓦片边缘绘制，桶裁剪按世界坐标留边距（最大点径 2*zoom+4，再加 2px 余量）
      const worldMargin = (8 * view.zoom + 4) / view.zoom;
      const screenMargin = 8 * view.zoom + 4;
      const bx0 = Math.max(0, Math.floor((originX - worldMargin) / BUCKET));
      const bx1 = Math.min(BUCKETS_X - 1, Math.floor((originX + TILE + worldMargin) / BUCKET));
      const by0 = Math.max(0, Math.floor((originY - worldMargin) / BUCKET));
      const by1 = Math.min(BUCKETS_Y - 1, Math.floor((originY + TILE + worldMargin) / BUCKET));
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          for (const dot of hotBucket(hot, bx, by)) {
            const sx = (dot.x - originX) * view.zoom;
            const sy = (dot.y - originY) * view.zoom;
            if (sx < -screenMargin || sy < -screenMargin || sx > tile.width + screenMargin || sy > tile.height + screenMargin) continue;
            const size = 2 * view.zoom + dot.layer;
            tctx.fillStyle = COLORS[dot.layer];
            tctx.fillRect(sx, sy, size, size);
          }
        }
      }
    });
    tiles.set(id, tile);
    return tile;
  }

  // 图例：与画布共用同一套实时阈值，输入时同步刷新
  const legend = document.createElement('div');
  legend.className = 'legend';
  legend.setAttribute('aria-label', '图例');
  for (let layerIndex = 0; layerIndex < COLORS.length; layerIndex++) {
    const item = document.createElement('span');
    item.className = 'legend-item';
    const swatch = document.createElement('i');
    swatch.className = 'legend-swatch';
    swatch.style.background = COLORS[layerIndex];
    item.append(swatch, document.createTextNode('图层 ' + (layerIndex + 1)));
    legend.append(item);
  }
  const thresholdChip = document.createElement('span');
  thresholdChip.className = 'legend-threshold';
  legend.append(thresholdChip);
  stage.after(legend);

  // 唯一的实时状态源：按钮处理、画布渲染、点选命中全部读取它
  let view = { x: 0, y: 0, zoom: 1, layer: 4, threshold: 30 };
  let revision = 0;
  let frameToken = 0;
  let debounceToken = 0;
  let rafId = 0;
  let isReady = false;
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });

  function syncLegend() {
    thresholdChip.textContent = '热区阈值 ≥ ' + view.threshold;
    thresholdChip.dataset.threshold = String(view.threshold);
  }

  function viewReport() {
    report('视野 ' + view.x + ',' + view.y + ' · ' + view.zoom + '倍', {
      x: view.x, y: view.y, zoom: view.zoom, frame: revision,
      layer: view.layer, threshold: view.threshold,
    });
  }

  function render() {
    metric('canvas-draw', () => {
      ctx.fillStyle = '#e9efed';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const hot = hotCache();
      const tiles = tileCache();
      const margin = (8 * view.zoom + 4) / view.zoom;
      const tx0 = Math.floor((view.x - margin) / TILE);
      const tx1 = Math.floor((view.x + canvas.width / view.zoom + margin) / TILE);
      const ty0 = Math.floor((view.y - margin) / TILE);
      const ty1 = Math.floor((view.y + canvas.height / view.zoom + margin) / TILE);
      for (let ty = ty0; ty <= ty1; ty++) {
        for (let tx = tx0; tx <= tx1; tx++) {
          const tile = ensureTile(tiles, hot, tx, ty);
          ctx.drawImage(
            tile,
            (tx * TILE - view.x) * view.zoom,
            (ty * TILE - view.y) * view.zoom,
          );
        }
      }
    });
    viewReport();
  }

  // 单次调度令牌：任何新输入都会让排队中的旧回调失效，旧热区帧不可能覆盖新状态。
  // 索引未建好前不调度绘制：状态已同步落地，就绪后的首帧 render 会直接读取最新 view。
  function schedule(kind) {
    if (!isReady) return;
    if (kind === 'frame') {
      const token = ++frameToken;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (token !== frameToken) return;
        render();
      });
    } else {
      const token = ++debounceToken;
      setTimeout(() => {
        if (token !== debounceToken) return;
        render();
      }, DEBOUNCE_MS);
    }
  }

  // 每次输入同步落地状态：图例与读数立即反映最后一次输入，画布按 kind 合并刷新
  function commit(kind) {
    revision += 1;
    frameToken += 1;
    debounceToken += 1;
    cancelAnimationFrame(rafId);
    syncLegend();
    viewReport();
    schedule(kind);
  }

  // 状态始终同步落地（仅修改 view 普通字段），图例/读数立即反映最后一次输入；
  // 索引未建好时 schedule 跳过绘制，就绪后的首帧读取最新 view 一次画对。
  button('left', '平移一格', () => {
    view.x += 160;
    view.y += 30;
    commit('frame');
  });
  button('change', ['再移一格', '切换叠层', '缩放到2倍', '换一张色版', '抬高阈值'][config.mode], () => {
    if (config.mode === 0) {
      view.x += 160;
      commit('frame');
    }
    if (config.mode === 1) {
      view.layer = view.layer === 4 ? 2 : 4;
      commit('debounce');
    }
    if (config.mode === 2) {
      view.zoom = view.zoom === 1 ? 2 : 1;
      commit('frame');
    }
    if (config.mode === 3) {
      view.x += 256;
      view.layer = 3;
      commit('debounce');
    }
    if (config.mode === 4) {
      view.threshold += 30;
      commit('debounce');
    }
  });

  canvas.addEventListener('click', event => {
    const offsetX = event.offsetX;
    const offsetY = event.offsetY;
    ready.then(() => {
      const targetX = Math.round(view.x + offsetX / view.zoom);
      const targetY = Math.round(view.y + offsetY / view.zoom);
      // 命中检测与画布共用最新阈值/图层：只查落点周围 3x3 个桶的热区结果
      const hot = hotCache();
      const cx = Math.floor(targetX / BUCKET);
      const cy = Math.floor(targetY / BUCKET);
      let hit;
      for (let by = Math.max(0, cy - 1); by <= Math.min(BUCKETS_Y - 1, cy + 1); by++) {
        for (let bx = Math.max(0, cx - 1); bx <= Math.min(BUCKETS_X - 1, cx + 1); bx++) {
          for (const dot of hotBucket(hot, bx, by)) {
            if (Math.abs(dot.x - targetX) <= 3 && Math.abs(dot.y - targetY) <= 3
              && (!hit || dot.id < hit.id)) {
              hit = dot;
            }
          }
        }
      }
      report(hit ? config.unit + ' ' + hit.id : '该点无数据', {
        hit: hit?.id ?? '', targetX, targetY,
      });
    });
  });

  syncLegend();

  // 重活分片执行：每个主线程任务只处理一片，片间让出，3 倍降速下也不会产生长任务
  (async () => {
    for (let start = 0; start < SCENE_SIZE; start += INIT_CHUNK) {
      const end = Math.min(start + INIT_CHUNK, SCENE_SIZE);
      for (let i = start; i < end; i++) {
        scene.push({
          id: i + 1, x: (i * 97) % 2400, y: (i * 43) % 1200,
          layer: i % 5, heat: (i * 13 + 7) % 130,
        });
      }
      await yieldToMain();
    }
    grid = Array.from({ length: BUCKETS_X * BUCKETS_Y }, () => []);
    for (const dot of scene) {
      grid[Math.floor(dot.y / BUCKET) * BUCKETS_X + Math.floor(dot.x / BUCKET)].push(dot);
    }
    scene = null; // 点已全部进入空间索引，释放平铺数组引用
    await yieldToMain();
    hotCaches = new Map();
    tileCaches = new Map();
    isReady = true;
    readyResolve();
    render();
  })();
}
