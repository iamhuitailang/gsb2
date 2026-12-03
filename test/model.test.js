/* Node 端逻辑验证：node test/model.test.js */
const assert = require('assert');
const { createModel, buildScenario, buildCrossScenario, verify } = require('../js/model.js');

let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}

function play(model, steps) {
  for (const s of steps) model.handle(s.ev);
}

console.log('要求5：内置脚本（捏纸平移20 → 拖点10 → 先松捏纸手）');
test('正常收尾：参考点纸上位移恰为 10，画纸回弹到 0', () => {
  const m = createModel();
  play(m, buildScenario('normal'));
  const r = verify(m, 'normal');
  assert.ok(r.pass, r.message);
  assert.strictEqual(r.actual, 10);
  assert.strictEqual(m.paper.tx, 0, '画纸应已回弹');
  assert.strictEqual(m.refs[0].sx, 10);
  assert.strictEqual(m.fingers.size, 0);
});

test('取消变体：最后一笔换成取消，位移恢复成 0', () => {
  const m = createModel();
  play(m, buildScenario('cancel'));
  const r = verify(m, 'cancel');
  assert.ok(r.pass, r.message);
  assert.strictEqual(r.actual, 0);
  assert.strictEqual(m.refs[0].x, m.refs[0].ox);
});

test('先松捏纸手（另一指仍在）：画纸回弹但参考点的 10 不受影响', () => {
  const m = createModel();
  play(m, buildScenario('normal'));
  // 回弹后参考点屏幕位置按定格映射重算，纸面坐标保持 10
  const [sx] = m.toScreen(m.refs[0].x, m.refs[0].y);
  const [sx0] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
  assert.strictEqual(Math.round(sx - sx0), 10);
});

console.log('\n要求1/4：两指身份与交叉');
test('两指快速交叉移动，角色始终按 id 不互换', () => {
  const m = createModel();
  play(m, buildCrossScenario('cross'));
  for (const e of m.log) {
    if (e.id === 'F1') assert.strictEqual(e.role, 'paper', `F1 在 #${e.tick} 角色变为 ${e.role}`);
    if (e.id === 'F2') assert.strictEqual(e.role, 'ref', `F2 在 #${e.tick} 角色变为 ${e.role}`);
  }
});

test('空闲手指拖进其他区域，角色保持空闲', () => {
  const m = createModel();
  const [gx, gy] = m.toScreen(8, 150);
  const [rx, ry] = m.toScreen(m.refs[1].ox, m.refs[1].oy);
  m.handle({ type: 'down', id: 'F1', x: 400, y: 40 });       // 空白起手
  m.handle({ type: 'move', id: 'F1', x: gx, y: gy });          // 拖进纸边
  m.handle({ type: 'move', id: 'F1', x: rx, y: ry });          // 拖过参考点
  assert.strictEqual(m.fingers.get('F1').role, 'idle');
  assert.strictEqual(m.paperFinger, null);
  assert.strictEqual(m.activeRef, null);
});

console.log('\n要求2：起手区域决定角色');
test('纸边起手＝捏纸；参考点起手＝拖点；先后顺序可任意', () => {
  const m = createModel();
  const [rx, ry] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
  m.handle({ type: 'down', id: 'F1', x: rx, y: ry });          // 先拖参考点
  assert.strictEqual(m.fingers.get('F1').role, 'ref');
  const [gx, gy] = m.toScreen(8, 150);
  m.handle({ type: 'down', id: 'F2', x: gx, y: gy });          // 再捏纸
  assert.strictEqual(m.fingers.get('F2').role, 'paper');
});

console.log('\n要求3：第二指在第一指移动后落下，按当前视图定位');
test('画纸平移后落下第二指，仍准确命中随纸移动后的参考点', () => {
  const m = createModel();
  const [gx, gy] = m.toScreen(8, 150);
  m.handle({ type: 'down', id: 'F1', x: gx, y: gy });
  m.handle({ type: 'move', id: 'F1', x: gx + 30, y: gy + 12 });
  // 用当前视图（已平移）算出 R2 的屏幕位置再落下
  const [rx, ry] = m.toScreen(m.refs[1].ox, m.refs[1].oy);
  m.handle({ type: 'down', id: 'F2', x: rx, y: ry });
  assert.strictEqual(m.fingers.get('F2').role, 'ref');
  assert.strictEqual(m.activeRef.refId, 'R2');
});

