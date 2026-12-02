'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../solver.js');

const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps,
  `expected ${a} ≈ ${b} (±${eps})`);

test('题目第5条：宽1+宽2底孔相通加9 → 水面各3格、体积3/6', () => {
  const cfg = T.acceptanceConfig();
  let vol = T.emptyVolumes(cfg);

  const r1 = T.addWater(cfg, vol, 0, 9);
  vol = r1.vol;
  const lv = T.levelsOf(cfg, vol);

  approx(lv[0], 3);
  approx(lv[1], 3);
  approx(vol[0], 3);
  approx(vol[1], 6);
  assert.equal(r1.report.conserved, true);

  // 转移台账：隔板①底孔，1室 → 2室，净 6
  const f = r1.report.flows.find((x) => x.edge === 0);
  assert.ok(f, '应有隔板0的净转移记录');
  assert.equal(f.dir, 1);
  approx(f.amount, 6);
});

test('题目第5条后半：关闭底孔后从窄室取1 → 窄2格、宽仍3格', () => {
  const cfg = T.acceptanceConfig();
  let vol = T.emptyVolumes(cfg);
  vol = T.addWater(cfg, vol, 0, 9).vol;

  const closed = T.cloneConfig(cfg);
  closed.edges[0].kind = 'wall';
  const rc = T.reconfigure(closed, vol, closed);
  vol = rc.vol;
  approx(vol[0], 3);
  approx(vol[1], 6);
  assert.equal(rc.report.flows.length, 0, '关隔板本身不应产生跨口转移');

  const rr = T.removeWater(closed, vol, 0, 1);
  vol = rr.vol;
  const lv = T.levelsOf(closed, vol);
  approx(lv[0], 2);
  approx(lv[1], 3);
  approx(vol[0], 2);
  approx(vol[1], 6);
  assert.equal(rr.report.conserved, true);
});

test('需求3：关孔留存水量，重开后按 2+6=8 重新等高到 8/3，宽→窄补 2/3', () => {
  const cfg = T.acceptanceConfig();
  let vol = T.addWater(cfg, T.emptyVolumes(cfg), 0, 9).vol;
  const closed = T.cloneConfig(cfg);
  closed.edges[0].kind = 'wall';
  vol = T.reconfigure(closed, vol, closed).vol;
  vol = T.removeWater(closed, vol, 0, 1).vol;
  approx(vol[0], 2);
  approx(vol[1], 6);

  const reopened = T.cloneConfig(closed);
  reopened.edges[0].kind = 'hole';
  const r = T.reconfigure(reopened, vol, reopened);
  const lv = T.levelsOf(reopened, r.vol);
  approx(lv[0], 8 / 3);
  approx(lv[1], 8 / 3);
  const f = r.report.flows[0];
  assert.equal(f.dir, -1, '水应从宽室（2室）流向窄室（1室）');
  approx(f.amount, 2 / 3);
  assert.equal(r.report.conserved, true);
});

test('底孔串联按宽度加权：宽[1,2,1] 从末室加12 → 全高3，体积3/6/3', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 10 }, { w: 2, hmax: 10 }, { w: 1, hmax: 10 }],
    edges: [{ kind: 'hole' }, { kind: 'hole' }],
  };
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 2, 12);
  const lv = T.levelsOf(cfg, r.vol);
  lv.forEach((h) => approx(h, 3));
  approx(r.vol[0], 3);
  approx(r.vol[1], 6);
  approx(r.vol[2], 3);
});

test('溢流规则：加水量不足使两侧越过堰线等高时，原室停在堰线、邻室低于堰线', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 10 }, { w: 2, hmax: 10 }],
    edges: [{ kind: 'overflow', crest: 2 }],
  };
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 0, 3);
  const lv = T.levelsOf(cfg, r.vol);
  approx(lv[0], 2);        // 原室恰好停在溢流线
  approx(lv[1], 0.5);      // 邻室得到 1，水面 1/2
  approx(r.vol[0], 2);
  approx(r.vol[1], 1);
  approx(r.report.overflowTotal, 1); // 溢出总量可核对
  const f = r.report.flows[0];
  assert.equal(f.edge, 0);
  assert.equal(f.dir, 1);
  approx(f.amount, 1);
  assert.equal(r.report.conserved, true);
});

test('溢流规则：总水量足够时两侧在堰线以上拉平', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 10 }, { w: 1, hmax: 10 }],
    edges: [{ kind: 'overflow', crest: 2 }],
  };
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 0, 5);
  const lv = T.levelsOf(cfg, r.vol);
  approx(lv[0], 2.5);
  approx(lv[1], 2.5);
});

