/*
 * 分区加载引擎。
 *
 * 设计要点：
 * 1. 区块三态：unloaded（已卸载）/ loading（待加载，请求已发未就绪）/ active（当前活跃）。
 *    角色周围半径 RADIUM 的区块为“需要”集合，其余区块卸载。
 * 2. 每次加载请求带自增 reqId；区块离开需要集合后旧响应再到达一律丢弃，
 *    只有“仍需要”的结果能进入当前视图（竞态防护）。
 * 3. 开关与箱子的动态状态由全局台账 registry 按全局 UID 保存，
 *    区块卸载只是把它的静态数据移出视图，动态改动不会丢；
 *    箱子搬到别的区块后，台账里仍然只有一条记录，存档天然不会出现两件。
 * 4. 存档逐区块记录版本号，读档时版本不符的区块被隔离，其他区块照常恢复。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./map.js'));
  } else root.Engine = factory(root.MapData);
})(typeof self !== 'undefined' ? self : this, function (MapData) {
  'use strict';

  var RADIUS = 1;                 // 角色周围多少圈区块保持活跃
  var SAVE_VERSION = '1.0.0';

  var CHUNK_STATE = { UNLOADED: 'unloaded', LOADING: 'loading', ACTIVE: 'active' };
  var STATIC_TILES = MapData.TILE;

  function isBlocking(tile) { return tile === STATIC_TILES.WALL || tile === STATIC_TILES.WATER; }

  function defaultScheduler() {
    return function (fn, opts) {
      var delay = opts && typeof opts.delay === 'number' ? opts.delay : 400;
      return setTimeout(fn, delay);
    };
  }

  function Engine(world, options) {
    options = options || {};
    this.world = world;
    this.scheduler = options.scheduler || defaultScheduler();
    this.baseDelay = options.baseDelay != null ? options.baseDelay : 400;
    this.scramble = !!options.scramble;       // true = 先请求的更晚就绪（乱序模式）
    this.onLog = options.onLog || function () {};
    this.onChange = options.onChange || function () {};

    this.states = {};                        // chunkId -> unloaded/loading/active
    this.staticCache = {};                   // chunkId -> 静态数据（活跃/加载中才保留）
    this.registry = {};                      // 全局实体台账 uid -> 动态实体
    this.reqSeq = 0;
    this._currentBatch = null;                 // 本轮加载批次（乱序模式用）
    this.currentReq = {};                    // chunkId -> 最新 reqId
    this.carriedUid = null;                  // 角色正搬着的箱子 UID
    this.quarantine = [];                    // 读档时版本不符被隔离的实体
    this.stats = { requested: 0, staleDiscard: 0, completed: 0, unloaded: 0 };
    this.logs = [];

    var cx = Math.floor(world.worldW / 2);
    var cy = Math.floor(world.worldH / 2);
    this.player = {
      x: cx * MapData.TILES + 4,
      y: cy * MapData.TILES + 3,
      chunkId: MapData.chunkId(cx, cy)
    };

    this._staticSnapshot = {};
    Object.keys(world.chunks).forEach(function (id) {
      world.chunks[id].entities.forEach(function (e) {
        this._staticSnapshot[e.uid] = JSON.parse(JSON.stringify(e));
      }, this);
    }, this);

    this._seedRegistry();
    this.refreshNeeded('初始化');
  }

  Engine.prototype._seedRegistry = function () {
    var self = this;
    Object.keys(this._staticSnapshot).forEach(function (uid) {
      self.registry[uid] = JSON.parse(JSON.stringify(self._staticSnapshot[uid]));
    });
  };

  /* 取某个 UID 的静态初始模板（深拷贝），用于版本不符时回退 */
  Engine.prototype._staticEntity = function (uid) {
    return this._staticSnapshot[uid] ? JSON.parse(JSON.stringify(this._staticSnapshot[uid])) : null;
  };

  Engine.prototype.log = function (level, msg) {
    var entry = { t: Date.now(), level: level, msg: msg };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    this.onLog(entry);
  };

  Engine.prototype.neededIds = function () {
    var pc = MapData.tileToChunk(this.player.x, this.player.y);
    var ids = {};
    for (var dy = -RADIUS; dy <= RADIUS; dy++) {
      for (var dx = -RADIUS; dx <= RADIUS; dx++) {
        var cx = pc.cx + dx, cy = pc.cy + dy;
        if (cx < 0 || cy < 0 || cx >= this.world.worldW || cy >= this.world.worldH) continue;
        ids[MapData.chunkId(cx, cy)] = true;
      }
    }
    return ids;
  };

  Engine.prototype.getState = function (id) { return this.states[id] || CHUNK_STATE.UNLOADED; };

  Engine.prototype.activeChunks = function () { return this._idsByState(CHUNK_STATE.ACTIVE); };
  Engine.prototype.loadingChunks = function () { return this._idsByState(CHUNK_STATE.LOADING); };
  Engine.prototype.unloadedChunks = function () {
    var all = Object.keys(this.world.chunks);
    var self = this;
    return all.filter(function (id) { return self.getState(id) === CHUNK_STATE.UNLOADED; });
  };
  Engine.prototype._idsByState = function (state) {
    var self = this;
    return Object.keys(this.world.chunks).filter(function (id) { return self.getState(id) === state; });
  };

  /* 重新计算需要集合：加载新进入的、卸载离开的 */
  Engine.prototype.refreshNeeded = function (reason) {
    var needed = this.neededIds();
    var self = this;

    // 统计这一轮要新发出的请求数，供乱序模式在批次内部反转就绪顺序
    var pending = Object.keys(needed).filter(function (id) {
      return self.getState(id) === CHUNK_STATE.UNLOADED;
    });
    this._currentBatch = { size: pending.length, issued: 0 };

    pending.forEach(function (id) {
      self._requestLoad(id);
      self._currentBatch.issued++;
    });
    this._currentBatch = null;

    Object.keys(this.states).forEach(function (id) {
      if (!needed[id] && self.getState(id) !== CHUNK_STATE.UNLOADED) self._unload(id, reason);
    });
    this.onChange();
  };

  Engine.prototype._requestLoad = function (id) {
    var reqId = ++this.reqSeq;
    this.currentReq[id] = reqId;
    this.states[id] = CHUNK_STATE.LOADING;
    this.stats.requested++;

    // 乱序模式：同一次 refreshNeeded 发出的一批请求内部反转就绪顺序，
    // 延迟有上限，避免玩得越久加载越慢。
    var batch = this._currentBatch;
    var delay = this.baseDelay + Math.floor(Math.random() * 300);
    if (this.scramble && batch && batch.size > 1) {
      // 批次内先发的排到窗口后段，后发的排到前段
      var reversed = batch.size - batch.issued;
      delay = this.baseDelay + reversed * 180 + Math.floor(Math.random() * 80);
    }

    this.log('load', '请求加载区块 ' + id + '（req#' + reqId + '，约 ' + delay + 'ms 后就绪）');
    var self = this;
    this.scheduler(function () { self._handleResponse(id, reqId); }, { delay: delay, reqId: reqId });
  };

  Engine.prototype._handleResponse = function (id, reqId) {
    var needed = this.neededIds();

    // 竞态防护 1：该区块已有更新的请求
    if (this.currentReq[id] !== reqId) {
      this.stats.staleDiscard++;
      this.log('stale', '丢弃过期响应：区块 ' + id + ' 的 req#' + reqId + ' 已被新请求取代');
      this.onChange();
      return;
    }
    // 竞态防护 2：角色已走远，区块不再需要 —— 结果不进入当前视图
    if (!needed[id]) {
      this.stats.staleDiscard++;
      this.states[id] = CHUNK_STATE.UNLOADED;
      this.log('stale', '丢弃过期响应：区块 ' + id + ' 的 req#' + reqId + ' 就绪时已不需要');
      this.onChange();
      return;
    }

    var data = JSON.parse(JSON.stringify(this.world.chunks[id]));
    this.staticCache[id] = data;
    this.states[id] = CHUNK_STATE.ACTIVE;
    this.stats.completed++;
    this.log('ok', '区块 ' + id + ' 加载完成（req#' + reqId + '），动态状态已按全局台账恢复');
    this.onChange();
  };

  Engine.prototype._unload = function (id, reason) {
    // 动态状态（开关、箱子位置）始终留在 registry，这里只移出静态视图数据
    delete this.staticCache[id];
    this.states[id] = CHUNK_STATE.UNLOADED;
    this.stats.unloaded++;
    this.log('unload', '卸载区块 ' + id + '（' + reason + '），实体改动保留在全局台账');
  };

  /* 取某区块当前应渲染的实体（从全局台账投影，保证同名物件互不干扰） */
  Engine.prototype.entitiesIn = function (id) {
    var self = this;
    return Object.keys(this.registry).map(function (uid) { return self.registry[uid]; })
      .filter(function (e) {
        if (e.quarantined) return false;
        if (e.kind === 'box' && e.uid === self.carriedUid) return false; // 搬着的箱子跟随角色
        var c = MapData.tileToChunk(e.x, e.y);
        return MapData.chunkId(c.cx, c.cy) === id;
      });
  };

  Engine.prototype.entityAt = function (tx, ty) {
    var found = null;
    Object.keys(this.registry).forEach(function (uid) {
      var e = this.registry[uid];
      if (!e.quarantined && e.x === tx && e.y === ty && !(e.kind === 'box' && e.uid === this.carriedUid)) found = e;
    }, this);
    return found;
  };

  Engine.prototype.move = function (dx, dy) {
    this.facingX = dx;
    this.facingY = dy;
    var nx = this.player.x + dx, ny = this.player.y + dy;
    if (!MapData.inWorld(nx, ny)) { this.log('warn', '地图边界，无法继续移动'); this.onChange(); return false; }

    var c = MapData.tileToChunk(nx, ny);
    var id = MapData.chunkId(c.cx, c.cy);
    var chunk = this.staticCache[id];
    if (!chunk) { this.log('warn', '区块 ' + id + ' 还在加载中，请稍候'); this.onChange(); return false; }
    if (isBlocking(chunk.grid[c.ly][c.lx])) { this.log('warn', '前方不可通行'); this.onChange(); return false; }

    var occupant = this.entityAt(nx, ny);
    if (occupant) { this.log('warn', '格子上有「' + occupant.name + '」，先挪开它'); this.onChange(); return false; }

    var oldChunk = this.player.chunkId;
    this.player.x = nx;
    this.player.y = ny;
    this.player.chunkId = id;

    if (this.carriedUid) {
      var box = this.registry[this.carriedUid];
      box.x = nx; box.y = ny;
      if (oldChunk !== id) {
        this.log('move', '「' + box.name + '」随角色跨过区块边界：' + oldChunk + ' → ' + id);
      }
    }

    if (oldChunk !== id) {
      this.log('move', '角色进入区块 ' + id);
      this.refreshNeeded('角色移动');
    } else {
      this.onChange();
    }
    return true;
  };

  /* 与面前一格交互：开关切换、箱子拿起/放下 */
  Engine.prototype.interact = function () {
    var front = this._frontTile();
    if (!front) return;

    if (this.carriedUid) {
      var occupant = this.entityAt(front.x, front.y);
      if (occupant) { this.log('warn', '面前有「' + occupant.name + '」，放不下箱子'); this.onChange(); return; }
      var c = MapData.tileToChunk(front.x, front.y);
      var chunk = this.staticCache[MapData.chunkId(c.cx, c.cy)];
      if (!chunk || isBlocking(chunk.grid[c.ly][c.lx])) { this.log('warn', '面前不可放置'); this.onChange(); return; }
      var box = this.registry[this.carriedUid];
      box.x = front.x; box.y = front.y;
      this.carriedUid = null;
      this.log('act', '放下「' + box.name + '」于区块 ' + MapData.chunkId(c.cx, c.cy) + ' (' + front.x + ',' + front.y + ')');
      this.onChange();
      return;
    }

    var e = this.entityAt(front.x, front.y);
    if (!e) { this.log('warn', '面前没有可互动的物件'); this.onChange(); return; }
    if (e.kind === 'switch') {
      e.on = !e.on;
      this.log('act', '切换「' + e.name + '」(' + e.uid + ') → ' + (e.on ? '开' : '关'));
    } else if (e.kind === 'box') {
      this.carriedUid = e.uid;
      this.log('act', '搬起「' + e.name + '」(' + e.uid + ')');
    }
    this.onChange();
  };

  Engine.prototype._frontTile = function () {
    var fx = this.player.x + (this.facingX || 0), fy = this.player.y + (this.facingY || 1);
    if (!this.facingX && !this.facingY) fy = this.player.y + 1;
    if (!MapData.inWorld(fx, fy)) return null;
    return { x: fx, y: fy };
  };

  /* 供演示脚本/测试直接操作开关 */
  Engine.prototype.toggleSwitch = function (uid) {
    var e = this.registry[uid];
    if (!e || e.kind !== 'switch') return false;
    e.on = !e.on;
    this.log('act', '切换「' + e.name + '」(' + e.uid + ') → ' + (e.on ? '开' : '关'));
    this.onChange();
    return true;
  };

  Engine.prototype.listEntities = function () {
    return Object.keys(this.registry).map(function (uid) {
      var e = this.registry[uid];
      var c = MapData.tileToChunk(e.x, e.y);
      return {
        uid: e.uid, name: e.name, kind: e.kind,
        chunk: MapData.chunkId(c.cx, c.cy), x: e.x, y: e.y,
        on: e.kind === 'switch' ? e.on : null,
        carried: e.uid === this.carriedUid,
        quarantined: !!e.quarantined
      };
    }, this);
  };

  /* ---------------- 存档 / 读档 ---------------- */

  Engine.prototype.save = function () {
    var self = this;
    var chunkVersions = {};
    Object.keys(this.world.chunks).forEach(function (id) {
      chunkVersions[id] = self.world.chunks[id].version;
    });
    return {
      saveVersion: SAVE_VERSION,
      mapVersion: this.world.mapVersion,
      chunkVersions: chunkVersions,
      player: { x: this.player.x, y: this.player.y },
      carriedUid: this.carriedUid,
      // 全局台账序列化：每个 UID 仅一条，跨界搬运后也不会出现两件
      entities: Object.keys(this.registry).map(function (uid) {
        var e = self.registry[uid];
        return { uid: e.uid, kind: e.kind, name: e.name, x: e.x, y: e.y, on: e.kind === 'switch' ? e.on : undefined };
      }),
      savedAt: new Date().toISOString()
    };
  };

  /*
   * 读档。返回报告：
   * { ok, restoredChunks:[], incompatibleChunks:[{id, saved, current}], quarantined:[...] }
   * 版本不符的区块：其内实体隔离不恢复，其他区块照常检查/恢复。
   */
  Engine.prototype.load = function (data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.entities)) {
      return { ok: false, error: '存档格式无法识别', restoredChunks: [], incompatibleChunks: [], quarantined: [] };
    }
    if (data.saveVersion !== SAVE_VERSION) {
      return { ok: false, error: '存档版本 ' + data.saveVersion + ' 与程序支持的 ' + SAVE_VERSION + ' 不一致', restoredChunks: [], incompatibleChunks: [], quarantined: [] };
    }

    var self = this;
    var incompatible = [];
    var savedVersions = data.chunkVersions || {};
    Object.keys(this.world.chunks).forEach(function (id) {
      var saved = savedVersions[id];
      var current = self.world.chunks[id].version;
      if (saved == null || saved !== current) {
        incompatible.push({ id: id, saved: saved, current: current });
      }
    });
    var badIds = {};
    incompatible.forEach(function (b) { badIds[b.id] = true; });

    // 重置台账为静态初始状态，再按存档覆盖
    this.registry = {};
    this._seedRegistry();
    this.quarantine = [];
    var restoredChunks = {};

    data.entities.forEach(function (se) {
      if (!self.registry[se.uid]) {
        // 当前地图已不存在的 UID：隔离并提示
        self.quarantine.push({ uid: se.uid, name: se.name, reason: '当前地图中不存在该实体' });
        return;
      }
      var c = MapData.tileToChunk(se.x, se.y);
      var ownerId = MapData.chunkId(c.cx, c.cy);
      if (badIds[ownerId]) {
        // 实体所在区块版本不符：回退到静态初始位置/状态，存档改动隔离
        var initial = self._staticEntity(se.uid);
        if (initial) {
          self.registry[se.uid].x = initial.x;
          self.registry[se.uid].y = initial.y;
          if (self.registry[se.uid].kind === 'switch') self.registry[se.uid].on = initial.on;
        }
        self.registry[se.uid].quarantined = true;
        self.quarantine.push({
          uid: se.uid, name: se.name,
          reason: '所在区块 ' + ownerId + ' 版本不符（存档 v' + savedVersions[ownerId] + ' / 当前 v' + self.world.chunks[ownerId].version + '）'
        });
        return;
      }
      var e = self.registry[se.uid];
      e.quarantined = false;
      e.x = se.x; e.y = se.y;
      if (e.kind === 'switch') e.on = !!se.on;
      restoredChunks[ownerId] = true;
    });

    // 角色恢复：落点所在区块若版本不符，则回到出生点
    var pc = MapData.tileToChunk(data.player ? data.player.x : 0, data.player ? data.player.y : 0);
    var playerChunk = MapData.chunkId(pc.cx, pc.cy);
    if (badIds[playerChunk] || !data.player || !MapData.inWorld(data.player.x, data.player.y)) {
      var ccx = Math.floor(this.world.worldW / 2), ccy = Math.floor(this.world.worldH / 2);
      this.player.x = ccx * MapData.TILES + 4;
      this.player.y = ccy * MapData.TILES + 3;
      this.log('warn', '读档：角色落点位于版本不符区块，已回到出生点');
    } else {
      this.player.x = data.player.x;
      this.player.y = data.player.y;
    }
    var pcNow = MapData.tileToChunk(this.player.x, this.player.y);
    this.player.chunkId = MapData.chunkId(pcNow.cx, pcNow.cy);

    // 搬着的箱子：若被隔离则不能继续搬
    this.carriedUid = data.carriedUid && this.registry[data.carriedUid] &&
      !this.registry[data.carriedUid].quarantined ? data.carriedUid : null;

    // 重新驱动加载视图（全部回到 unloaded 再按需要集合请求）
    this.states = {};
    this.staticCache = {};
    this.currentReq = {};
    this.refreshNeeded('读档');

    var report = {
      ok: true,
      restoredChunks: Object.keys(restoredChunks).sort(),
      incompatibleChunks: incompatible,
      quarantined: this.quarantine
    };
    this.log('load', '读档完成：恢复 ' + report.restoredChunks.length + ' 个区块，' + incompatible.length + ' 个区块版本不符');
    this.onChange();
    return report;
  };

  /* 把指定区块的地图版本号改高/还原，用于演示“存档版本与地图不一致” */
  Engine.prototype.bumpChunkVersion = function (id, version) {
    if (!this.world.chunks[id]) return false;
    var ch = this.world.chunks[id];
    if (version == null) {
      ch.version = ch._origVersion != null ? ch._origVersion : MapData.MAP_VERSION;
      ch._origVersion = null;
    } else {
      if (ch._origVersion == null) ch._origVersion = ch.version;
      ch.version = version;
    }
    this.log('warn', '区块 ' + id + ' 地图版本调整为 v' + ch.version);
    this.onChange();
    return true;
  };

  Engine.CHUNK_STATE = CHUNK_STATE;
  Engine.SAVE_VERSION = SAVE_VERSION;
  Engine.RADIUS = RADIUS;
  return Engine;
});