test('系统取消只回退当前手势，先前已确认的平移保留', () => {
  const m = createModel();
  const [gx, gy] = m.toScreen(8, 150);
  // 第一次：平移 15 并单独松手确认
  m.handle({ type: 'down', id: 'F1', x: gx, y: gy });
  m.handle({ type: 'move', id: 'F1', x: gx + 15, y: gy });
  m.handle({ type: 'up', id: 'F1', x: gx + 15, y: gy });
  assert.strictEqual(m.paper.committed.tx, 15);
  // 第二次：再拖 8 后被系统取消
  m.handle({ type: 'down', id: 'F1', x: gx + 15, y: gy });
  m.handle({ type: 'move', id: 'F1', x: gx + 23, y: gy });
  m.handle({ type: 'cancel', id: 'F1', x: gx + 23, y: gy });
  assert.strictEqual(m.paper.tx, 15, '取消应回到确认位置 15');
  assert.strictEqual(m.paper.committed.tx, 15);
});

console.log('\n要求4：缩放后继续拖 / 页面外松开');
test('放大 2 倍后拖参考点，屏幕 20px 对应纸面位移 10', () => {
  const m = createModel();
  m.zoomAt(2, m.board.w / 2, m.board.h / 2);
  const [rx, ry] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
  m.handle({ type: 'down', id: 'F1', x: rx, y: ry });
  m.handle({ type: 'move', id: 'F1', x: rx + 20, y: ry });
  m.handle({ type: 'up', id: 'F1', x: -50, y: 999 });  // 页面外坐标松开也算结束
  assert.strictEqual(Math.round(m.refs[0].sx), 10);
  assert.strictEqual(m.fingers.size, 0);
});

test('缩放期间拖动参考点时再回弹画纸，纸面位移仍只由拖动决定', () => {
  const m = createModel();
  m.zoomAt(2, m.board.w / 2, m.board.h / 2);
  const [gx, gy] = m.toScreen(8, 150);
  m.handle({ type: 'down', id: 'F1', x: gx, y: gy });             // 捏纸
  const [rx, ry] = m.toScreen(m.refs[0].ox, m.refs[0].oy);
  m.handle({ type: 'down', id: 'F2', x: rx, y: ry });             // 拖点
  m.handle({ type: 'move', id: 'F2', x: rx + 20, y: ry });        // 纸面 +10
  m.handle({ type: 'move', id: 'F1', x: gx + 40, y: gy });        // 画纸被额外拖走
  m.handle({ type: 'up', id: 'F1', x: gx + 40, y: gy });          // 先松纸 → 回弹
  assert.strictEqual(Math.round(m.refs[0].sx), 10);
  m.handle({ type: 'up', id: 'F2', x: rx + 20, y: ry });
  assert.strictEqual(Math.round(m.refs[0].sx), 10);
});

console.log('\n坐标变换往返一致性');
test('toScreen / toPaper 互逆（含平移缩放）', () => {
  const m = createModel();
  m.zoomAt(1.5, 300, 200);
  for (const [px, py] of [[0, 0], [123, 45], [420, 300]]) {
    const [sx, sy] = m.toScreen(px, py);
    const [bx, by] = m.toPaper(sx, sy);
    assert.ok(Math.abs(bx - px) < 1e-9 && Math.abs(by - py) < 1e-9);
  }
});

test('身份不明的事件被忽略，不会污染状态', () => {
  const m = createModel();
  m.handle({ type: 'move', id: 'X9', x: 1, y: 1 });
  m.handle({ type: 'up', id: 'X9', x: 1, y: 1 });
  assert.strictEqual(m.fingers.size, 0);
});

console.log(`\n${passed} 项全部通过`);
