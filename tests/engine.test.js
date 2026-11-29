#!/usr/bin/env node
/*
 * 评分引擎验收测试（无第三方依赖，直接 `node tests/engine.test.js`）。
 * 重点验收：
 *  A. 同错重复样例：分组“同一次扣分” vs 独立“每处扣分”
 *  B. 多个分项共存样例：嵌套/冲突规则的分支选择与逐项差额
 *  C. 所有样例的扣分明细合计 === 总分差额
 *  D. 冻结快照不随后续规则变更而变化
 */
'use strict';

var assert = require('assert');
var path = require('path');
var Data = require(path.join(__dirname, '..', 'js', 'data.js'));
var Engine = require(path.join(__dirname, '..', 'js', 'engine.js'));

function deepCopy(obj) { return JSON.parse(JSON.stringify(obj)); }

var passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    console.error('  ✗ ' + name);
    console.error('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err));
    process.exitCode = 1;
  }
}

function sampleById(id) {
  return Data.SAMPLES.filter(function (s) { return s.id === id; })[0];
}
function ruleById(rules, id) {
  return rules.filter(function (r) { return r.id === id; })[0];
}

console.log('A. 样例一：同错重复（同音字错误出现 3 次）');

var s1 = sampleById('s1');
var refRules = Data.REFERENCE_RULES.map(deepCopy);
var draftRules = Data.buildDraftRules();

test('参考规则下，2 处“篮→蓝”合并为同一次扣分，共 2 个扣分项', function () {
  var r = Engine.scoreSample(s1, refRules);
  assert.strictEqual(r.items.length, 2, '应有 2 个扣分项');
  var lanItems = r.items.filter(function (it) { return it.groupLabel === '篮→蓝'; });
  assert.strictEqual(lanItems.length, 1, '篮→蓝 只能有一个分组项');
  assert.strictEqual(lanItems[0].errors.length, 2, '该分组包含 2 处错误');
  assert.strictEqual(lanItems[0].penalty, 1, '同音字每次扣 1 分');
  assert.strictEqual(r.deduction, 2, '参考扣分合计 1+1=2');
  assert.strictEqual(r.score, 98);
});

test('草稿规则改为独立扣分后，3 处错误各扣一次，共 3 个扣分项', function () {
  var r = Engine.scoreSample(s1, draftRules);
  assert.strictEqual(r.items.length, 3, '应有 3 个独立扣分项');
  assert.ok(r.items.every(function (it) { return it.mode === 'independent'; }));
  assert.strictEqual(r.deduction, 6, '草稿扣分合计 2×3=6');
  assert.strictEqual(r.score, 94);
});

test('diff 中同组项被聚合成一行（分支切换 + 分组拆独立），且差额 +4 = 总分差额', function () {
  var diff = Engine.diffResults(
    Engine.scoreSample(s1, refRules),
    Engine.scoreSample(s1, draftRules)
  );
  assert.strictEqual(diff.totalDelta, 4);
  assert.strictEqual(diff.rowSum, 4);
  assert.strictEqual(diff.consistent, true, '分项差额合计必须等于总分差额');
  var grouped = diff.rows.filter(function (row) {
    return row.errorIds.indexOf('s1-e2') > -1 && row.errorIds.indexOf('s1-e3') > -1;
  });
  assert.strictEqual(grouped.length, 1, '篮→蓝 的参考分组与两个草稿独立项聚合为同一行');
  var row = grouped[0];
  assert.strictEqual(row.branchChanged, true, '子规则停用后回退到父规则');
  assert.strictEqual(row.groupChanged, true, '分组扣分拆成独立扣分');
  assert.strictEqual(row.refPenalty, 1, '参考：同组只扣 1 分');
  assert.strictEqual(row.draftPenalty, 4, '草稿：父规则 2 分 × 2 处 = 4 分');
  assert.strictEqual(row.delta, 3);
  var other = diff.rows.filter(function (r) { return r.errorIds[0] === 's1-e1'; })[0];
  assert.strictEqual(other.delta, 1, '蓝→兰：参考子规则 1 分 → 草稿父规则 2 分');
});

console.log('\nB. 样例二：多个分项共存 + 嵌套/冲突规则');

var s2 = sampleById('s2');

