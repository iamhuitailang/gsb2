/* Node 验证：node --test tests/engine.test.js（需 Node 18+）
 * 覆盖需求中的五类验证：
 *  1. 章节/命中位置/前后句上下文与定位字段
 *  2. 整词、带标点短句、同义词（且同义词命中说明实际文字）
 *  3. 收藏位置不随输入词变化；同名条目各自独立
 *  4. 修订后自动定位 / 两个候选需确认 / 目标消失
 *  5. 同编号不同章节、重复短语、段落修订；草稿恢复后继续处理待确认引用
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');
const SAMPLE = require('../js/data.js');

const { doc, entries, synonyms, revisions } = SAMPLE;
const revById = (id) => revisions.find((r) => r.id === id);
const favFromHit = (hit, entryId, entryName) => ({
  id: 'f-' + hit.paragraphId + '-' + hit.start,
  entryId,
  entryName,
  locator: {
    paragraphId: hit.paragraphId,
    surface: hit.surface,
    start: hit.start,
    end: hit.end,
    before: hit.before,
    after: hit.after,
  },
  status: 'confirmed',
});

/* ---------- 需求 1：章节、命中位置、前后句 ---------- */
test('检索结果带章节、句序、字符位置与前后各一句', () => {
  const hits = E.search(doc, '审计日志', synonyms);
  assert.ok(hits.length >= 2, '审计日志应在多个段落命中');
  const h = hits[0];
  assert.ok(h.chapterTitle && h.sectionTitle && h.sectionNumber);
  assert.ok(h.sentenceIndex >= 1);
  assert.ok(h.start >= 0 && h.end > h.start);
  assert.equal(h.hitSentence.includes('审计日志'), true);
  // p1 命中句是第二句，前一句应存在
  const p1 = hits.find((x) => x.paragraphId === 'p1');
  assert.ok(p1.before.includes('适用'));
});

test('同一编号 3 出现在不同章节，定位字段能区分', () => {
  const paras = E.allParagraphs(doc);
  const s3 = paras.filter((p) => p.sectionNumber === '3');
  const sA3 = paras.filter((p) => p.sectionNumber === 'A.3');
  assert.equal(s3.length, 1);
  assert.equal(sA3.length, 1);
  assert.notEqual(s3[0].chapterId, sA3[0].chapterId);
  // 段落 id 全局唯一，是定位锚点，不依赖章节编号
  const ids = new Set(paras.map((p) => p.id));
  assert.equal(ids.size, paras.length);
});

/* ---------- 需求 2：整词、短句、同义词 ---------- */
test('英文整词匹配不被子串误命中', () => {
  // 文档只有 RTO/RPO，没有单独的 TO；"to" 不应命中 RTO 内部
  const hits = E.search(doc, 'to', synonyms);
  assert.equal(hits.length, 0);
  const rto = E.search(doc, 'RTO', synonyms);
  assert.equal(rto.length, 1);
  assert.equal(rto[0].surface, 'RTO');
});

test('大小写与全角差异通过规范化匹配，surface 保留原文实际文字', () => {
  const lower = E.search(doc, 'x-request-id', synonyms);
  assert.equal(lower.length, 1);
  assert.equal(lower[0].surface, 'X-Request-Id'); // 原文实际文字
});

test('带标点短句按字面整体匹配', () => {
  const hits = E.search(doc, '每周三 01:00—05:00', synonyms);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].paragraphId, 'p5');
  assert.equal(E.isPhraseQuery('心跳连续丢失 6 次；'), true);
  assert.equal(E.isPhraseQuery('审计日志'), false);
});

test('同义词扩展命中并标注原文实际出现的文字', () => {
  const hits = E.search(doc, '停机', synonyms);
  assert.ok(hits.length >= 3, '停机应有精确命中，并通过同义词"停止运行"扩展命中');
  // 精确命中：原文就是"停机"（如"保护性停机"）
  const exact = hits.filter((h) => h.matchType === 'exact');
  assert.ok(exact.length >= 1);
  assert.ok(exact.every((h) => h.surface === '停机'));
  // 同义词命中：原文实际文字是"停止运行"，并显式标注映射关系
  const syn = hits.filter((h) => h.matchType === 'synonym');
  assert.ok(syn.length >= 2);
  assert.ok(syn.every((h) => h.surface === '停止运行'));
  assert.ok(syn.every((h) => h.term === '停止运行' && h.queryTerm === '停机'));
  // 直接检索"停止运行"：其自身出现均为精确命中；同组同义词"停机"在不重叠位置
  // （保护性停机、停机后）仍可产生同义词命中，但不得与精确命中重叠
  const direct = E.search(doc, '停止运行', synonyms);
  assert.ok(direct.filter((h) => h.surface === '停止运行').every((h) => h.matchType === 'exact'));
  for (const syn of direct.filter((h) => h.matchType === 'synonym')) {
    const overlapsExact = direct
      .filter((h) => h.matchType === 'exact' && h.paragraphId === syn.paragraphId)
      .some((h) => syn.start < h.end && h.start < syn.end);
    assert.equal(overlapsExact, false);
  }
});

