/*
 * RefEngine —— 引用检索核心逻辑（无 DOM 依赖，可在 Node 中测试）
 *
 * 能力：
 *  - 长文档按 章 > 节 > 段落 组织，段落是定位的最小锚点
 *  - 整词匹配（拉丁字母按词边界，中文按子串）、带标点短句的字面匹配
 *  - 同义词分组扩展，命中时保留原文中实际出现的文字
 *  - 收藏位置以"段落 id + 原文文字 + 前后句"为定位符，文档修订后可重新核对
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.RefEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- 文本规范化 ---------- */

  // NFKC + 小写 + 空白折叠；map[i] 表示规范化后第 i 个字符在原文中的下标
  function normalize(text) {
    const src = String(text == null ? '' : text);
    let out = '';
    const map = [];
    let lastWasSpace = true; // 开头的空白也折叠掉
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        if (!lastWasSpace) {
          out += ' ';
          map.push(i);
          lastWasSpace = true;
        }
        continue;
      }
      lastWasSpace = false;
      const folded = ch.normalize('NFKC').toLowerCase();
      for (const c of folded) {
        out += c;
        map.push(i);
      }
    }
    while (out.endsWith(' ')) {
      out = out.slice(0, -1);
      map.pop();
    }
    return { text: out, map };
  }

  /* ---------- 句子切分 ---------- */

  function splitSentences(text) {
    const src = String(text || '');
    const result = [];
    const re = /[^。！？；!?;.…\n]+(?:[。！？；!?;…]+|\n|$)/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const piece = m[0];
      if (!piece.trim()) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      result.push({ text: piece, start: m.index, end: m.index + piece.length });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return result;
  }

  function sentenceAt(sentences, offset) {
    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      if (offset >= s.start && offset < s.end) return { sentence: s, index: i };
    }
    return { sentence: null, index: -1 };
  }

  /* ---------- 文档遍历 ---------- */

  function allParagraphs(doc) {
    const out = [];
    for (const chapter of doc.chapters || []) {
      for (const section of chapter.sections || []) {
        for (const paragraph of section.paragraphs || []) {
          out.push({
            id: paragraph.id,
            text: paragraph.text,
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            sectionId: section.id,
            sectionNumber: section.number,
            sectionTitle: section.title,
          });
        }
      }
    }
    return out;
  }

  function findParagraph(doc, paragraphId) {
    return allParagraphs(doc).find((p) => p.id === paragraphId) || null;
  }

  /* ---------- 查询分类与同义词 ---------- */

  // 含标点/符号，或由多个词组成 → 按"短句"做字面匹配；否则按整词匹配
  function isPhraseQuery(query) {
    const q = String(query || '').trim();
    if (/[\p{P}\p{S}]/u.test(q)) return true;
    return q.split(/\s+/).length > 1;
  }

  // synonyms 为分组数组，例如 [['限制', '约束'], ['停机', '停止运行']]，组内互为同义词
  function expandTerms(term, synonyms) {
    const key = normalize(term).text;
    const set = new Set([term]);
    for (const group of synonyms || []) {
      if (group.some((g) => normalize(g).text === key)) {
        for (const g of group) set.add(g);
      }
    }
    return [...set];
  }

  /* ---------- 出现位置查找 ---------- */

  function literalOccurrences(text, term) {
    const out = [];
    if (!term) return out;
    let i = 0;
    while ((i = text.indexOf(term, i)) !== -1) {
      out.push({ start: i, end: i + term.length, surface: term, viaNormalize: false });
      i += term.length;
    }
    return out;
  }

  function normalizedOccurrences(text, term) {
    const nt = normalize(term).text;
    if (!nt) return [];
    const n = normalize(text);
    const out = [];
    let from = 0;
    while (from <= n.text.length - nt.length) {
      const at = n.text.indexOf(nt, from);
      if (at === -1) break;
      const start = n.map[at];
      const lastOut = at + nt.length - 1;
      const end = lastOut + 1 < n.map.length ? n.map[lastOut + 1] : text.length;
      out.push({ start, end, surface: text.slice(start, end), viaNormalize: true });
      from = at + Math.max(1, nt.length);
    }
    return out;
  }

  // 先字面匹配（区分大小写、保留标点），找不到再走规范化匹配
  function findOccurrences(text, term) {
    const literal = literalOccurrences(text, term);
    if (literal.length) return literal;
    const seen = new Set();
    return normalizedOccurrences(text, term).filter((o) => {
      const k = o.start + ':' + o.end;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function isWordChar(ch) {
    return ch != null && /[A-Za-z0-9_]/.test(ch);
  }

  // 拉丁字母/数字要求整词边界；中日韩字符相邻不阻断（中文按子串命中）
  function wordBoundaryOk(text, start, end) {
    return !isWordChar(text[start - 1]) && !isWordChar(text[end]);
  }

  /* ---------- 检索 ---------- */

  function toHit(paragraph, occ, term, matchType, queryTerm) {
    const sentences = splitSentences(paragraph.text);
    const { sentence, index } = sentenceAt(sentences, occ.start);
    const before = index > 0 ? sentences[index - 1].text : '';
    const after = index >= 0 && index + 1 < sentences.length ? sentences[index + 1].text : '';
    return {
      id: paragraph.id + '@' + occ.start + ':' + occ.end + ':' + term,
      paragraphId: paragraph.id,
      chapterId: paragraph.chapterId,
      chapterTitle: paragraph.chapterTitle,
      sectionId: paragraph.sectionId,
      sectionNumber: paragraph.sectionNumber,
      sectionTitle: paragraph.sectionTitle,
      start: occ.start,
      end: occ.end,
      surface: occ.surface, // 原文中实际出现的文字
      term, // 实际命中的检索词（可能是同义词）
      queryTerm, // 用户输入的词
      matchType, // 'exact' | 'synonym'
      sentenceIndex: index + 1,
      before,
      hitSentence: sentence ? sentence.text : paragraph.text,
      after,
    };
  }

  function search(doc, query, synonyms) {
    const q = String(query == null ? '' : query).trim();
    if (!q) return [];
    const phrase = isPhraseQuery(q);
    // 扩展项只保留与输入词不同的同义词；输入词本身永远按精确命中处理
    const terms = phrase
      ? [q]
      : [q, ...expandTerms(q, synonyms || []).filter((t) => t !== q)];
    const hits = [];

    for (const paragraph of allParagraphs(doc)) {
      const collected = [];
      for (const term of terms) {
        const matchType = term === q ? 'exact' : 'synonym';
        for (const occ of findOccurrences(paragraph.text, term)) {
          if (!phrase && !wordBoundaryOk(paragraph.text, occ.start, occ.end)) continue;
          collected.push({ ...occ, term, matchType });
        }
      }
      // 范围重叠时精确命中优先；与任何精确命中重叠的同义词命中丢弃
      // （如"停止运行"已精确命中，其内部的"停机"不应再以同义词身份出现）
      const exactRanges = collected.filter((c) => c.matchType === 'exact');
      const picked = collected.filter((c) => {
        if (c.matchType === 'exact') return true;
        return !exactRanges.some((x) => c.start < x.end && x.start < c.end);
      });
      // 同义词之间再做一次重叠去重
      const dedupSyn = [];
      for (const c of picked) {
        const clash = dedupSyn.find((x) => c.start < x.end && x.start < c.end);
        if (!clash) dedupSyn.push(c);
      }
      dedupSyn.sort((a, b) => a.start - b.start || a.end - b.end);
      for (const c of dedupSyn) {
        hits.push(toHit(paragraph, c, c.term, c.matchType, q));
      }
    }
    return hits;
  }

  /* ---------- 收藏位置核对 ---------- */

  function bigramSet(text) {
    const t = String(text || '').replace(/\s+/g, '');
    const set = new Set();
    if (t.length === 1) set.add(t);
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  }

  // 字符二元组 Dice 相似度，用于在多个候选间按上下文择优
  function similarity(a, b) {
    const A = bigramSet(a);
    const B = bigramSet(b);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const x of A) if (B.has(x)) inter++;
    return (2 * inter) / (A.size + B.size);
  }

  function contextScore(paragraph, occ, locator) {
    const sentences = splitSentences(paragraph.text);
    const { index } = sentenceAt(sentences, occ.start);
    let score = 0;
    if (index > 0) score += similarity(sentences[index - 1].text, locator.before);
    if (index >= 0 && index + 1 < sentences.length) {
      score += similarity(sentences[index + 1].text, locator.after);
    }
    return score;
  }

  function withContext(paragraph, occ) {
    const sentences = splitSentences(paragraph.text);
    const { index } = sentenceAt(sentences, occ.start);
    return {
      paragraphId: paragraph.id,
      sectionNumber: paragraph.sectionNumber,
      sectionTitle: paragraph.sectionTitle,
      chapterTitle: paragraph.chapterTitle,
      start: occ.start,
      end: occ.end,
      surface: occ.surface,
      before: index > 0 ? sentences[index - 1].text : '',
      hitSentence: index >= 0 ? sentences[index].text : paragraph.text,
      after: index >= 0 && index + 1 < sentences.length ? sentences[index + 1].text : '',
    };
  }

  /**
   * 核对一条收藏：
   *  - confirmed：唯一匹配，或多候选中上下文唯一最优 → 自动定位
   *  - ambiguous：存在两个并列候选 → 需要用户确认
   *  - missing：目标文字消失；globalCandidates 给出在其他段落找到的同文候选
   */
  function verifyFavorite(doc, favorite) {
    const locator = favorite.locator;
    // 用户已在并列候选中裁决过：只要该位置的原文文字仍与定位符一致，就维持确认
    if (locator.resolvedByUser) {
      const paragraph = findParagraph(doc, locator.paragraphId);
      if (paragraph && paragraph.text.slice(locator.start, locator.end) === locator.surface) {
        return {
          status: 'confirmed',
          reason: 'user-resolved',
          candidate: withContext(paragraph, { start: locator.start, end: locator.end, surface: locator.surface }),
          candidates: [],
          globalCandidates: [],
        };
      }
    }
    const paragraph = findParagraph(doc, locator.paragraphId);
    if (!paragraph) {
      return { status: 'missing', reason: 'paragraph-gone', candidates: [], globalCandidates: [] };
    }

    const occurrences = findOccurrences(paragraph.text, locator.surface);
    if (occurrences.length === 0) {
      return {
        status: 'missing',
        reason: 'surface-gone',
        candidates: [],
        globalCandidates: globalSearch(doc, locator.surface, locator.paragraphId),
      };
    }
    if (occurrences.length === 1) {
      return {
        status: 'confirmed',
        reason: 'unique',
        candidate: withContext(paragraph, occurrences[0]),
        candidates: [],
        globalCandidates: [],
      };
    }

    const scored = occurrences.map((occ) => ({
      ...withContext(paragraph, occ),
      score: contextScore(paragraph, occ, locator),
    }));
    const top = Math.max(...scored.map((s) => s.score));
    const winners = scored.filter((s) => s.score === top);
    if (top > 0 && winners.length === 1) {
      return {
        status: 'confirmed',
        reason: 'context',
        candidate: winners[0],
        candidates: [],
        globalCandidates: [],
      };
    }
    return { status: 'ambiguous', reason: 'tie', candidates: scored, globalCandidates: [] };
  }

  function globalSearch(doc, surface, excludeParagraphId) {
    const out = [];
    for (const paragraph of allParagraphs(doc)) {
      if (paragraph.id === excludeParagraphId) continue;
      for (const occ of findOccurrences(paragraph.text, surface)) {
        out.push(withContext(paragraph, occ));
      }
    }
    return out;
  }

  /* ---------- 修订 ---------- */

  // overrides: [{paragraphId, newText}]，返回修订后的新文档（不改原对象）
  function applyOverrides(doc, overrides) {
    const clone = JSON.parse(JSON.stringify(doc));
    const byId = new Map(overrides.map((o) => [o.paragraphId, o.newText]));
    for (const chapter of clone.chapters || []) {
      for (const section of chapter.sections || []) {
        for (const paragraph of section.paragraphs || []) {
          if (byId.has(paragraph.id)) paragraph.text = byId.get(paragraph.id);
        }
      }
    }
    return clone;
  }

  return {
    normalize,
    splitSentences,
    sentenceAt,
    allParagraphs,
    findParagraph,
    isPhraseQuery,
    expandTerms,
    findOccurrences,
    wordBoundaryOk,
    search,
    verifyFavorite,
    similarity,
    applyOverrides,
  };
});
