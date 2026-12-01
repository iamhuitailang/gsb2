/*
 * 核心场景测试：node --test tests/engine.test.js
 * 用假时钟代替 setTimeout，精确控制“先请求的区块更晚就绪”等时序。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const MapData = require('../src/map.js');
const Engine = require('../src/engine.js');

/* 假时钟：scheduler 把回调挂到时钟上，测试手动推进时间 */
function makeClock() {
  const timers = [];
  let now = 0;
  return {
    schedule(fn, opts) {
      const t = { at: now + ((opts && opts.delay) || 0), fn, reqId: opts && opts.reqId };
      timers.push(t);
      return t;
    },
    flushAll() {
      let guard = 0;
      while (timers.length && guard++ < 10000) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        now = next.at;
        next.fn();
      }
    },
    pending() { return timers.length; }
  };
}

function makeEngine(opts) {
  const clock = makeClock();
  const world = MapData.generateWorld();
  const engine = new Engine(world, Object.assign({
    scheduler: (fn, o) => clock.schedule(fn, o),
    baseDelay: 100,
    onLog: () => {},
    onChange: () => {}
  }, opts || {}));
  return { clock, world, engine };
}

const settle = clock => clock.flushAll();
const chunkOf = (x, y) => {
  const t = MapData.tileToChunk(x, y);
  return MapData.chunkId(t.cx, t.cy);
};

/* 需求 1+2：跨界往返后，开关状态保留；相邻区块同名物件不被误改 */
test('开关改动在区块卸载/重加载后保留，且同名开关互不影响', () => {
  const { clock, engine } = makeEngine();
  settle(clock);

  const home = '2,2';
  assert.equal(engine.registry['sw-2,2'].on, false);
  engine.toggleSwitch('sw-2,2');
  assert.equal(engine.registry['sw-2,2'].on, true);
  assert.equal(engine.registry['sw-3,2'].on, false, '相邻区块同名开关不应被动到');

  // 向东走到 4,2：2,2 离开半径 1，被卸载
  for (let i = 0; i < 16; i++) { engine.move(1, 0); settle(clock); }
  assert.equal(engine.player.chunkId, '4,2');
  assert.equal(engine.getState(home), 'unloaded', '旧区块应已卸载');
  assert.equal(engine.registry['sw-2,2'].on, true, '卸载后台账中的开关状态仍保留');

  // 走回 2,2，区块重新加载
  for (let i = 0; i < 16; i++) { engine.move(-1, 0); settle(clock); }
  settle(clock);
  assert.equal(engine.player.chunkId, home);
  assert.equal(engine.getState(home), 'active');
  assert.equal(engine.registry['sw-2,2'].on, true, '重加载后开关仍是开');
  assert.equal(engine.registry['sw-3,2'].on, false, '相邻区块同名开关始终未被误改');
});

/* 需求 3：先请求的区块更晚就绪，且角色已不需要时，迟到结果必须丢弃 */
test('乱序加载：迟到且不再需要的响应被丢弃，只有仍需要的结果进入视图', () => {
  const logs = [];
  const { clock, engine } = makeEngine({ scramble: true, onLog: e => logs.push(e) });
  settle(clock);
  const startStale = engine.stats.staleDiscard;

  // 不推进时钟：快速向东跨过一个区块再立刻折返，期间发出的请求全部 pending
  for (let i = 0; i < 8; i++) engine.move(1, 0);
  for (let i = 0; i < 8; i++) engine.move(-1, 0);
  assert.equal(engine.player.chunkId, '2,2', '角色快速折返回到原区块');
  assert.ok(clock.pending() > 0, '折返过程中应有未就绪的加载请求');

  // 所有延迟响应此时才陆续就绪（乱序模式保证先请求的更晚回来）
  settle(clock);

  const needed = engine.neededIds();
  engine.activeChunks().forEach(id => assert.ok(needed[id], '活跃区块 ' + id + ' 必须在需要集合内'));
  assert.ok(engine.stats.staleDiscard > startStale, '应有迟到响应被丢弃');
  assert.ok(logs.some(l => l.level === 'stale'), '日志中应能看到丢弃记录');
  assert.deepEqual(engine.loadingChunks(), [], '时钟推进完后不应残留 loading 区块');
});

/* 需求 3 补充：请求被更新的请求取代时，旧 reqId 的响应也丢弃 */
test('同一区块旧请求被新请求取代，旧响应丢弃且不重复激活', () => {
  const { clock, engine } = makeEngine({ scramble: true });
  settle(clock);

  for (let i = 0; i < 8; i++) engine.move(1, 0);
  for (let i = 0; i < 8; i++) engine.move(-1, 0);
  settle(clock);

  const needed = engine.neededIds();
  assert.deepEqual(engine.activeChunks().sort(), Object.keys(needed).sort());
});

