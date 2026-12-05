/*
 * 固定节拍演示场景的确定性验证（Node 原生 assert，无依赖）
 * 运行：node test/scenario.test.js
 *
 * 它用虚拟时钟逐拍执行 js/demo.js 里的同一份 SCENARIO，
 * 断言需求 2/3/4/5 的关键不变量。
 */
'use strict';

const assert = require('assert');
const path = require('path');

const SCRIPTS = require(path.join(__dirname, '..', 'js', 'data.js'));
const TheaterEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
const TheaterDemo = require(path.join(__dirname, '..', 'js', 'demo.js'));

const { PrompterEngine, SwitchableClock } = TheaterEngine;
const { BeatDemoController, SCENARIO, LAST_BEAT } = TheaterDemo;

function buildHarness() {
  const clock = new SwitchableClock();
  clock.enterBeatMode(); // 单元测试默认使用确定性虚拟时钟；演示 reset 会再归零
  const engine = new PrompterEngine({
    scripts: SCRIPTS,
    clock,
    dwellMs: 3000,
    backgroundPolicy: 'pause'
  });
  const events = [];
  engine.on((e) => events.push(e));
  const notes = [];
  const uiCalls = [];
  const ui = {
    setFontSize(px, opts) { uiCalls.push(['font', px, opts && opts.silent]); },
    setSpacing(v, opts) { uiCalls.push(['space', v, opts && opts.silent]); },
    relayout(why) { uiCalls.push(['relayout', why]); },
    simulateVisibility(hidden) {
      uiCalls.push(['visibility', hidden]);
      engine.handleVisibility(hidden, 'test-sim');
    }
  };
  const demo = new BeatDemoController({
    engine,
    clock,
    ui,
    note: (title, detail) => notes.push({ title, detail }),
    onUpdate() {}
  });
  return { clock, engine, events, notes, uiCalls, demo };
}

function eventsAt(events, atMs, type) {
  return events.filter((e) => e.at === atMs && (!type || e.type === type));
}

