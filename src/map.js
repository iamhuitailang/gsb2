/*
 * 本机地图数据生成（无游戏服务器、无网络请求）。
 * 世界由 WORLD_W × WORLD_H 个可独立“加载”的小区块拼成，
 * 每个区块是 TILES × TILES 的瓦片网格。
 * 数据在浏览器里由本文件即时生成，在 Node 测试里同样可直接 require。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MapData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TILES = 8;          // 每个区块每边的瓦片数
  var WORLD_W = 5;        // 区块列数
  var WORLD_H = 5;        // 区块行数
  var MAP_VERSION = 2;    // 当前地图版本（读档时逐区块比对）

  var TILE = { GRASS: 0, ROAD: 1, WALL: 2, WATER: 3 };

  function tileToChunk(tx, ty) {
    return {
      cx: Math.floor(tx / TILES),
      cy: Math.floor(ty / TILES),
      lx: ((tx % TILES) + TILES) % TILES,
      ly: ((ty % TILES) + TILES) % TILES
    };
  }

  function chunkId(cx, cy) { return cx + ',' + cy; }

  function inWorld(tx, ty) {
    return tx >= 0 && ty >= 0 && tx < WORLD_W * TILES && ty < WORLD_H * TILES;
  }

  /* 可确定性复现的伪随机数（保证每次打开都是同一张地图） */
  function makeRng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /*
   * 生成一个区块的静态数据。
   * 中间区块 (2,2) 是十字路口样例：横向、纵向各一条路穿过。
   * 其余区块按确定性随机生成草地/水塘/围墙。
   */
  function generateChunk(cx, cy) {
    var rng = makeRng(0x9e3779b9 ^ ((cx * 73856093) ^ (cy * 19349663)));
    var grid = [];
    for (var ly = 0; ly < TILES; ly++) {
      var row = [];
      for (var lx = 0; lx < TILES; lx++) {
        var t = TILE.GRASS;
        var r = rng();
        if (r < 0.08) t = TILE.WATER;
        else if (r < 0.16) t = TILE.WALL;
        row.push(t);
      }
      grid.push(row);
    }

    var hRoad = cy === 2;                 // 横穿中间一行的路
    var vRoad = cx === 2;                 // 纵穿中间一列的路
    for (var y = 0; y < TILES; y++) {
      for (var x = 0; x < TILES; x++) {
        if ((hRoad && y === 3) || (vRoad && x === 4)) grid[y][x] = TILE.ROAD;
      }
    }

    // 每个区块放同名的“主开关”和两个同名“补给箱”，UID 全局唯一。
    // 同名是为了验证：改动只按 UID 生效，绝不会误伤相邻区块的同名物件。
    // 坐标统一使用世界坐标（区块原点 + 本地格），引擎全程按世界坐标处理。
    var ox = cx * TILES, oy = cy * TILES;
    var switchUid = 'sw-' + chunkId(cx, cy);
    var entities = [
      { kind: 'switch', uid: switchUid, name: '主开关', x: ox + 1, y: oy + 1, on: false },
      { kind: 'box', uid: 'box-' + chunkId(cx, cy) + '-a', name: '补给箱', x: ox + 5, y: oy + 1 },
      { kind: 'box', uid: 'box-' + chunkId(cx, cy) + '-b', name: '补给箱', x: ox + 6, y: oy + 6 }
    ];

    // 保证实体初始位置可站立（网格仍按本地坐标索引）
    entities.forEach(function (e) { grid[e.y - oy][e.x - ox] = TILE.GRASS; });

    return {
      id: chunkId(cx, cy),
      cx: cx,
      cy: cy,
      version: MAP_VERSION,
      grid: grid,
      entities: entities
    };
  }

  /* 生成整张世界的静态数据（仅在需要时按区块取用） */
  function generateWorld() {
    var chunks = {};
    for (var cy = 0; cy < WORLD_H; cy++) {
      for (var cx = 0; cx < WORLD_W; cx++) {
        var c = generateChunk(cx, cy);
        chunks[c.id] = c;
      }
    }
    return {
      tiles: TILES,
      worldW: WORLD_W,
      worldH: WORLD_H,
      mapVersion: MAP_VERSION,
      chunks: chunks
    };
  }

  return {
    TILES: TILES,
    WORLD_W: WORLD_W,
    WORLD_H: WORLD_H,
    MAP_VERSION: MAP_VERSION,
    TILE: TILE,
    tileToChunk: tileToChunk,
    chunkId: chunkId,
    inWorld: inWorld,
    generateChunk: generateChunk,
    generateWorld: generateWorld
  };
});