/* ---------- 需求 3：收藏保持 + 同名条目隔离 ---------- */
test('换检索词后收藏的原文位置保持不变', () => {
  const h1 = E.search(doc, '审计日志', synonyms).find((h) => h.paragraphId === 'p1');
  const fav = favFromHit(h1, 'e1', '审计日志条款');
  const h2 = E.search(doc, '并发会话', synonyms);
  assert.ok(h2.length);
  // 新检索完全不影响收藏锚点
  const para = E.findParagraph(doc, fav.locator.paragraphId);
  assert.equal(para.text.slice(fav.locator.start, fav.locator.end), '审计日志');
});

test('两个同名条目"停机条件"的收藏通过 entryId 隔离，跳转不混', () => {
  const sameName = entries.filter((e) => e.name === '停机条件');
  assert.equal(sameName.length, 2);
  assert.notEqual(sameName[0].id, sameName[1].id);
  const hits = E.search(doc, '停止运行', synonyms);
  const favA = favFromHit(hits.find((h) => h.paragraphId === 'p4'), sameName[0].id, sameName[0].name);
  const favB = favFromHit(hits.find((h) => h.paragraphId === 'p8'), sameName[1].id, sameName[1].name);
  assert.notEqual(favA.locator.paragraphId, favB.locator.paragraphId);
  // 两条收藏各自跳转到自己的段落
  assert.equal(E.findParagraph(doc, favA.locator.paragraphId).id, 'p4');
  assert.equal(E.findParagraph(doc, favB.locator.paragraphId).id, 'p8');
});

test('重复短语在不同章节分别命中，收藏可区分', () => {
  const hits = E.search(doc, '系统应能记录完整审计日志', synonyms);
  const paras = hits.map((h) => h.paragraphId).sort();
  assert.deepEqual(paras, ['p1', 'p9']);
  assert.notEqual(hits[0].chapterTitle, hits[1].chapterTitle);
});

/* ---------- 需求 4 + 5：修订后重新核对 ---------- */
test('修订一：唯一匹配自动重新定位', () => {
  const hit = E.search(doc, '并发会话', synonyms)[0];
  const fav = favFromHit(hit, 'e2', '并发上限');
  const edited = E.applyOverrides(doc, [
    { paragraphId: revById('r1').paragraphId, newText: revById('r1').newText },
  ]);
  const r = E.verifyFavorite(edited, fav);
  assert.equal(r.status, 'confirmed');
  assert.equal(r.candidate.paragraphId, 'p3');
  assert.equal(edited.chapters[0].sections[1].paragraphs[0].text.slice(r.candidate.start, r.candidate.end), '并发会话');
});

test('修订二：同段两个并列候选，要求用户确认', () => {
  const hits = E.search(doc, '停止运行', synonyms);
  const fav = favFromHit(hits.find((h) => h.paragraphId === 'p8'), 'e6', '停机条件');
  const edited = E.applyOverrides(doc, [
    { paragraphId: revById('r2').paragraphId, newText: revById('r2').newText },
  ]);
  const r = E.verifyFavorite(edited, fav);
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.candidates.length, 2, '应给出两个候选');
  // 两个候选都指向正确文字与同一段落
  assert.ok(r.candidates.every((c) => c.surface === '停止运行' && c.paragraphId === 'p8'));
});

test('修订二对照：上下文有差异时可自动择优，不必打扰用户', () => {
  // 构造一个两候选但前后句不同的段落，验证 context 自动判定路径
  const custom = E.applyOverrides(doc, [
    {
      paragraphId: 'p8',
      newText:
        '节点停止运行的条件包括：心跳连续丢失 6 次。满足任一条件即触发保护性停机。另一个停止运行出现在补充说明里，需单独审批。停机后须人工确认才能重新拉起。',
    },
  ]);
  const fav = favFromHit(
    { paragraphId: 'p8', surface: '停止运行', start: 2, end: 6, before: '', after: '满足任一条件即触发保护性停机。' },
    'e6',
    '停机条件'
  );
  const r = E.verifyFavorite(custom, fav);
  assert.equal(r.status, 'confirmed');
  assert.equal(r.reason, 'context');
});

