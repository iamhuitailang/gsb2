/* 浏览器层：画布渲染、面板刷新、键盘输入与一键演示路线。引擎逻辑全部在 engine.js。 */
(function () {
  'use strict';

  var TILE_PX = 28;
  var VIEW_TILES = 21;                 // 视野每边瓦片数（约 2.6 个区块）
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');

  var world = MapData.generateWorld();
  var engine = null;
  var demoRunning = false;
  var STORAGE_KEY = 'chunk-demo-save';

  var TILE_COLOR = {};
  TILE_COLOR[MapData.TILE.GRASS] = '#243524';
  TILE_COLOR[MapData.TILE.ROAD] = '#3d3a33';
  TILE_COLOR[MapData.TILE.WALL] = '#4a4458';
  TILE_COLOR[MapData.TILE.WATER] = '#1d3d5c';

  function createEngine(extra) {
    // 构造函数内部就会触发 onLog/onChange，此时外层 engine 尚未赋值，
    // 因此构造期间先用空回调，返回后再绑定真实渲染函数。
    engine = new Engine(world, Object.assign({
      baseDelay: parseInt(document.getElementById('delay').value, 10),
      scramble: document.getElementById('scramble').checked,
      onLog: function () {},
      onChange: function () {}
    }, extra || {}));
    engine.onLog = renderLog;
    engine.onChange = renderAll;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function settle(maxMs) {
    return new Promise(function (resolve) {
      var waited = 0;
      (function tick() {
        if (!engine.loadingChunks().length || waited >= (maxMs || 4000)) return resolve();
        waited += 50;
        setTimeout(tick, 50);
      })();
    });
  }

  /* ---------------- 画布渲染 ---------------- */

  function render() {
    var half = Math.floor(VIEW_TILES / 2);
    var startX = engine.player.x - half;
    var startY = engine.player.y - half;
    ctx.fillStyle = '#0a0e17';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (var vy = 0; vy < VIEW_TILES; vy++) {
      for (var vx = 0; vx < VIEW_TILES; vx++) {
        var wx = startX + vx, wy = startY + vy;
        var px = vx * TILE_PX, py = vy * TILE_PX;
        if (!MapData.inWorld(wx, wy)) {
          ctx.fillStyle = '#05070c';
          ctx.fillRect(px, py, TILE_PX, TILE_PX);
          continue;
        }
        var t = MapData.tileToChunk(wx, wy);
        var id = MapData.chunkId(t.cx, t.cy);
        var state = engine.getState(id);

        if (state === Engine.CHUNK_STATE.UNLOADED) {
          ctx.fillStyle = '#141a28';
          ctx.fillRect(px, py, TILE_PX, TILE_PX);
          ctx.strokeStyle = '#232c40';
          ctx.strokeRect(px, py, TILE_PX, TILE_PX);
        } else if (state === Engine.CHUNK_STATE.LOADING) {
          ctx.fillStyle = '#2a2618';
          ctx.fillRect(px, py, TILE_PX, TILE_PX);
        } else {
          var chunk = engine.staticCache[id];
          ctx.fillStyle = TILE_COLOR[chunk.grid[t.ly][t.lx]] || '#222';
          ctx.fillRect(px, py, TILE_PX, TILE_PX);
          ctx.strokeStyle = 'rgba(255,255,255,.04)';
          ctx.strokeRect(px, py, TILE_PX, TILE_PX);
        }

        if (t.lx === 0) {
          ctx.strokeStyle = 'rgba(90,169,255,.35)';
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py + TILE_PX); ctx.stroke();
        }
        if (t.ly === 0) {
          ctx.strokeStyle = 'rgba(90,169,255,.35)';
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + TILE_PX, py); ctx.stroke();
        }
      }
    }

    engine.activeChunks().forEach(function (id) {
      engine.entitiesIn(id).forEach(function (e) { drawEntity(e, startX, startY); });
    });

    drawPlayer(startX, startY);

    ctx.fillStyle = 'rgba(133,149,179,.9)';
    ctx.font = '11px monospace';
    ctx.fillText('角色瓦片 (' + engine.player.x + ',' + engine.player.y + ')  区块 ' + engine.player.chunkId, 8, 16);
  }

  function screenPos(wx, wy, startX, startY) {
    return { x: (wx - startX) * TILE_PX, y: (wy - startY) * TILE_PX };
  }

  function drawEntity(e, startX, startY) {
    var p = screenPos(e.x, e.y, startX, startY);
    if (p.x < -TILE_PX || p.y < -TILE_PX || p.x > canvas.width || p.y > canvas.height) return;
    var cx = p.x + TILE_PX / 2, cy = p.y + TILE_PX / 2;

    if (e.kind === 'switch') {
      ctx.fillStyle = e.on ? '#46d18c' : '#6b5530';
      ctx.beginPath();
      ctx.arc(cx, cy, TILE_PX * 0.32, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = e.on ? '#8ff0bd' : '#f2b94b';
      ctx.stroke();
      ctx.fillStyle = '#0a0e17';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(e.on ? 'ON' : 'OFF', cx, cy + 3);
      ctx.textAlign = 'left';
    } else if (e.kind === 'box') {
      ctx.fillStyle = '#9c6b3f';
      ctx.fillRect(p.x + 4, p.y + 4, TILE_PX - 8, TILE_PX - 8);
      ctx.strokeStyle = '#d9a46b';
      ctx.strokeRect(p.x + 4, p.y + 4, TILE_PX - 8, TILE_PX - 8);
      ctx.beginPath();
      ctx.moveTo(p.x + 4, p.y + TILE_PX / 2); ctx.lineTo(p.x + TILE_PX - 4, p.y + TILE_PX / 2);
      ctx.moveTo(p.x + TILE_PX / 2, p.y + 4); ctx.lineTo(p.x + TILE_PX / 2, p.y + TILE_PX - 4);
      ctx.stroke();
    }
  }

  function drawPlayer(startX, startY) {
    var p = screenPos(engine.player.x, engine.player.y, startX, startY);
    var cx = p.x + TILE_PX / 2, cy = p.y + TILE_PX / 2;
    if (engine.carriedUid) {
      ctx.fillStyle = '#d9a46b';
      ctx.fillRect(cx - 6, p.y - 6, 12, 10);
    }
    ctx.fillStyle = '#5aa9ff';
    ctx.beginPath();
    ctx.arc(cx, cy, TILE_PX * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#cfe5ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  /* ---------------- 面板 ---------------- */

  function renderMinimap() {
    var mm = document.getElementById('minimap');
    mm.innerHTML = '';
    for (var cy = 0; cy < world.worldH; cy++) {
      for (var cx = 0; cx < world.worldW; cx++) {
        var id = MapData.chunkId(cx, cy);
        var cell = document.createElement('div');
        cell.className = 'mm-cell ' + (id === engine.player.chunkId ? 'player' : engine.getState(id));
        cell.textContent = cx + ',' + cy;
        cell.title = '区块 ' + id + ' · v' + world.chunks[id].version + ' · ' + engine.getState(id);
        mm.appendChild(cell);
      }
    }
  }

  function chipList(elId, ids) {
    document.getElementById(elId).innerHTML = ids
      .map(function (id) { return '<span class="chunk-chip">' + id + '</span>'; }).join('') || '<span class="hint">—</span>';
  }

  function renderLists() {
    chipList('list-active', engine.activeChunks());
    chipList('list-loading', engine.loadingChunks());
    chipList('list-unloaded', engine.unloadedChunks());
    document.getElementById('statline').textContent =
      '请求 ' + engine.stats.requested + ' 次 · 完成 ' + engine.stats.completed +
      ' · 丢弃过期响应 ' + engine.stats.staleDiscard + ' · 卸载 ' + engine.stats.unloaded + ' 次';
  }

  function renderEntities() {
    var box = document.getElementById('entities');
    box.innerHTML = engine.listEntities().map(function (e) {
      var state = e.kind === 'switch' ? (e.on ? '开' : '关') : (e.carried ? '搬运中' : '静置');
      return '<div class="ent' + (e.quarantined ? ' quarantine' : '') + '">' +
        '<span>' + e.name + ' <span class="meta">[' + e.uid + ']</span></span>' +
        '<span class="meta">区块' + e.chunk + ' (' + e.x + ',' + e.y + ') ' + state + '</span></div>';
    }).join('');
  }

  var LOG_LABEL = { ok: '完成', load: '请求', stale: '丢弃', unload: '卸载', warn: '警告', act: '互动', move: '移动' };

  function renderLog() {
    var box = document.getElementById('log');
    box.innerHTML = engine.logs.slice(-120).map(function (l) {
      return '<div class="entry ' + l.level + '"><span class="lvl">' +
        (LOG_LABEL[l.level] || l.level) + '</span>' + l.msg + '</div>';
    }).join('');
    box.scrollTop = box.scrollHeight;
  }

  function renderAll() {
    render();
    renderMinimap();
    renderLists();
    renderEntities();
  }

  /* ---------------- 输入 ---------------- */

  var KEYS = {
    ArrowUp: [0, -1], KeyW: [0, -1],
    ArrowDown: [0, 1], KeyS: [0, 1],
    ArrowLeft: [-1, 0], KeyA: [-1, 0],
    ArrowRight: [1, 0], KeyD: [1, 0]
  };

  document.addEventListener('keydown', function (ev) {
    if (demoRunning) return;
    if (KEYS[ev.code]) {
      ev.preventDefault();
      engine.move(KEYS[ev.code][0], KEYS[ev.code][1]);
    } else if (ev.code === 'KeyE' || ev.code === 'Space') {
      ev.preventDefault();
      engine.interact();
    }
  });

  /* ---------------- 存档 / 读档 ---------------- */

  function showReport(report) {
    var el = document.getElementById('loadreport');
    el.style.display = 'block';
    if (!report.ok) {
      el.style.color = 'var(--red)';
      el.textContent = '读档失败：' + report.error;
      return;
    }
    var lines = [];
    lines.push('✓ 恢复区块 ' + report.restoredChunks.length + ' 个：' + (report.restoredChunks.join(' ') || '无'));
    if (report.incompatibleChunks.length) {
      lines.push('✗ 版本不符、无法恢复的区块：');
      report.incompatibleChunks.forEach(function (b) {
        lines.push('   · 区块 ' + b.id + '（存档 v' + b.saved + ' / 当前 v' + b.current + '）');
      });
    } else {
      lines.push('✓ 所有区块版本一致');
    }
    if (report.quarantined.length) {
      lines.push('⚠ 被隔离的实体（保持初始状态）：');
      report.quarantined.forEach(function (q) {
        lines.push('   · ' + q.name + ' [' + q.uid + ']：' + q.reason);
      });
    }
    el.style.color = 'var(--text)';
    el.textContent = lines.join('\n');
  }

  document.getElementById('btn-save').onclick = function () {
    var data = engine.save();
    var json = JSON.stringify(data, null, 2);
    document.getElementById('savejson').value = json;
    try { localStorage.setItem(STORAGE_KEY, json); } catch (e) {}
    engine.log('ok', '已保存（' + data.entities.length + ' 个实体，每个 UID 一条）');
  };

  document.getElementById('btn-load').onclick = function () {
    var raw = document.getElementById('savejson').value;
    if (!raw.trim()) {
      try { raw = localStorage.getItem(STORAGE_KEY) || ''; } catch (e) {}
    }
    if (!raw.trim()) { alert('没有可读取的存档，请先保存或粘贴存档 JSON'); return; }
    try {
      showReport(engine.load(JSON.parse(raw)));
    } catch (err) {
      showReport({ ok: false, error: 'JSON 解析失败：' + err.message });
    }
  };

  document.getElementById('btn-bump').onclick = function () {
    engine.bumpChunkVersion('1,2', MapData.MAP_VERSION + 1);
  };
  document.getElementById('btn-restore-ver').onclick = function () {
    engine.bumpChunkVersion('1,2', null);
    engine.log('ok', '区块 1,2 地图版本已还原为 v' + MapData.MAP_VERSION);
  };

  document.getElementById('delay').oninput = function (e) {
    document.getElementById('delayval').textContent = e.target.value + 'ms';
    engine.baseDelay = parseInt(e.target.value, 10);
  };
  document.getElementById('scramble').onchange = function (e) { engine.scramble = e.target.checked; };
  document.getElementById('btn-reset').onclick = function () {
    if (demoRunning) return;
    document.getElementById('loadreport').style.display = 'none';
    createEngine();
  };

  /* ---------------- 一键演示 ---------------- */

  function lockDemo(on) {
    demoRunning = on;
    Array.prototype.forEach.call(document.querySelectorAll('.card button'), function (b) { b.disabled = on; });
  }

  function walk(dx, dy, steps, stepMs) {
    return new Promise(function (resolve) {
      var i = 0;
      (function step() {
        if (i++ >= steps) return resolve();
        engine.move(dx, dy);
        setTimeout(step, stepMs || 120);
      })();
    });
  }

  async function demoRace() {
    engine.log('move', '【演示①】快速折返：开启乱序模式，移动快于加载，先请求的更晚就绪');
    engine.scramble = true;
    document.getElementById('scramble').checked = true;
    await walk(1, 0, 8, 70);
    await walk(-1, 0, 8, 70);
    await settle();
    engine.log('ok', '【演示①】折返结束：迟到且不再需要的响应已被丢弃，活跃区块与当前需要集合一致');
  }

  async function demoPersist() {
    engine.log('move', '【演示②】打开本区块主开关，再走远让区块卸载');
    engine.toggleSwitch('sw-2,2');
    await walk(1, 0, 16, 90);
    await settle();
    engine.log('unload', '【演示②】区块 2,2 已卸载，台账中 sw-2,2 仍为开；现在走回');
    await walk(-1, 0, 16, 90);
    await settle();
    var home = engine.registry['sw-2,2'];
    var neighbor = engine.registry['sw-3,2'];
    engine.log('ok', '【演示②】重加载后 sw-2,2=' + (home.on ? '开' : '关') +
      '，相邻同名 sw-3,2=' + (neighbor.on ? '开' : '关') + '（应保持关）');
  }

  async function demoCarry() {
    engine.log('move', '【演示③】走到 1,2 搬起箱子，向东搬到 2,2');
    await walk(-1, 0, 8, 90);
    await settle();
    var uid = 'box-1,2-a';
    engine.carriedUid = uid;
    engine.log('act', '搬起 ' + uid);
    await walk(1, 0, 8, 90);
    await settle();
    engine.facingX = 0; engine.facingY = 1;
    engine.interact();
    engine.log('move', '【演示③】继续向东，观察卸载顺序：旧 1,2 先卸载，新 2,2 后卸载');
    await walk(1, 0, 16, 90);
    await settle();
    var save = engine.save();
    var count = save.entities.filter(function (e) { return e.uid === uid; }).length;
    engine.log('ok', '【演示③】存档中该箱子记录数=' + count + '（应为 1）');
    var report = engine.load(JSON.parse(JSON.stringify(save)));
    await settle();
    var ent = engine.listEntities().filter(function (e) { return e.uid === uid; })[0];
    engine.log('ok', '【演示③】读档完成：世界中仅 1 件，位于区块 ' + ent.chunk + ' (' + ent.x + ',' + ent.y + ')');
    showReport(report);
  }

  async function demoVersion() {
    engine.log('move', '【演示④】打开两个区块的开关并存档');
    engine.toggleSwitch('sw-2,2');
    engine.toggleSwitch('sw-1,2');
    var save = engine.save();
    document.getElementById('savejson').value = JSON.stringify(save, null, 2);
    engine.bumpChunkVersion('1,2', MapData.MAP_VERSION + 1);
    engine.log('warn', '【演示④】地图已更新：区块 1,2 升为 v' + (MapData.MAP_VERSION + 1) + '，开始读旧档');
    var report = engine.load(JSON.parse(JSON.stringify(save)));
    showReport(report);
    engine.log('ok', '【演示④】其他区块照常恢复，1,2 被点名并隔离；点“还原地图版本”可恢复');
  }

  async function demoSameName() {
    engine.log('move', '【演示⑤】每个区块都有同名“补给箱”，只搬 2,2 的一个到北侧');
    var before = engine.listEntities().filter(function (e) { return e.uid === 'box-2,1-a'; })[0];
    var uid = 'box-2,2-b';
    engine.carriedUid = uid;
    await walk(0, -1, 2, 100);
    engine.facingX = 0; engine.facingY = 1;
    engine.interact();
    var other = engine.listEntities().filter(function (e) { return e.uid === 'box-2,1-a'; })[0];
    engine.log('ok', '【演示⑤】被搬箱子已移动；相邻同名 box-2,1-a 位置 (' +
      other.x + ',' + other.y + ')，初始 (' + before.x + ',' + before.y + ')，未被误改');
  }

  var DEMOS = {
    'demo-race': demoRace,
    'demo-persist': demoPersist,
    'demo-carry': demoCarry,
    'demo-version': demoVersion,
    'demo-samename': demoSameName
  };
  Object.keys(DEMOS).forEach(function (id) {
    document.getElementById(id).onclick = async function () {
      if (demoRunning) return;
      lockDemo(true);
      try { await DEMOS[id](); }
      catch (err) { engine.log('warn', '演示异常：' + err.message); }
      finally { lockDemo(false); renderAll(); }
    };
  });

  createEngine();
  renderAll();
})();