test('参考规则下同音字命中子规则（深度大），父规则作为落选分支保留原因', function () {
  var r = Engine.scoreSample(s2, refRules);
  var homoError = s2.errors.filter(function (e) { return e.id === 's2-e1'; })[0];
  var match = Engine.matchError(homoError, refRules);
  assert.strictEqual(match.selected.id, 'R-char-homo', '子规则优先于父规则');
  assert.ok(match.alternatives.some(function (a) {
    return a.ruleId === 'R-char' && /嵌套深度/.test(a.reason);
  }), '父规则落选原因应说明嵌套深度较低');
  assert.strictEqual(r.deduction, 3, '同音错字 1 + 标点两个分组各 1 = 3');
  assert.strictEqual(r.score, 97);
});

test('草稿停用子规则后回退到父规则，diff 标记“分支切换”，差额可逐行核对', function () {
  var refResult = Engine.scoreSample(s2, refRules);
  var draftResult = Engine.scoreSample(s2, draftRules);
  var diff = Engine.diffResults(refResult, draftResult);

  var branchRow = diff.rows.filter(function (row) { return row.branchChanged; });
  assert.strictEqual(branchRow.length, 1);
  assert.deepStrictEqual(branchRow[0].errorIds, ['s2-e1']);
  assert.strictEqual(branchRow[0].refPenalty, 1, '参考：子规则扣 1');
  assert.strictEqual(branchRow[0].draftPenalty, 2, '草稿：回退父规则扣 2');
  assert.strictEqual(branchRow[0].delta, 1);

  var punctRows = diff.rows.filter(function (row) {
    return row.errorIds[0] === 's2-e2' || row.errorIds[0] === 's2-e3';
  });
  assert.strictEqual(punctRows.length, 2, '两个标点错误各占一行');
  assert.ok(punctRows.every(function (row) { return row.delta === 0; }),
    '标点规则未改，差额为 0');

  assert.strictEqual(draftResult.deduction, 4, '草稿扣分 2+1+1=4');
  assert.strictEqual(diff.totalDelta, 1);
  assert.strictEqual(diff.rowSum, 1);
  assert.strictEqual(diff.consistent, true);
});

console.log('\nC. 全部样例：扣分明细合计与总分差额一致');

Data.SAMPLES.forEach(function (sample) {
  test(sample.title + ' — 参考/草稿各自扣分项之和等于扣分合计，diff 行差额之和等于总分差额', function () {
    var refResult = Engine.scoreSample(sample, refRules);
    var draftResult = Engine.scoreSample(sample, draftRules);

    [refResult, draftResult].forEach(function (r) {
      var itemSum = r.items.reduce(function (sum, it) { return sum + it.penalty; }, 0);
      assert.strictEqual(itemSum, r.deduction, '扣分项之和应等于 deduction');
      assert.strictEqual(r.score, r.fullScore - r.deduction);
    });

    var diff = Engine.diffResults(refResult, draftResult);
    var rowSum = diff.rows.reduce(function (sum, row) { return sum + row.delta; }, 0);
    assert.strictEqual(rowSum, diff.totalDelta);
    assert.strictEqual(diff.consistent, true);
    assert.strictEqual(diff.draftDeduction - diff.refDeduction, diff.totalDelta);
    // 每行的错误 id 都能在样例错误清单中找到（保证勾选状态可用稳定 key 恢复）
    diff.rows.forEach(function (row) {
      row.errorIds.forEach(function (id) {
        assert.ok(sample.errors.some(function (e) { return e.id === id; }), 'rowKey 依赖的错误 id 必须存在');
      });
    });
  });
});

test('样例三：漏字分值 2→3，仅对应一行发生 +1，其余行差额为 0', function () {
  var s3 = sampleById('s3');
  var diff = Engine.diffResults(
    Engine.scoreSample(s3, refRules),
    Engine.scoreSample(s3, draftRules)
  );
  assert.strictEqual(diff.totalDelta, 1);
  var changed = diff.rows.filter(function (r) { return r.delta !== 0; });
  assert.strictEqual(changed.length, 1);
  assert.deepStrictEqual(changed[0].errorIds, ['s3-e2']);
  assert.strictEqual(changed[0].refPenalty, 2);
  assert.strictEqual(changed[0].draftPenalty, 3);
});

