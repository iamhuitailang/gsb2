const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

test('要求5 标准样例：3行边，两条2行注 → 右一左一；左边预留2行后页末只多后一条', () => {
  const page = E.createScenarioPage({ withPageNumber: false });
  const r0 = E.layoutPage(page);
  assert.equal(r0.placements['sc-a'].edge, 'right');
  assert.equal(r0.placements['sc-a'].len, 2);
  assert.equal(r0.placements['sc-b'].edge, 'left');
  assert.equal(r0.placements['sc-b'].len, 2);
  assert.deepEqual(r0.overflow, []);
  // 两条都必须落在 3 槽轨道内
  for (const p of Object.values(r0.placements)) {
    if (p.edge !== 'page-end') assert.ok(p.start >= 0 && p.start + p.len <= 3);
  }

  E.reserveLeftTwoLines(page);
  const r1 = E.layoutPage(page);
  assert.equal(r1.placements['sc-a'].edge, 'right', '第一条仍在右边');
  assert.equal(r1.placements['sc-b'].edge, 'page-end', '后一条挪到页末');
  assert.deepEqual(r1.overflow, ['sc-b'], '页末只多了后一条');

  // 预留区间不得与任何边内排法相交
  const res = E.resolvedReservations(page);
  for (const [id, p] of Object.entries(r1.placements)) {
    if (p.edge === 'page-end') continue;
    for (const rv of res[p.edge]) assert.ok(!E.overlap({ start: p.start, len: p.len }, rv), `${id} 撞上预留 ${rv.label}`);
  }
});

test('要求5 含页码块的 UI 实页配置结论一致', () => {
  const page = E.createScenarioPage({ withPageNumber: true });
  assert.equal(E.layoutPage(page).placements['sc-b'].edge, 'left');
  E.reserveLeftTwoLines(page);
  const r = E.layoutPage(page);
  assert.deepEqual(r.overflow, ['sc-b']);
});

test('自检套件全部通过', () => {
  const checks = E.runAllChecks();
  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) {
    console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.title}`);
    for (const s of c.steps) console.log(`   - ${s.ok ? '✓' : '✗'} ${s.name} :: ${s.detail}`);
  }
  assert.deepEqual(failed.map((c) => c.id), []);
});

test('排序规则：正文先后 > 同锚点优先级 > 人工顺序', () => {
  const page = {
    id: 't', rows: 10, text: '甲乙丙丁戊己庚辛壬癸', reservations: [],
    notes: [
      { id: 'low', a0: 2, a1: 3, text: 'x', priority: 1, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
      { id: 'high', a0: 2, a1: 3, text: 'x', priority: 5, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
      { id: 'm1', a0: 2, a1: 3, text: 'x', priority: 3, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
      { id: 'm2', a0: 2, a1: 3, text: 'x', priority: 3, manualOrder: 2, edges: ['right', 'left'], lines: 1 },
      { id: 'early', a0: 0, a1: 1, text: 'x', priority: 1, manualOrder: 9, edges: ['right', 'left'], lines: 1 },
    ],
  };
  assert.deepEqual(E.layoutPage(page).order, ['early', 'high', 'm1', 'm2', 'low']);
});

test('跨列锚点两端坐标映射到同一 note id', () => {
  const ws = E.createWorkspace();
  const p = ws.pages.find((x) => x.id === 'p-loushi');
  const n = p.notes.find((x) => x.id === 'lm-n3');
  const [e0, e1] = E.anchorEndpoints(p, n);
  assert.notEqual(e0.col, e1.col);
  assert.equal(E.anchorText(p, n).length, 4);
});

test('钉住缩纸冲突：保留钉位冲突，释放预览给出别的位置且不改状态', () => {
  const p = E.createManuscriptPages().find((x) => x.id === 'p-ailian');
  const pin = p.notes.find((n) => n.id === 'al-n1').pin;
  const before = E.layoutPage(p);
  assert.equal(before.placements['al-n1'].pinned, true);
  assert.equal(before.placements['al-n1'].edge, 'right');
  p.rows = 12;
  const shrunk = E.layoutPage(p);
  assert.ok(shrunk.conflicts.some((c) => c.noteId === 'al-n1'));
  assert.equal(shrunk.placements['al-n1'].conflict, true);
  // 原钉状态仍在
  assert.ok(p.notes.find((n) => n.id === 'al-n1').pin);
  const preview = E.layoutPage(p, { previewReleaseId: 'al-n1' });
  assert.ok(preview.releasePreview);
  assert.notDeepEqual(
    { edge: preview.releasePreview.edge, start: preview.releasePreview.start },
    { edge: pin.edge, start: pin.start },
    '释放预览不应仍是原钉位',
  );
  // 不带预览的正式排版仍保留冲突钉位
  assert.equal(E.layoutPage(p).placements['al-n1'].conflict, true);
});

test('改长批语后 diff 标出级联换边/页末', () => {
  const p = E.createScenarioPage({ withPageNumber: false });
  const prev = E.placementMap(E.layoutPage(p));
  p.notes[1].text = '这是一条被改得很长很长的批语，字数明显超过两行容量，足以把第二条挤到页末去看看效果如何。';
  p.notes[1].lines = null;
  const next = E.layoutPage(p);
  const changes = E.diffLayout(prev, next);
  assert.ok(changes.some((c) => c.noteId === 'sc-b' && c.type === 'to-end'));
});

test('所有内置页面初始排版不与预留地相交（冲突钉注除外）', () => {
  for (const p of E.createManuscriptPages()) {
    const r = E.layoutPage(p);
    const res = E.resolvedReservations(p);
    for (const [id, pl] of Object.entries(r.placements)) {
      if (pl.edge === 'page-end' || pl.conflict) continue;
      for (const rv of res[pl.edge] || []) {
        assert.ok(!E.overlap({ start: pl.start, len: pl.len }, rv), `${p.id}/${id} vs ${rv.label}`);
      }
    }
  }
});
