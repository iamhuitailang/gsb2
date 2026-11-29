/*
 * 名牌批量修订引擎（纯函数，无 DOM 依赖，可在 Node 中直接测试）。
 *
 * 核心概念：
 *  - candidate（候选替换）：某条规则在某段文本中的一次命中，含起止区间 [start,end)
 *  - group（冲突组）：同一段文本上区间相交的所有候选 + 覆盖该区间的例外，
 *    组内多条规则互斥，由用户决定保留原样或执行哪一条
 *  - decision（手工决定）：key 绑定「名牌/字段/语言/命中区间/命中词」，
 *    规则增删改后，只要该命中仍存在，手工决定继续生效
 *  - projection（预览）：每个字段的分段结果；不修改任何状态
 */
(function (global) {
  'use strict';

  const HAN_RE = /[一-鿿]/;
  const WORD_CHAR_RE = /[A-Za-z0-9]/;

  function isHan(ch) {
    return ch !== undefined && HAN_RE.test(ch);
  }

  function isWordChar(ch) {
    return ch !== undefined && WORD_CHAR_RE.test(ch);
  }

  /*
   * 整词边界：
   *  - 查找词含汉字时，命中两侧若紧贴汉字则视为词的一部分（不匹配），
   *    例如「当代」整词不匹配「当代艺术展」中的「当代」。
   *  - 否则按拉丁词处理，两侧若紧贴字母/数字则不匹配（TechCorp 中的 Tech）。
   *  连字符不是词字符，因此 Co-op 中的 op 两侧是 '-'，构成独立整词。
   */
  function wholeWordAllowed(text, start, end, find) {
    const containsHan = /[一-鿿]/.test(find);
    const before = text[start - 1];
    const after = text[end];
    if (containsHan) {
      if (isHan(before) || isHan(after)) return false;
    } else {
      if (isWordChar(before) || isWordChar(after)) return false;
    }
    return true;
  }

  function ruleApplies(rule, field, lang) {
    if (!rule.enabled) return false;
    if (rule.lang !== lang) return false;
    if (rule.field !== 'any' && rule.field !== field) return false;
    return true;
  }

  function exceptionApplies(ex, field, lang) {
    if (ex.lang !== lang) return false;
    if (ex.field !== 'any' && ex.field !== field) return false;
    return true;
  }

  // 查找一个字面词在文本中的全部命中（大小写敏感）
  function literalOccurrences(text, find) {
    const out = [];
    if (!find) return out;
    let idx = text.indexOf(find);
    while (idx !== -1) {
      out.push({ start: idx, end: idx + find.length });
      idx = text.indexOf(find, idx + 1);
    }
    return out;
  }

  // 某条规则在某段文本上的全部候选
  function ruleCandidates(rule, text, field, lang) {
    if (!ruleApplies(rule, field, lang)) return [];
    return literalOccurrences(text, rule.find)
      .filter((occ) => (rule.wholeWord ? wholeWordAllowed(text, occ.start, occ.end, rule.find) : true))
      .map((occ) => ({
        ruleId: rule.id,
        find: rule.find,
        replace: rule.replace,
        start: occ.start,
        end: occ.end
      }));
  }

  // 例外词在文本上的全部命中区间
  function exceptionSpans(ex, text, field, lang) {
    if (!exceptionApplies(ex, field, lang)) return [];
    return literalOccurrences(text, ex.text).map((occ) => ({
      exceptionId: ex.id,
      text: ex.text,
      note: ex.note || '',
      start: occ.start,
      end: occ.end
    }));
  }

  // 手工决定的稳定键：绑定具体命中区间与命中词，而非规则 id
  function decisionKey(badgeId, field, lang, start, find) {
    return [badgeId, field, lang, start, find].join('|');
  }

  /*
   * 合并区间相交的候选为冲突组。同区间、同规则的重复候选去重。
   * 返回数组按 start 排序。
   */
  function mergeGroups(candidates) {
    if (!candidates.length) return [];
    const sorted = candidates
      .slice()
      .sort((a, b) => a.start - b.start || a.end - b.end || a.ruleId.localeCompare(b.ruleId));
    const groups = [];
    let current = null;
    const seen = new Set();
    for (const cand of sorted) {
      const dedupKey = `${cand.ruleId}@${cand.start}:${cand.end}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      if (current && cand.start < current.end) {
        current.candidates.push(cand);
        current.end = Math.max(current.end, cand.end);
      } else {
        current = { start: cand.start, end: cand.end, candidates: [cand] };
        groups.push(current);
      }
    }
    return groups;
  }

  /*
   * 计算一张名牌一个字段的完整分析：
   * { groups: [{ start,end,candidates,protected:[],decision,status,resolution }], segments }
   * status: protected（例外锁定）| manual（用户已决定）| conflict（多条规则待定）| auto（单规则自动）
   */
  function analyzeField(badgeId, field, lang, text, rules, exceptions, decisions) {
    decisions = decisions || {};
    const candidates = [];
    for (const rule of rules) {
      candidates.push(...ruleCandidates(rule, text, field, lang));
    }
    const protSpans = [];
    for (const ex of exceptions) {
      protSpans.push(...exceptionSpans(ex, text, field, lang));
    }
    const groups = mergeGroups(candidates).map((g) => {
      const coveredBy = protSpans.filter((p) => p.start < g.end && p.end > g.start);
      const key = decisionKey(badgeId, field, lang, g.start, g.candidates[0].find);
      const decision = decisions[key] || null;
      let status;
      let resolution;
      if (coveredBy.length) {
        status = 'protected';
        resolution = { type: 'keep', reason: 'exception', exceptions: coveredBy };
      } else if (decision) {
        status = 'manual';
        resolution = decision.type === 'keep'
          ? { type: 'keep', reason: 'manual' }
          : { type: 'rule', candidate: g.candidates.find((c) => c.ruleId === decision.ruleId) || null };
        // 决定引用的规则已被删除/失效时，回退为待处理
        if (resolution.type === 'rule' && !resolution.candidate) {
          status = g.candidates.length > 1 ? 'conflict' : 'auto';
          resolution = null;
        }
      } else if (g.candidates.length > 1) {
        status = 'conflict';
        resolution = null;
      } else {
        status = 'auto';
        resolution = { type: 'rule', candidate: g.candidates[0] };
      }
      return Object.assign({}, g, {
        key,
        protected: coveredBy,
        decision,
        status,
        resolution
      });
    });
    return { groups, segments: segmentsOf(text, groups) };
  }

  // 按组区间切分文本，普通片段 + 命中片段（带状态与最终文本）
  function segmentsOf(text, groups) {
    const segments = [];
    let cursor = 0;
    for (const g of groups) {
      if (g.start > cursor) segments.push({ type: 'text', text: text.slice(cursor, g.start) });
      const source = text.slice(g.start, g.end);
      let finalText = source;
      if (g.resolution && g.resolution.type === 'rule' && g.resolution.candidate) {
        const c = g.resolution.candidate;
        finalText = source.slice(0, c.start - g.start) + c.replace + source.slice(c.end - g.start);
      }
      segments.push({
        type: 'match',
        text: source,
        finalText,
        status: g.status,
        key: g.key,
        candidates: g.candidates,
        protected: g.protected
      });
      cursor = g.end;
    }
    if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) });
    return segments;
  }

  // 不修改状态，计算应用全部有效决定后的文本
  function projectedText(text, groups) {
    return segmentsOf(text, groups)
      .map((s) => (s.type === 'text' ? s.text : s.finalText))
      .join('');
  }

  function analyzeBadge(state, badge) {
    const result = { badgeId: badge.id, fields: {}, counts: baseCounts() };
    for (const f of global.NameplateData.FIELDS) {
      result.fields[f.key] = {};
      for (const l of global.NameplateData.LANGS) {
        const analysis = analyzeField(
          badge.id, f.key, l.key, badge[f.key][l.key],
          state.rules, state.protected, state.decisions
        );
        result.fields[f.key][l.key] = analysis;
        for (const g of analysis.groups) result.counts[g.status] += 1;
      }
    }
    return result;
  }

  function baseCounts() {
    return { protected: 0, manual: 0, conflict: 0, auto: 0 };
  }

  function analyzeAll(state) {
    const badges = state.badges.map((b) => analyzeBadge(state, b));
    const totals = baseCounts();
    for (const b of badges) {
      totals.protected += b.counts.protected;
      totals.manual += b.counts.manual;
      totals.conflict += b.counts.conflict;
      totals.auto += b.counts.auto;
    }
    return { badges, totals };
  }

  /*
   * 把一张名牌当前的预览结果真正落到文本上。
   * 返回 { badge, changes: [{field,lang,start,end,source,target,ruleId,status}] }
   * conflict 组没有 resolution，保持原样并跳过。
   */
  function applyBadge(state, badgeId) {
    const badge = state.badges.find((b) => b.id === badgeId);
    if (!badge) throw new Error('badge not found: ' + badgeId);
    const next = JSON.parse(JSON.stringify(badge));
    const changes = [];
    for (const f of global.NameplateData.FIELDS) {
      for (const l of global.NameplateData.LANGS) {
        const original = badge[f.key][l.key];
        const analysis = analyzeField(
          badge.id, f.key, l.key, original,
          state.rules, state.protected, state.decisions
        );
        const edits = [];
        for (const g of analysis.groups) {
          if (g.resolution && g.resolution.type === 'rule' && g.resolution.candidate) {
            const c = g.resolution.candidate;
            edits.push({ start: c.start, end: c.end, target: c.replace, ruleId: c.ruleId, status: g.status });
          }
        }
        if (!edits.length) continue;
        edits.sort((a, b) => b.start - a.start);
        let updated = original;
        for (const e of edits) {
          updated = updated.slice(0, e.start) + e.target + updated.slice(e.end);
        }
        next[f.key][l.key] = updated;
        for (const e of edits.slice().sort((a, b) => a.start - b.start)) {
          changes.push({
            field: f.key, lang: l.key,
            start: e.start, end: e.end,
            source: original.slice(e.start, e.end),
            target: e.target, ruleId: e.ruleId, status: e.status
          });
        }
      }
    }
    return { badge: next, changes };
  }

  global.NameplateEngine = {
    isHan,
    isWordChar,
    wholeWordAllowed,
    ruleApplies,
    exceptionApplies,
    literalOccurrences,
    ruleCandidates,
    exceptionSpans,
    decisionKey,
    mergeGroups,
    analyzeField,
    segmentsOf,
    projectedText,
    analyzeBadge,
    analyzeAll,
    applyBadge
  };
})(typeof window !== 'undefined' ? window : globalThis);