test('修订三：目标消失，给出全局候选或标记缺失', () => {
  const hit = E.search(doc, 'RTO', synonyms)[0];
  const fav = favFromHit(hit, 'e8', '恢复指标');
  const edited = E.applyOverrides(doc, [
    { paragraphId: revById('r3').paragraphId, newText: revById('r3').newText },
  ]);
  const r = E.verifyFavorite(edited, fav);
  assert.equal(r.status, 'missing');
  assert.equal(r.reason, 'surface-gone');
  // 全文没有其他 RTO 字样
  assert.equal(r.globalCandidates.length, 0);
});

test('目标消失但其他段落仍有同文时，全局候选可用于重新锚定', () => {
  const fav = favFromHit(
    { paragraphId: 'p1', surface: '审计日志', start: 0, end: 4, before: '', after: '' },
    'e1',
    '审计日志条款'
  );
  // 把 p1 中的审计日志改掉，p9 仍保留同文
  const edited = E.applyOverrides(doc, [
    { paragraphId: 'p1', newText: '本说明适用于 XX-2000 平台的全部部署形态。审计轨迹保存期限不少于 180 天。' },
  ]);
  const r = E.verifyFavorite(edited, fav);
  assert.equal(r.status, 'missing');
  assert.ok(r.globalCandidates.some((c) => c.paragraphId === 'p9' && c.surface === '审计日志'));
  // 用户选定候选后，新定位符立即有效
  const pick = r.globalCandidates.find((c) => c.paragraphId === 'p9');
  const reanchored = { ...fav, locator: { paragraphId: pick.paragraphId, surface: pick.surface, start: pick.start, end: pick.end, before: pick.before, after: pick.after, resolvedByUser: true }, status: 'confirmed' };
  assert.equal(E.verifyFavorite(edited, reanchored).status, 'confirmed');
});

test('一次应用全部修订：confirmed/ambiguous/missing 三种状态同时出现', () => {
  const favs = [
    favFromHit(E.search(doc, '并发会话', synonyms)[0], 'e2', '并发上限'),
    favFromHit(E.search(doc, '停止运行', synonyms).find((h) => h.paragraphId === 'p8'), 'e6', '停机条件'),
    favFromHit(E.search(doc, 'RTO', synonyms)[0], 'e8', '恢复指标'),
  ];
  const edited = E.applyOverrides(
    doc,
    revisions.map((r) => ({ paragraphId: r.paragraphId, newText: r.newText }))
  );
  const statuses = favs.map((f) => E.verifyFavorite(edited, f).status).sort();
  assert.deepEqual(statuses, ['ambiguous', 'confirmed', 'missing']);
});

/* ---------- 需求 5：草稿恢复 ---------- */
test('草稿序列化/恢复后，待确认引用仍可继续处理', () => {
  const favs = [
    favFromHit(E.search(doc, '并发会话', synonyms)[0], 'e2', '并发上限'),
    favFromHit(E.search(doc, '停止运行', synonyms).find((h) => h.paragraphId === 'p8'), 'e6', '停机条件'),
    favFromHit(E.search(doc, 'RTO', synonyms)[0], 'e8', '恢复指标'),
  ];
  const edited = E.applyOverrides(
    doc,
    revisions.map((r) => ({ paragraphId: r.paragraphId, newText: r.newText }))
  );
  // 模拟 localStorage 草稿：文档 + 收藏一起持久化
  const draft = JSON.stringify({ doc: edited, favorites: favs });
  const restored = JSON.parse(draft);
  const results = restored.favorites.map((f) => E.verifyFavorite(restored.doc, f));
  const pending = results.filter((r) => r.status !== 'confirmed');
  assert.equal(pending.length, 2);
  // 用户对 ambiguous 选第二个候选后变为 confirmed
  const amb = restored.favorites.find((f) => f.entryId === 'e6');
  const ambResult = E.verifyFavorite(restored.doc, amb);
  const pick = ambResult.candidates[1];
  amb.locator = { paragraphId: pick.paragraphId, surface: pick.surface, start: pick.start, end: pick.end, before: pick.before, after: pick.after, resolvedByUser: true };
  assert.equal(E.verifyFavorite(restored.doc, amb).status, 'confirmed');
  // missing 的解除收藏后，剩余待确认只剩 1 条
  const stillPending = restored.favorites
    .filter((f) => f.entryId !== 'e8')
    .map((f) => E.verifyFavorite(restored.doc, f).status)
    .filter((s) => s !== 'confirmed');
  assert.equal(stillPending.length, 0);
});

test('空白与标点规范化不改变原文定位坐标', () => {
  const n = E.normalize('  系统  应能\n记录  审计日志 ');
  assert.equal(n.text, '系统 应能 记录 审计日志');
  // map 可把规范化坐标还原到原文坐标
  const normIdx = n.text.indexOf('审计日志');
  const origIdx = n.map[normIdx];
  assert.equal('  系统  应能\n记录  审计日志 '.slice(origIdx, origIdx + 4), '审计日志');
});