function testScenarioBeatTimeline() {
  const h = buildHarness();
  const { engine, events, demo } = h;
  const key = (lineId) => engine.keyFor(0, lineId);
  const at = (ms, type) => eventsAt(events, ms, type);
  // 逐拍推进到指定节拍，保证每个中间状态都在当场断言
  const stepTo = (beat) => {
    while (demo.beat < beat) demo.step();
    assert.strictEqual(demo.beat, beat, `应能走到第 ${beat} 拍`);
  };

  demo.reset(); // 执行第 0 拍开场 setup
  assert.strictEqual(engine.currentKey, key('p1'));
  assert.strictEqual(engine.playing, true);
  assert.strictEqual(engine.deadline, 2000, '开场后第 2 拍触发');

  // --- 第 2 拍：p1 -> p2，新 deadline = t2 + 2s = 4000 ---
  stepTo(2);
  let ev = at(2000, 'advance');
  assert.strictEqual(ev.length, 1, '第2拍应有一次自动推进');
  assert.strictEqual(ev[0].toKey, key('p2'));
  assert.strictEqual(engine.currentKey, key('p2'));
  assert.strictEqual(engine.deadline, 4000);

  // --- 第 4 拍：p2 -> p3，deadline = 6000 ---
  stepTo(4);
  ev = at(4000, 'advance');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].toKey, key('p3'));
  assert.strictEqual(engine.currentKey, key('p3'));
  assert.strictEqual(engine.deadline, 6000);

  // --- 第 5 拍：暂停，剩余 1000ms ---
  stepTo(5);
  ev = at(5000, 'pause');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].reason, 'demo-script');
  assert.strictEqual(ev[0].remaining, 1000);
  assert.strictEqual(engine.playing, false);
  assert.strictEqual(engine.remaining, 1000);

  // --- 第 6 拍：暂停中手动回退 p3 -> p2；剩余重置为整段 2000 ---
  stepTo(6);
  ev = at(6000, 'manual');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].source, 'demo-back');
  assert.strictEqual(engine.currentKey, key('p2'));
  assert.strictEqual(engine.playing, false);
  assert.strictEqual(engine.remaining, 2000, '手动回退后应从实际当前句重新起算整段停留');

  // --- 第 7 拍：恢复，deadline = 7000 + 2000 = 9000（而不是旧计划 8000）---
  stepTo(7);
  ev = at(7000, 'play');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].reason, 'demo-resume');
  assert.strictEqual(engine.playing, true);
  assert.strictEqual(engine.deadline, 9000, '恢复后触发时刻必须基于回退后的实际位置与当前时钟');

  // --- 第 9 拍：重新读到 p2 后推进 p2 -> p3 ---
  stepTo(9);
  ev = at(9000, 'advance');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].toKey, key('p3'));
  assert.strictEqual(engine.currentKey, key('p3'));
  assert.strictEqual(engine.deadline, 11000);

  // --- 第 10 拍：标记 p4-p5 区间；当前仍是 p3，计时不变 ---
  stepTo(10);
  ev = at(10000, 'skip-change');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].action, 'add-range');
  assert.deepStrictEqual(ev[0].lineIds, ['p4', 'p5']);
  assert.ok(engine.skip.has(key('p4')) && engine.skip.has(key('p5')));
  assert.strictEqual(engine.skip.size, 2, '本轮只有这两个跳过标记');
  assert.strictEqual(engine.currentKey, key('p3'));
  assert.strictEqual(engine.deadline, 11000);

  // --- 第 11 拍：到点推进，越过 p4/p5 直达 p6 ---
  stepTo(11);
  ev = at(11000, 'advance');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].fromKey, key('p3'));
  assert.strictEqual(ev[0].toKey, key('p6'));
  assert.deepStrictEqual(ev[0].skippedOver, ['p4', 'p5']);
  assert.strictEqual(engine.currentKey, key('p6'));
  assert.strictEqual(engine.deadline, 13000);

  // --- 第 12 拍：暂停 + 手动跳到区间内 p4（暂停态不自动改位）---
  stepTo(12);
  const pause12 = at(12000, 'pause');
  const manual12 = at(12000, 'manual');
  assert.strictEqual(pause12.length, 1);
  assert.strictEqual(pause12[0].remaining, 1000);
  assert.strictEqual(manual12.length, 1);
  assert.strictEqual(manual12[0].source, 'jump');
  assert.strictEqual(engine.currentKey, key('p4'));
  assert.strictEqual(engine.playing, false);
  assert.strictEqual(engine.remaining, 2000);

  // --- 第 13 拍：恢复时发现当前在跳过范围内 -> skip-resolve 到 p6 ---
  stepTo(13);
  ev = at(13000, 'skip-resolve');
  assert.strictEqual(ev.length, 1, '必须触发区间内顺序定位事件');
  assert.strictEqual(ev[0].toQueueIndex, 5, 'p6 在过滤队列中是第 6 句（索引5）');
  assert.deepStrictEqual(ev[0].skippedRange, ['p4', 'p5']);
  assert.strictEqual(engine.currentKey, key('p6'));
  assert.strictEqual(engine.playing, true);
  assert.strictEqual(engine.deadline, 15000);

  // --- 第 14 拍：缩放钩子被调用，当前句与计时都不变 ---
  stepTo(14);
  assert.ok(h.uiCalls.some((c) => c[0] === 'font' && c[1] === 34), '应把字号调到 34px');
  assert.ok(h.uiCalls.some((c) => c[0] === 'space' && c[1] === 2.1), '应把间距调到 2.1');
  assert.ok(h.uiCalls.some((c) => c[0] === 'relayout'), '缩放后应触发重新锚定');
  assert.strictEqual(engine.currentKey, key('p6'), '缩放不得改变当前句');
  assert.strictEqual(engine.deadline, 15000, '缩放不得影响计时');

  // --- 第 15 拍：p6 -> p7 ---
  stepTo(15);
  ev = at(15000, 'advance');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].toKey, key('p7'));
  assert.strictEqual(engine.currentKey, key('p7'));
  assert.strictEqual(engine.deadline, 17000);

  // --- 第 16 拍：模拟切后台（pause 策略），剩余 1000 ---
  stepTo(16);
  ev = at(16000, 'pause');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].reason, 'background-hidden');
  assert.strictEqual(ev[0].remaining, 1000);
  assert.strictEqual(engine._backgroundPaused, true);
  assert.strictEqual(engine.playing, false);

  // --- 第 18 拍：回前台自动恢复，沿用剩余 1000 -> deadline 19000 ---
  stepTo(18);
  const vis18 = at(18000, 'visibility');
  const play18 = at(18000, 'play');
  assert.strictEqual(vis18.length, 1);
  assert.strictEqual(vis18[0].hidden, false);
  assert.strictEqual(play18.length, 1);
  assert.strictEqual(play18[0].reason, 'background-return');
  assert.strictEqual(engine._backgroundPaused, false);
  assert.strictEqual(engine.playing, true);
  assert.strictEqual(engine.deadline, 19000, '暂停期间虚拟时间流逝不消耗剩余值');

  // --- 第 19 拍：p7 -> p8（最后一句）---
  stepTo(19);
  ev = at(19000, 'advance');
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].toKey, key('p8'));
  assert.strictEqual(engine.currentKey, key('p8'));
  assert.strictEqual(engine.deadline, 21000);

  // --- 第 20 拍：收尾批注；虚拟时钟停在 20s，尚未到 p8 的触发点 21s ---
  stepTo(20);
  assert.ok(demo.finished, '演示应在第 20 拍结束');
  assert.ok(h.notes.some((n) => /演示结束/.test(n.title)));
  assert.strictEqual(engine.currentKey, key('p8'));
  assert.strictEqual(engine.playing, true, '演示结束时引擎仍停在最后一句的等待态');

  // --- 原剧本顺序与内容未被跳过逻辑修改 ---
  assert.deepStrictEqual(SCRIPTS[0].lines.map((l) => l.id),
    ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8']);
  assert.strictEqual(SCRIPTS[0].lines[3].text, '我把那句话写在车票背面，字被雨水晕开了。');
}