/* 需求 4：物件搬到相邻区块，旧区块先卸载、新区块后卸载，读档只有一件且位置正确 */
test('跨界搬运后依次卸载两个区块，读档只有一件且位置在新区块', () => {
  const unloadOrder = [];
  const { clock, engine } = makeEngine({
    onLog: e => {
      if (e.level === 'unload') unloadOrder.push(e.msg.match(/区块 ([\d,]+)/)[1]);
    }
  });
  settle(clock);

  // 先走到偏西的区块 1,2，搬起那里的箱子
  for (let i = 0; i < 8; i++) { engine.move(-1, 0); settle(clock); }
  assert.equal(engine.player.chunkId, '1,2');
  const boxUid = 'box-1,2-a';
  engine.carriedUid = boxUid;

  // 向东跨过边界进入相邻区块 2,2，在面前一格放下
  for (let i = 0; i < 8; i++) { engine.move(1, 0); settle(clock); }
  assert.equal(engine.player.chunkId, '2,2');
  engine.facingX = 0; engine.facingY = 1;
  engine.interact();
  const box = engine.registry[boxUid];
  assert.equal(chunkOf(box.x, box.y), '2,2', '箱子已在相邻区块 2,2');

  // 继续向东远离：进入 3,2 时旧区块 1,2 先卸载，进入 4,2 时新区块 2,2 再卸载
  for (let i = 0; i < 16; i++) { engine.move(1, 0); settle(clock); }
  assert.equal(engine.player.chunkId, '4,2');
  assert.equal(engine.getState('1,2'), 'unloaded', '旧区块已卸载');
  assert.equal(engine.getState('2,2'), 'unloaded', '新区块随后也卸载');
  assert.ok(unloadOrder.indexOf('1,2') < unloadOrder.indexOf('2,2'),
    '卸载顺序必须是旧区块 1,2 先、新区块 2,2 后：实际 ' + unloadOrder.join(' → '));

  const save = engine.save();
  const records = save.entities.filter(e => e.uid === boxUid);
  assert.equal(records.length, 1, '存档中该箱子只能有一条记录');
  assert.equal(chunkOf(records[0].x, records[0].y), '2,2', '存档位置在新区块');

  const report = engine.load(JSON.parse(JSON.stringify(save)));
  settle(clock);
  assert.equal(report.ok, true);
  const restored = engine.listEntities().filter(e => e.uid === boxUid);
  assert.equal(restored.length, 1, '读档后世界上只有一件该箱子');
  assert.equal(restored[0].chunk, '2,2', '读档后位置正确');
});

/* 需求 5：存档版本与地图不一致时，指出具体区块，其他区块仍恢复 */
test('读档：区块版本不符被点名隔离，其他区块照常恢复', () => {
  const { clock, engine } = makeEngine();
  settle(clock);

  engine.toggleSwitch('sw-2,2');
  engine.toggleSwitch('sw-1,2');
  const save = engine.save();

  // 地图更新：区块 1,2 升到 v3，与存档中的 v2 不一致
  engine.bumpChunkVersion('1,2', 3);

  const report = engine.load(JSON.parse(JSON.stringify(save)));
  settle(clock);
  assert.equal(report.ok, true);
  const bad = report.incompatibleChunks.find(b => b.id === '1,2');
  assert.ok(bad, '报告必须点名 1,2 区块');
  assert.equal(bad.saved, 2);
  assert.equal(bad.current, 3);

  assert.equal(engine.registry['sw-2,2'].on, true, '兼容区块的开关照常恢复');
  assert.equal(engine.registry['sw-1,2'].on, false, '版本不符区块的改动被隔离，回退初始状态');
  assert.ok(report.quarantined.some(q => q.uid === 'sw-1,2'), '隔离清单中列出该开关及原因');

  const tampered = JSON.parse(JSON.stringify(save));
  tampered.saveVersion = '9.9.9';
  assert.equal(engine.load(tampered).ok, false, '存档整体版本不对时直接拒绝');
});

/* 需求 2 强化：每个区块都有同名“补给箱”，搬运一个绝不影响其他同名物件 */
test('同名补给箱按 UID 区分，搬走一个其余同名物件位置不变', () => {
  const { clock, engine } = makeEngine();
  settle(clock);

  const before = engine.listEntities()
    .filter(e => e.name === '补给箱')
    .map(e => [e.uid, e.x, e.y]);
  assert.equal(before.length, 50, '5x5 区块每区两个同名补给箱，共 50 件');

  const uid = 'box-2,2-b';
  const oldY = engine.registry[uid].y;
  engine.carriedUid = uid;
  engine.move(0, -1); settle(clock);
  engine.facingX = 0; engine.facingY = 1;
  engine.interact();

  const after = engine.listEntities();
  const moved = after.find(e => e.uid === uid);
  assert.notEqual(moved.y, oldY, '被搬的箱子位置已改变');
  before.filter(([u]) => u !== uid).forEach(([u, x, y]) => {
    const cur = after.find(e => e.uid === u);
    assert.equal(cur.x, x, u + ' x 不变');
    assert.equal(cur.y, y, u + ' y 不变');
  });
  assert.equal(after.filter(e => e.name === '补给箱').length, 50, '总数仍是 50，没有复制或丢失');
});
