/* 核心逻辑: 公开范围解析、外发版构建、引用检查、导出、差异比较。
 * 同时供浏览器 (script 标签) 与 Node (require) 使用, 不依赖 DOM。
 */
(function (global) {
  'use strict';

  const REF_RE = /\[\[(#|fn:)([A-Za-z0-9_-]+)\]\]/g;

  /* ---------- 基础遍历 ---------- */

  function parseRefs(text) {
    const refs = [];
    REF_RE.lastIndex = 0;
    let m;
    while ((m = REF_RE.exec(text))) {
      refs.push({ kind: m[1] === '#' ? 'section' : 'footnote', id: m[2], raw: m[0] });
    }
    return refs;
  }

  function walkSections(doc, fn, ancestors) {
    ancestors = ancestors || [];
    fn(doc, ancestors);
    (doc.children || []).forEach(function (c) {
      walkSections(c, fn, ancestors.concat([doc]));
    });
  }

  function findSection(doc, id) {
    let found = null;
    walkSections(doc, function (s) { if (s.id === id) found = s; });
    return found;
  }

  /* 在任意节点 (章节/段落/脚注) 中按 id 查找, 返回 {node, kind} */
  function findAny(doc, id) {
    let found = null;
    walkSections(doc, function (s) {
      if (s.id === id) found = { node: s, kind: 'section' };
      (s.blocks || []).forEach(function (b) {
        if (b.id === id) found = { node: b, kind: 'block' };
      });
      (s.footnotes || []).forEach(function (f) {
        if (f.id === id) found = { node: f, kind: 'footnote' };
      });
    });
    return found;
  }

  function findFootnote(doc, id) {
    const r = findAny(doc, id);
    return r && r.kind === 'footnote' ? r.node : null;
  }

  function nodeLabel(doc, id) {
    const r = findAny(doc, id);
    if (!r) return id;
    if (r.kind === 'section') return '章节「' + r.node.title + '」';
    if (r.kind === 'footnote') return '脚注「' + truncate(r.node.text) + '」';
    return (r.node.type === 'aside' ? '旁注「' : '段落「') + truncate(r.node.text) + '」';
  }

  function truncate(s, n) {
    s = String(s);
    return s.length > (n || 18) ? s.slice(0, n || 18) + '…' : s;
  }

  /* ---------- 范围解析 ----------
   * 每个节点有效范围 = 自身显式设置, 否则沿章节链向上继承。root 默认 public。
   * 返回 Map: id -> 'public' | 'internal' (覆盖章节/段落/脚注)。
   */
  function resolveScopes(doc) {
    const map = new Map();
    (function rec(sec, inherited) {
      const secScope = sec.scope && sec.scope !== 'inherit' ? sec.scope : inherited;
      map.set(sec.id, secScope);
      (sec.blocks || []).forEach(function (b) {
        map.set(b.id, b.scope && b.scope !== 'inherit' ? b.scope : secScope);
      });
      (sec.footnotes || []).forEach(function (f) {
        map.set(f.id, f.scope && f.scope !== 'inherit' ? f.scope : secScope);
      });
      (sec.children || []).forEach(function (c) { rec(c, secScope); });
    })(doc, 'public');
    return map;
  }

  /* ---------- 外发版构建 ----------
   * decisions: { refKey: 'remove' } —— 对指向内部内容的引用, 选择从外发版移除。
   * (另一种处理 "改为公开指向" 通过把目标节点 scope 改为 public 实现, 不在此处。)
   * 返回:
   *   title, sections: [{id, number, depth, title, blocks:[{id,type,text}]}],
   *   footnotes: [{id, num, text}],
   *   warnings: [{refKey, blockId, blockText, targetId, targetKind, targetLabel}],
   *   lines: 纯文本行 (用于冻结/比较)
   */
  function buildExternal(doc, decisions) {
    decisions = decisions || {};
    const scopes = resolveScopes(doc);

    // 1. 章节可见性: 有效范围为 public 且所有祖先章节均可见
    const included = new Set();
    (function mark(sec, parentIncluded) {
      const inc = parentIncluded && scopes.get(sec.id) === 'public';
      if (inc) included.add(sec.id);
      (sec.children || []).forEach(function (c) { mark(c, inc); });
    })(doc, true);

    // 2. 连续章节编号
    const numbers = new Map();
    (function number(sec, prefix) {
      if (!included.has(sec.id)) return;
      let n = 0;
      (sec.children || []).forEach(function (c) {
        if (!included.has(c.id)) return;
        n += 1;
        const num = prefix ? prefix + '.' + n : String(n);
        numbers.set(c.id, num);
        number(c, num);
      });
    })(doc, '');

    // 3. 脚注: 仅收录可见章节中有效范围为 public 的脚注, 连续重编号
    const fnNums = new Map();
    const footnotes = [];
    walkSections(doc, function (sec) {
      if (!included.has(sec.id)) return;
      (sec.footnotes || []).forEach(function (f) {
        if (scopes.get(f.id) === 'public') {
          fnNums.set(f.id, footnotes.length + 1);
          footnotes.push({ id: f.id, num: footnotes.length + 1, text: f.text });
        }
      });
    });

    // 4. 渲染段落, 解析引用, 收集悬空引用警告
    const warnings = [];
    const sections = [];

    function resolveRef(ref, blockId, refIndex) {
      const refKey = blockId + ':' + ref.kind + ':' + ref.id + ':' + refIndex;
      if (ref.kind === 'section') {
        if (included.has(ref.id) && numbers.has(ref.id)) {
          const t = findSection(doc, ref.id);
          return { text: '§' + numbers.get(ref.id) + ' ' + t.title };
        }
      } else {
        if (fnNums.has(ref.id)) return { text: '[' + fnNums.get(ref.id) + ']' };
      }
      // 悬空引用: 目标缺失或不在外发版中
      if (decisions[refKey] === 'remove') return { text: '' };
      const target = findAny(doc, ref.id);
      warnings.push({
        refKey: refKey,
        blockId: blockId,
        targetId: ref.id,
        targetKind: ref.kind,
        targetLabel: target ? nodeLabel(doc, ref.id) : '(不存在的目标 ' + ref.id + ')',
        targetExists: !!target,
      });
      return { text: '⟦未处理的引用: ' + ref.raw + '⟧' };
    }

    function renderText(block) {
      const refs = parseRefs(block.text);
      let out = '';
      let last = 0;
      REF_RE.lastIndex = 0;
      let m;
      let i = 0;
      while ((m = REF_RE.exec(block.text))) {
        out += block.text.slice(last, m.index);
        out += resolveRef(refs[i], block.id, i).text;
        last = m.index + m[0].length;
        i += 1;
      }
      out += block.text.slice(last);
      return out;
    }

    walkSections(doc, function (sec) {
      if (!included.has(sec.id)) return;
      const isRoot = sec.id === doc.id;
      const entry = {
        id: sec.id,
        number: isRoot ? '' : numbers.get(sec.id),
        depth: isRoot ? 0 : numbers.get(sec.id).split('.').length,
        title: sec.title,
        blocks: [],
      };
      (sec.blocks || []).forEach(function (b) {
        if (scopes.get(b.id) !== 'public') return;
        entry.blocks.push({ id: b.id, type: b.type, text: renderText(b) });
      });
      sections.push(entry);
    });

    // 5. 纯文本行 (冻结/比较/复制用)
    const lines = [];
    sections.forEach(function (sec) {
      lines.push(sec.number ? sec.number + ' ' + sec.title : sec.title);
      sec.blocks.forEach(function (b) {
        lines.push((b.type === 'aside' ? '旁注: ' : '') + b.text);
      });
    });
    footnotes.forEach(function (f) { lines.push('[' + f.num + '] ' + f.text); });

    return { title: doc.title, sections: sections, footnotes: footnotes, warnings: warnings, lines: lines };
  }

  /* ---------- 章节范围切换预览 ----------
   * 模拟把 sectionId 的 scope 改为 newScope, 对比前后有效范围。
   * 返回 { affected: [...随动变化的节点], pinned: [...子树内已有单独设置的节点] }
   */
  function previewSectionScope(doc, sectionId, newScope) {
    const before = resolveScopes(doc);
    const sec = findSection(doc, sectionId);
    const oldScope = sec.scope;
    sec.scope = newScope;
    const after = resolveScopes(doc);
    sec.scope = oldScope;

    const affected = [];
    const pinned = [];
    walkSections(sec, function (s) {
      const nodes = [{ id: s.id, kind: 'section', title: s.title, scope: s.scope }];
      (s.blocks || []).forEach(function (b) {
        nodes.push({ id: b.id, kind: b.type === 'aside' ? 'aside' : 'para', title: truncate(b.text), scope: b.scope });
      });
      (s.footnotes || []).forEach(function (f) {
        nodes.push({ id: f.id, kind: 'footnote', title: truncate(f.text), scope: f.scope });
      });
      nodes.forEach(function (n) {
        if (n.id === sectionId) return;
        const b = before.get(n.id);
        const a = after.get(n.id);
        if (b !== a) {
          affected.push({ id: n.id, kind: n.kind, title: n.title, from: b, to: a });
        } else if (n.scope && n.scope !== 'inherit') {
          pinned.push({ id: n.id, kind: n.kind, title: n.title, scope: n.scope });
        }
      });
    });
    return { affected: affected, pinned: pinned };
  }

  /* ---------- 导出 ----------
   * 生成自包含 HTML, 只含外发内容; 内嵌 JSON 供 "重新打开"。
   */
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function generateExport(doc, decisions, exportedAt) {
    const ext = buildExternal(doc, decisions);
    const payload = {
      title: ext.title,
      exportedAt: exportedAt || new Date().toISOString(),
      sections: ext.sections.map(function (s) {
        return { number: s.number, depth: s.depth, title: s.title,
                 blocks: s.blocks.map(function (b) { return { type: b.type, text: b.text }; }) };
      }),
      footnotes: ext.footnotes.map(function (f) { return { num: f.num, text: f.text }; }),
    };

    let body = '<h1>' + escapeHtml(ext.title) + '</h1>\n';
    ext.sections.forEach(function (sec) {
      if (sec.id === doc.id) return; // root 标题已输出
      const tag = 'h' + Math.min(sec.depth + 1, 6);
      body += '<' + tag + '>' + escapeHtml(sec.number + ' ' + sec.title) + '</' + tag + '>\n';
      sec.blocks.forEach(function (b) {
        if (b.type === 'aside') {
          body += '<aside>' + escapeHtml(b.text) + '</aside>\n';
        } else {
          body += '<p>' + escapeHtml(b.text) + '</p>\n';
        }
      });
    });
    if (ext.footnotes.length) {
      body += '<section class="footnotes"><h2>脚注</h2>\n<ol>\n';
      ext.footnotes.forEach(function (f) {
        body += '<li>' + escapeHtml(f.text) + '</li>\n';
      });
      body += '</ol></section>\n';
    }

    return '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      '<title>' + escapeHtml(ext.title) + ' (外发版)</title>\n' +
      '<style>body{font-family:system-ui,sans-serif;max-width:46em;margin:2em auto;padding:0 1em;line-height:1.7}' +
      'aside{border-left:3px solid #999;padding-left:.8em;color:#555}' +
      '.footnotes{border-top:1px solid #ccc;margin-top:2em;font-size:.9em}</style>\n' +
      '</head>\n<body>\n' + body +
      '<script type="application/json" id="external-doc">' +
      escapeHtml(JSON.stringify(payload)) +
      '</scr' + 'ipt>\n</body>\n</html>\n';
  }

  /* 从导出的 HTML 中提取内嵌 JSON (重新打开的解析入口, 纯字符串实现) */
  function parseExport(html) {
    const m = html.match(/<script type="application\/json" id="external-doc">([\s\S]*?)<\/script>/);
    if (!m) return null;
    const unescaped = m[1]
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    return JSON.parse(unescaped);
  }

  /* ---------- 行级差异 (LCS) ---------- */
  function diffLines(a, b) {
    const n = a.length;
    const m = b.length;
    const dp = [];
    let i, j;
    for (i = 0; i <= n; i++) { dp.push(new Array(m + 1).fill(0)); }
    for (i = n - 1; i >= 0; i--) {
      for (j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i++; }
      else { out.push({ type: 'add', text: b[j] }); j++; }
    }
    while (i < n) { out.push({ type: 'del', text: a[i] }); i++; }
    while (j < m) { out.push({ type: 'add', text: b[j] }); j++; }
    return out;
  }

  const Core = {
    parseRefs: parseRefs,
    walkSections: walkSections,
    findSection: findSection,
    findAny: findAny,
    findFootnote: findFootnote,
    nodeLabel: nodeLabel,
    resolveScopes: resolveScopes,
    buildExternal: buildExternal,
    previewSectionScope: previewSectionScope,
    generateExport: generateExport,
    parseExport: parseExport,
    diffLines: diffLines,
    escapeHtml: escapeHtml,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else global.Core = Core;
})(typeof window !== 'undefined' ? window : globalThis);