function testRoleFilterQueue() {
  const h = buildHarness();
  const { engine, clock } = h;
  engine.setDwell(2000);
  engine.setRoleFilter('lin');
  const q = engine.visibleLines();
  assert.deepStrictEqual(q.map((l) => l.id), ['p1', 'p3', 'p5', 'p8']);
  assert.strictEqual(engine.status().queueLength, 4);

  // 过滤后当前句 p1 仍在队列；播放并走过一个停留节拍，推进只在角色队列内进行
  engine.resetToFirst();
  engine.play('test');
  clock.advance(2000);
  engine.tick();
  assert.strictEqual(engine.currentKey, engine.keyFor(0, 'p3'), '林晚队列下一句应为 p3');
}

function testManualTakeoverRearmsFromActualPosition() {
  const h = buildHarness();
  const { engine, clock } = h;
  engine.setDwell(2000);
  engine.resetToFirst();
  engine.play('test');
  clock.advance(500); // 已经走了 0.5s
  engine.goToKey(engine.keyFor(0, 'p3'), 'click');
  assert.strictEqual(engine.deadline, 2500, '手动接管后从实际位置重新计满 2s');

  // 暂停 -> 保留剩余 -> 暂停期间时间流逝 -> 恢复沿用剩余
  clock.advance(800); // t=1300，deadline 2500，剩 1200
  engine.pause('test');
  assert.strictEqual(engine.remaining, 1200);
  clock.advance(5000); // 暂停中过了 5s
  engine.play('test');
  assert.strictEqual(engine.deadline, 1300 + 5000 + 1200, '恢复时刻 = 当前时钟 + 保留剩余');
}

function testContinuePolicyCatchesUp() {
  const h = buildHarness();
  const { engine, clock } = h;
  engine.setBackgroundPolicy('continue');
  engine.setDwell(2000);
  engine.resetToFirst();
  engine.play('test'); // deadline 2000
  clock.advance(3000); // 后台式延迟：已超过触发点
  engine.handleVisibility(true, 'test');
  assert.strictEqual(engine.playing, true, '连续策略下隐藏不暂停');
  engine.handleVisibility(false, 'test');
  assert.strictEqual(engine.currentKey, engine.keyFor(0, 'p2'), '回前台 tick 补一次推进');
  assert.strictEqual(engine.deadline, 5000, '新触发从补推进的实际时刻起算，不爆发连跳');
}

function testMarkCurrentAsSkipResolvesImmediately() {
  const h = buildHarness();
  const { engine } = h;
  engine.setDwell(2000);
  engine.resetToFirst();
  engine.play('test');
  // 当前 p1 与下一句 p2 被框进区间
  engine.markRange(engine.keyFor(0, 'p1'), engine.keyFor(0, 'p2'));
  assert.strictEqual(engine.currentKey, engine.keyFor(0, 'p3'),
    '播放中把当前句标进跳过区间，应立即顺序定位到 p3');
  const last = h.events[h.events.length - 1];
  assert.strictEqual(last.type, 'skip-resolve');
}

function testSkipDoesNotMutateOrderAndClearWorks() {
  const h = buildHarness();
  const { engine } = h;
  engine.markRange(engine.keyFor(0, 'p4'), engine.keyFor(0, 'p6'));
  assert.strictEqual(engine.script.lines.length, 8);
  engine.clearSkips('all');
  assert.strictEqual(engine.skip.size, 0);
}

function testScenarioDefinitionIntegrity() {
  assert.ok(SCENARIO.length >= 10, '演示脚本应覆盖足够多步骤');
  const beats = SCENARIO.map((s) => s.beat);
  assert.deepStrictEqual(beats, beats.sort((a, b) => a - b), '节拍必须单调递增');
  assert.strictEqual(SCENARIO[0].beat, 0);
  assert.strictEqual(LAST_BEAT, beats[beats.length - 1]);
  SCENARIO.forEach((s) => assert.strictEqual(typeof s.run, 'function', `步骤 ${s.key} 需要 run`));
}

const tests = [
  ['演示节拍时间线（回退/跳过/区间定位/缩放/后台）', testScenarioBeatTimeline],
  ['角色过滤队列', testRoleFilterQueue],
  ['手动接管从实际位置重算', testManualTakeoverRearmsFromActualPosition],
  ['连续后台策略回前台补推进', testContinuePolicyCatchesUp],
  ['当前句被标记跳过立即定位', testMarkCurrentAsSkipResolvesImmediately],
  ['跳过不改顺序且可清空', testSkipDoesNotMutateOrderAndClearWorks],
  ['演示脚本定义完整性', testScenarioDefinitionIntegrity]
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (err) {
    failed += 1;
    console.error('  ✗ ' + name);
    console.error('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 10).join('\n    ') : err));
  }
}
if (failed) {
  console.error(`\n${failed} 个测试失败`);
  process.exit(1);
}
console.log(`\n全部 ${tests.length} 组测试通过`);