test('样例四：声调 2→3（两个读音各自分组，各扣一次）+ 多子项共存', function () {
  var s4 = sampleById('s4');
  var refResult = Engine.scoreSample(s4, refRules);
  var draftResult = Engine.scoreSample(s4, draftRules);
  assert.strictEqual(refResult.deduction, 5, '参考：声调分组 2+2 与多字 1，共 5');
  assert.strictEqual(draftResult.deduction, 7, '草稿：声调 3+3 与多字 1，共 7');
  var diff = Engine.diffResults(refResult, draftResult);
  assert.strictEqual(diff.totalDelta, 2);
  assert.strictEqual(diff.consistent, true);
  var toneRows = diff.rows.filter(function (r) {
    return r.errorIds.indexOf('s4-e2') > -1 || r.errorIds.indexOf('s4-e3') > -1;
  });
  assert.strictEqual(toneRows.length, 2, '两个读音不同，按读音分组各成一项，共两行');
  assert.ok(toneRows.every(function (r) { return r.delta === 1; }), '每行各 +1');
  var extraRow = diff.rows.filter(function (r) { return r.errorIds[0] === 's4-e1'; })[0];
  assert.ok(extraRow && extraRow.delta === 0, '多字规则未改，差额为 0');
});

console.log('\nD. 冻结、分支落选与规则指纹');

test('冻结后的结果不随后续规则变更而变化，且指纹随之改变', function () {
  var sample = s2;
  var frozen = Engine.scoreSample(sample, draftRules);
  var hashBefore = Engine.ruleHash(draftRules);

  var changed = draftRules.map(deepCopy);
  ruleById(changed, 'R-miss').penalty = 99;
  ruleById(changed, 'R-punct').active = false;
  var hashAfter = Engine.ruleHash(changed);

  assert.notStrictEqual(hashBefore, hashAfter, '规则变更后指纹必须不同');
  var later = Engine.scoreSample(sample, changed);
  assert.notStrictEqual(later.deduction, frozen.deduction, '当前评分确实变了');
  assert.strictEqual(frozen.deduction, 4, '冻结对象中的扣分保持 4');
  assert.strictEqual(frozen.score, 96, '冻结对象中的得分保持 96');
});

test('所有规则停用时错误进入 uncharged，并给出落选原因', function () {
  var off = refRules.map(function (r) {
    var c = JSON.parse(JSON.stringify(r));
    c.active = false;
    return c;
  });
  var r = Engine.scoreSample(s1, off);
  assert.strictEqual(r.items.length, 0);
  assert.strictEqual(r.uncharged.length, 3);
  assert.ok(/没有启用/.test(r.uncharged[0].reason));
  assert.strictEqual(r.deduction, 0);
  assert.strictEqual(r.score, 100);
});

test('同深度冲突按优先级裁决，且备选分支保留说明', function () {
  var custom = refRules.map(deepCopy);
  ruleById(custom, 'R-char-homo').parentId = null; // 拉平为同深度
  ruleById(custom, 'R-char-homo').priority = 5;
  var match = Engine.matchError(s2.errors[0], custom);
  assert.strictEqual(match.selected.id, 'R-char-homo', '优先级高者胜');
  var alt = match.alternatives.filter(function (a) { return a.ruleId === 'R-char'; })[0];
  assert.ok(/优先级/.test(alt.reason));
});

test('条件不满足时正确回退到通用父规则（非同音字错误）', function () {
  var match = Engine.matchError(sampleById('s3').errors[0], refRules);
  assert.strictEqual(match.selected.id, 'R-char', '非同音字不满足子规则条件');
  assert.ok(match.alternatives.some(function (a) {
    return a.ruleId === 'R-char-homo' && /条件不满足/.test(a.reason);
  }));
});

test('规则指纹对内容敏感、对键顺序不敏感', function () {
  var a = refRules;
  var reordered = refRules.map(function (r) {
    var c = {};
    Object.keys(r).sort().reverse().forEach(function (k) { c[k] = r[k]; });
    return c;
  });
  assert.strictEqual(Engine.ruleHash(a), Engine.ruleHash(reordered));
  var tweaked = refRules.map(deepCopy);
  ruleById(tweaked, 'R-miss').penalty += 1;
  assert.notStrictEqual(Engine.ruleHash(a), Engine.ruleHash(tweaked));
});

console.log('\n通过 ' + passed + ' 项测试' + (process.exitCode ? '，存在失败用例' : '，全部通过 ✅'));