test('多级溢流 + 底孔组件：默认教具加10 → 水位 3/3/1，台账 7 过底孔、1 过溢流', () => {
  const cfg = T.defaultConfig();
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 0, 10);
  const lv = T.levelsOf(cfg, r.vol);
  approx(lv[0], 3);
  approx(lv[1], 3);
  approx(lv[2], 1);
  approx(r.vol[0], 3);
  approx(r.vol[1], 6);
  approx(r.vol[2], 1);
  const byEdge = Object.fromEntries(r.report.flows.map((f) => [f.edge, f]));
  approx(byEdge[0].amount, 7); // 隔板①底孔 1室→2室
  assert.equal(byEdge[0].dir, 1);
  approx(byEdge[1].amount, 1); // 隔板②溢流 2室→3室
  assert.equal(byEdge[1].dir, 1);
  approx(r.report.overflowTotal, 1);
});

test('完全隔开：加水不跨室', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 10 }, { w: 2, hmax: 10 }],
    edges: [{ kind: 'wall' }],
  };
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 0, 5);
  approx(r.vol[0], 5);
  approx(r.vol[1], 0);
  assert.equal(r.report.flows.length, 0);
});

test('底孔开着从某室取水后整体重新平衡', () => {
  const cfg = T.acceptanceConfig();
  let vol = T.addWater(cfg, T.emptyVolumes(cfg), 0, 9).vol; // [3,6]
  const r = T.removeWater(cfg, vol, 0, 1);
  const lv = T.levelsOf(cfg, r.vol);
  approx(lv[0], 8 / 3);
  approx(lv[1], 8 / 3);
  assert.equal(r.report.conserved, true);
});

test('取水量超过所选室现有水量时截断到取空，并保持守恒', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 10 }, { w: 1, hmax: 10 }],
    edges: [{ kind: 'wall' }],
  };
  const r = T.removeWater(cfg, [2, 0], 0, 9);
  approx(r.taken, 2);
  approx(r.vol[0], 0);
  approx(r.vol[1], 0);
  assert.equal(r.report.conserved, true);
});

test('超过最大刻度的水从室顶排出并记账', () => {
  const cfg = {
    chambers: [{ w: 1, hmax: 2 }, { w: 1, hmax: 10 }],
    edges: [{ kind: 'wall' }],
  };
  const r = T.addWater(cfg, T.emptyVolumes(cfg), 0, 5);
  approx(r.vol[0], 2);
  approx(r.report.topTotal, 3);
  assert.equal(r.report.conserved, true);
});

test('selfCheck 全部断言通过（含题5与随机模糊）', () => {
  const result = T.selfCheck();
  if (!result.passed) {
    const failed = result.groups
      .flatMap((g) => g.checks.filter((c) => !c.ok).map((c) => `[${g.name}] ${c.name} :: ${c.detail}`));
    assert.fail('自检失败:\n' + failed.join('\n'));
  }
  assert.ok(result.total >= 12);
});

test('随机操作序列：每步守恒、底孔等高、不越上限', () => {
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let trial = 0; trial < 60; trial++) {
    const n = 2 + Math.floor(rand() * 4);
    const cfg = { chambers: [], edges: [] };
    for (let i = 0; i < n; i++) {
      cfg.chambers.push({ w: 1 + Math.floor(rand() * 3), hmax: 5 + Math.floor(rand() * 8) });
    }
    for (let e = 0; e < n - 1; e++) {
      const k = rand();
      cfg.edges.push(k < 0.4 ? { kind: 'hole' }
        : k < 0.75 ? { kind: 'overflow', crest: 1 + Math.floor(rand() * 5) }
        : { kind: 'wall' });
    }
    let vol = cfg.chambers.map((c) => rand() * c.w * c.hmax * 0.5);
    for (let step = 0; step < 20; step++) {
      const op = Math.floor(rand() * 3);
      if (op === 0) vol = T.addWater(cfg, vol, Math.floor(rand() * n), rand() * 10).vol;
      else if (op === 1) vol = T.removeWater(cfg, vol, Math.floor(rand() * n), rand() * 4).vol;
      else {
        const e = Math.floor(rand() * (n - 1));
        cfg.edges[e] = { kind: ['hole', 'overflow', 'wall'][Math.floor(rand() * 3)], crest: 1 + Math.floor(rand() * 5) };
        vol = T.reconfigure(cfg, vol, cfg).vol;
      }
      const lv = T.levelsOf(cfg, vol);
      lv.forEach((h, i) => assert.ok(h <= cfg.chambers[i].hmax + 1e-5, `越上限 trial${trial} step${step}`));
      for (let e = 0; e < n - 1; e++) {
        if (cfg.edges[e].kind === 'hole') {
          approx(lv[e], lv[e + 1], 1e-5);
        }
      }
    }
  }
});
