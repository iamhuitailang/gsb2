/*
 * 评分引擎（纯函数，无 DOM 依赖）：
 *  - matchError：错误与规则匹配，含嵌套/冲突时的分支选择与落选原因
 *  - scoreSample：按独立/分组模式计算每个扣分项与总分
 *  - diffResults：对比参考/草稿两份评分结果，定位影响总分的分项
 *  - ruleHash：规则内容指纹，冻结结果随规则变化可被识别
 */
(function (global) {
  'use strict';

  var Data = global.GRData || (typeof require === 'function' ? require('./data.js') : null);
  var GROUP_KEYS = Data.GROUP_KEYS;
  var ERROR_TYPES = Data.ERROR_TYPES;

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function conditionsMatch(rule, error) {
    return Object.keys(rule.conditions || {}).every(function (key) {
      return rule.conditions[key] === error[key];
    });
  }

  function ruleDepth(rule, rules) {
    var depth = 0;
    var current = rule;
    var guard = 0;
    while (current && current.parentId && guard < 50) {
      var parent = rules.filter(function (r) { return r.id === current.parentId; })[0];
      if (!parent) { break; }
      depth += 1;
      current = parent;
      guard += 1;
    }
    return depth;
  }

  /*
   * 返回 { selected, alternatives, unchargedReason }
   * 选中排序：启用 → 类型匹配 → 条件满足 → 嵌套深度大 → 优先级高 → id 稳定
   */
  function matchError(error, rules) {
    var typeCandidates = rules.filter(function (r) {
      return r.types.indexOf(error.type) > -1;
    });

    var eligible = typeCandidates.filter(function (r) {
      return r.active && conditionsMatch(r, error);
    });

    var ranked = eligible.map(function (r) {
      return { rule: r, depth: ruleDepth(r, rules) };
    }).sort(function (a, b) {
      if (b.depth !== a.depth) { return b.depth - a.depth; }
      if (b.rule.priority !== a.rule.priority) { return b.rule.priority - a.rule.priority; }
      return a.rule.id < b.rule.id ? -1 : 1;
    });

    var selected = ranked.length ? ranked[0].rule : null;

    var alternatives = typeCandidates.filter(function (r) {
      return !selected || r.id !== selected.id;
    }).map(function (r) {
      var reason;
      if (!r.active) {
        reason = '规则已停用，未参与匹配';
      } else if (!conditionsMatch(r, error)) {
        reason = '条件不满足（仅适用于：' + describeConditions(r) + '）';
      } else {
        var selDepth = ruleDepth(selected, rules);
        var altDepth = ruleDepth(r, rules);
        if (altDepth < selDepth) {
          reason = '嵌套深度较低，让位于子规则「' + selected.name + '」';
        } else if (r.priority < selected.priority) {
          reason = '优先级较低（' + r.priority + ' < ' + selected.priority + '）';
        } else {
          reason = '同深度同优先级，按规则编号由「' + selected.name + '」生效';
        }
      }
      return { ruleId: r.id, ruleName: r.name, reason: reason, active: r.active };
    });

    return {
      selected: selected ? clone(selected) : null,
      alternatives: alternatives,
      unchargedReason: selected ? null : '没有启用且条件满足的规则匹配该错误，本处不扣分'
    };
  }

  function describeConditions(rule) {
    var parts = Object.keys(rule.conditions || {}).map(function (key) {
      if (key === 'homophone') { return rule.conditions[key] ? '同音字' : '非同音字'; }
      return key + '=' + rule.conditions[key];
    });
    return parts.length ? parts.join('、') : '无条件';
  }

  function groupLabel(rule, error) {
    var fn = (GROUP_KEYS[rule.groupKey] || GROUP_KEYS.pair).value;
    return fn(error);
  }

  function itemKey(rule, mode, groupKey, errorIds) {
    return [rule.id, mode, groupKey || '-', errorIds.slice().sort().join(',')].join('|');
  }

  /*
   * 对单个样本评分，返回：
   * { sampleId, items:[{itemKey, ruleId, ruleName, mode, groupKey, groupLabel, penalty, errorIds, errors:[{error, match}]}],
   *   uncharged:[{error, reason, alternatives}], deduction, score, fullScore }
   */
  function scoreSample(sample, rules) {
    var errorMatches = sample.errors.map(function (error) {
      return { error: error, match: matchError(error, rules) };
    });

    var uncharged = [];
    var buckets = {}; // key → item 聚合桶
    var bucketOrder = [];

    errorMatches.forEach(function (em) {
      var rule = em.match.selected;
      if (!rule) {
        uncharged.push({
          error: clone(em.error),
          reason: em.match.unchargedReason,
          alternatives: em.match.alternatives
        });
        return;
      }

      var key;
      var label = null;
      if (rule.mode === 'independent') {
        key = itemKey(rule, 'independent', null, [em.error.id]);
      } else {
        label = groupLabel(rule, em.error);
        // 同组错误必须落到同一个桶：key 只由规则、模式与分组值决定，不含错误 id
        key = [rule.id, 'grouped', rule.groupKey, label].join('|');
      }

      if (!buckets[key]) {
        buckets[key] = {
          itemKey: key,
          ruleId: rule.id,
          ruleName: rule.name,
          mode: rule.mode,
          groupKey: rule.mode === 'grouped' ? rule.groupKey : null,
          groupLabel: label,
          penalty: rule.penalty,
          errorIds: [],
          errors: []
        };
        bucketOrder.push(key);
      }
      buckets[key].errorIds.push(em.error.id);
      buckets[key].errors.push({
        error: clone(em.error),
        match: em.match
      });
    });

    var items = bucketOrder.map(function (key) {
      var item = buckets[key];
      item.errorIds.sort();
      return item;
    });

    var deduction = items.reduce(function (sum, item) { return sum + item.penalty; }, 0);
    var score = Math.max(0, sample.fullScore - deduction);

    return {
      sampleId: sample.id,
      items: items,
      uncharged: uncharged,
      deduction: deduction,
      score: score,
      fullScore: sample.fullScore
    };
  }

  function scoreAll(samples, rules) {
    var map = {};
    samples.forEach(function (s) { map[s.id] = scoreSample(s, rules); });
    return map;
  }

  function sameIdSet(a, b) {
    if (a.length !== b.length) { return false; }
    var x = a.slice().sort();
    var y = b.slice().sort();
    return x.every(function (v, i) { return v === y[i]; });
  }

  function overlap(a, b) {
    return a.some(function (id) { return b.indexOf(id) > -1; });
  }

  function sumPenalty(items) {
    return items.reduce(function (s, it) { return s + it.penalty; }, 0);
  }

  /*
   * 对比同一参样本的两份评分结果。
   * 先按“完全相同的错误集合”配对，剩余分项按错误重叠做传递闭包聚合，
   * 从而把“分组→独立”的拆分、“独立→分组”的合并、分支切换放进同一行。
   */
  function diffResults(refResult, draftResult) {
    var refItems = refResult.items.map(function (it, i) { return { uid: 'r' + i, item: it }; });
    var draftItems = draftResult.items.map(function (it, i) { return { uid: 'd' + i, item: it }; });
    var refUsed = {};
    var draftUsed = {};
    var rows = [];

    // 第一轮：错误集合完全一致
    draftItems.forEach(function (d) {
      var hit = refItems.filter(function (r) {
        return !refUsed[r.uid] && sameIdSet(r.item.errorIds, d.item.errorIds);
      })[0];
      if (hit) {
        refUsed[hit.uid] = true;
        draftUsed[d.uid] = true;
        rows.push(buildRow([hit.item], [d.item]));
      }
    });

    // 第二轮：剩余项按错误重叠传递聚合
    var refLeft = refItems.filter(function (r) { return !refUsed[r.uid]; });
    var draftLeft = draftItems.filter(function (d) { return !draftUsed[d.uid]; });
    var consumedR = {};
    var consumedD = {};

    draftLeft.forEach(function (seed) {
      if (consumedD[seed.uid]) { return; }
      var clusterR = [];
      var clusterD = [];
      var frontier = [seed.item.errorIds];
      consumedD[seed.uid] = true;
      clusterD.push(seed.item);

      while (frontier.length) {
        var ids = frontier.shift();
        refLeft.forEach(function (r) {
          if (!consumedR[r.uid] && overlap(ids, r.item.errorIds)) {
            consumedR[r.uid] = true;
            clusterR.push(r.item);
            frontier.push(r.item.errorIds);
          }
        });
        draftLeft.forEach(function (d) {
          if (!consumedD[d.uid] && overlap(ids, d.item.errorIds)) {
            consumedD[d.uid] = true;
            clusterD.push(d.item);
            frontier.push(d.item.errorIds);
          }
        });
      }
      rows.push(buildRow(clusterR, clusterD));
    });

    refLeft.forEach(function (r) {
      if (!consumedR[r.uid]) {
        rows.push(buildRow([r.item], []));
      }
    });

    // 两边都不扣分的错误（信息展示用）
    var unchargedBoth = refResult.uncharged.filter(function (u) {
      return draftResult.uncharged.some(function (u2) { return u2.error.id === u.error.id; });
    }).map(function (u) { return clone(u.error); });

    var totalDelta = draftResult.deduction - refResult.deduction;
    var rowSum = rows.reduce(function (s, row) { return s + row.delta; }, 0);

    rows.sort(function (a, b) {
      var ka = a.errorIds.slice().sort()[0] || '';
      var kb = b.errorIds.slice().sort()[0] || '';
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    return {
      sampleId: refResult.sampleId,
      rows: rows,
      unchargedBoth: unchargedBoth,
      refDeduction: refResult.deduction,
      draftDeduction: draftResult.deduction,
      refScore: refResult.score,
      draftScore: draftResult.score,
      totalDelta: totalDelta,
      rowSum: rowSum,
      consistent: rowSum === totalDelta
    };
  }

  function buildRow(refItems, draftItems) {
    var refPenalty = sumPenalty(refItems);
    var draftPenalty = sumPenalty(draftItems);
    var allIds = [];
    refItems.concat(draftItems).forEach(function (it) {
      it.errorIds.forEach(function (id) { if (allIds.indexOf(id) === -1) { allIds.push(id); } });
    });
    allIds.sort();

    var refRuleIds = unique(refItems.map(function (it) { return it.ruleId; }));
    var draftRuleIds = unique(draftItems.map(function (it) { return it.ruleId; }));
    var branchChanged = refItems.length > 0 && draftItems.length > 0 &&
      (refRuleIds.length !== 1 || draftRuleIds.length !== 1 || refRuleIds[0] !== draftRuleIds[0]);

    // 分支切换与独立/分组变化是两个正交信号，需独立计算（同一次规则改动可能同时触发）
    var refModes = unique(refItems.map(function (it) { return it.mode; }));
    var draftModes = unique(draftItems.map(function (it) { return it.mode; }));
    var groupChanged = refItems.length > 0 && draftItems.length > 0 &&
      (refModes.join(',') !== draftModes.join(',') ||
        JSON.stringify(unique(refItems.map(function (it) { return it.groupKey; }))) !==
        JSON.stringify(unique(draftItems.map(function (it) { return it.groupKey; }))));

    var kind = refItems.length === 0 ? 'added' : (draftItems.length === 0 ? 'removed' : 'changed');

    return {
      rowKey: 'row|' + allIds.join(','),
      kind: kind,
      errorIds: allIds,
      refItems: refItems,
      draftItems: draftItems,
      refPenalty: refPenalty,
      draftPenalty: draftPenalty,
      delta: draftPenalty - refPenalty,
      branchChanged: branchChanged,
      groupChanged: groupChanged,
      refRuleName: refItems.length ? refItems[0].ruleName : null,
      draftRuleName: draftItems.length ? draftItems[0].ruleName : null
    };
  }

  function unique(arr) {
    var out = [];
    arr.forEach(function (v) { if (out.indexOf(v) === -1) { out.push(v); } });
    return out;
  }

  // 规则内容指纹：冻结后再改规则，可通过指纹差异识别
  function ruleHash(rules) {
    var normalized = rules.map(function (r) {
      var keys = Object.keys(r).sort();
      var o = {};
      keys.forEach(function (k) { o[k] = r[k]; });
      return o;
    });
    var str = JSON.stringify(normalized);
    var hash = 5381;
    for (var i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
    }
    return 'h' + (hash >>> 0).toString(16) + '-' + str.length;
  }

  function errorTypeLabel(type) {
    return (ERROR_TYPES[type] || { label: type }).label;
  }

  global.GREngine = {
    clone: clone,
    conditionsMatch: conditionsMatch,
    ruleDepth: ruleDepth,
    matchError: matchError,
    describeConditions: describeConditions,
    scoreSample: scoreSample,
    scoreAll: scoreAll,
    diffResults: diffResults,
    ruleHash: ruleHash,
    errorTypeLabel: errorTypeLabel
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.GREngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
