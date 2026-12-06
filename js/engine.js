/*!
 * 边批小样铺 —— 纯排版引擎（无 DOM 依赖）
 * 坐标约定：纸边轨道沿竖直方向分成若干「行槽」，槽号 0 在最上。
 * 正文为从右往左的竖排列：page.text 按阅读顺序逐字编号，
 * 第 i 字位于 col = floor(i / rows)（col 0 为最右列），row = i % rows。
 * 旁注占用连续的 L 个行槽；预留印记 / 页码也是轨道内不可占区间。
 * 浏览器与 Node 均可加载（UMD）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MarginalEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const EDGES = ['right', 'left']; // 右纸边、左纸边
  const CHARS_PER_LINE = 9;        // 旁注卡片在固定宽度下每行约 9 个全角字（与 CSS 对齐）
  const DEFAULT_PRIORITY = 3;      // 优先级 1(低)…5(高)

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const overlap = (a, b) => a.start < b.start + b.len && b.start < a.start + a.len;

  /* ------------------------------------------------------------------ */
  /* 内置短文（正文网格只收汉字，标点不占格；标题/作者单独展示）            */
  /* ------------------------------------------------------------------ */
  const TEXTS = [
    {
      id: 'loushi', title: '陋室铭', author: '唐 · 刘禹锡',
      body: '山不在高有仙则名水不在深有龙则灵斯是陋室惟吾德馨苔痕上阶绿草色入帘青谈笑有鸿儒往来无白丁可以调素琴阅金经无丝竹之乱耳无案牍之劳形南阳诸葛庐西蜀子云亭孔子云何陋之有',
    },
    {
      id: 'ailian', title: '爱莲说', author: '宋 · 周敦颐',
      body: '水陆草木之花可爱者甚蕃晋陶渊明独爱菊自李唐来世人甚爱牡丹予独爱莲之出淤泥而不染濯清涟而不妖中通外直不蔓不枝香远益清亭亭净植可远观而不可亵玩焉予谓菊花之隐逸者也牡丹花之富贵者也莲花之君子者也噫菊之爱陶后鲜有闻莲之爱同予者何人牡丹之爱宜乎众矣',
    },
    {
      id: 'chengtian', title: '记承天寺夜游', author: '宋 · 苏轼',
      body: '元丰六年十月十二日夜解衣欲睡月色入户欣然起行念无与为乐者遂至承天寺寻张怀民怀民亦未寝相与步于中庭庭下如积水空明水中藻荇交横盖竹柏影也何夜无月何处无竹柏但少闲人如吾两人者耳',
    },
  ];

  /* ------------------------------------------------------------------ */
  /* 几何 / 映射                                                         */
  /* ------------------------------------------------------------------ */
  function cellOf(page, index) {
    const R = page.rows;
    return { i: index, col: Math.floor(index / R), row: index % R };
  }

  /** 锚点覆盖的行范围中心（槽坐标，浮点数），用于「就近」。 */
  function anchorTarget(page, note) {
    const a = clamp(note.a0, 0, page.text.length - 1);
    const b = clamp(note.a1 - 1, 0, page.text.length - 1);
    const ca = cellOf(page, a);
    const cb = cellOf(page, b);
    const rMin = Math.min(ca.row, cb.row);
    const rMax = Math.max(ca.row, cb.row);
    return (rMin + rMax + 1) / 2;
  }

  function anchorEndpoints(page, note) {
    const a = clamp(note.a0, 0, page.text.length - 1);
    const b = clamp(note.a1 - 1, 0, page.text.length - 1);
    return [cellOf(page, a), cellOf(page, b)];
  }

  function anchorText(page, note) {
    return page.text.slice(clamp(note.a0, 0, page.text.length), clamp(note.a1, 0, page.text.length));
  }

  /** 旁注占多少行槽：手工指定优先，否则按字数估算（用户实测后可写回 lines）。 */
  function noteLineCount(note) {
    if (Number.isInteger(note.lines) && note.lines > 0) return note.lines;
    const text = String(note.text || '');
    if (!text) return 1;
    return text.split('\n').reduce((sum, seg) => {
      const len = [...seg].length; // 按码点计数，避免 emoji/代理对算错
      return sum + Math.max(1, Math.ceil(len / CHARS_PER_LINE));
    }, 0);
  }

  /** 把预留区间解析成绝对槽位（at:'bottom' 的区块随纸张行数贴底）。 */
  function resolvedReservations(page) {
    const out = { right: [], left: [] };
    for (const r of page.reservations || []) {
      const edge = EDGES.includes(r.edge) ? r.edge : 'right';
      const len = clamp(r.len | 0 || 1, 1, page.rows);
      let start;
      if (r.at === 'bottom') start = Math.max(0, page.rows - len);
      else start = clamp(r.start | 0 || 0, 0, Math.max(0, page.rows - len));
      out[edge].push({ id: r.id, kind: r.kind || 'reserve', label: r.label || '预留地', start, len });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* 排序：正文出现先后 → 同锚点优先级（高先）→ 人工顺序                   */
  /* ------------------------------------------------------------------ */
  function compareNotes(a, b) {
    if (a.a0 !== b.a0) return a.a0 - b.a0;
    const pa = a.priority ?? DEFAULT_PRIORITY;
    const pb = b.priority ?? DEFAULT_PRIORITY;
    if (pb !== pa) return pb - pa;
    const oa = a.manualOrder ?? a.createdAt ?? 0;
    const ob = b.manualOrder ?? b.createdAt ?? 0;
    if (oa !== ob) return oa - ob;
    return a.id < b.id ? -1 : 1;
  }

  /* ------------------------------------------------------------------ */
  /* 槽位搜索                                                             */
  /* ------------------------------------------------------------------ */
  function canPlace(start, len, cap, busy) {
    if (start < 0 || start + len > cap) return false;
    const cand = { start, len };
    return !busy.some((b) => overlap(cand, b));
  }

  /** 在一条纸边上找离 target 最近、且不与 busy 相交的连续 len 槽。 */
  function nearestInterval(cap, len, target, busy) {
    let best = null;
    for (let s = 0; s + len <= cap; s += 1) {
      if (!canPlace(s, len, cap, busy)) continue;
      const center = s + len / 2;
      const score = Math.abs(center - target);
      if (!best || score < best.score - 1e-9 || (Math.abs(score - best.score) < 1e-9 && s < best.start)) {
        best = { start: s, len, score };
      }
    }
    return best;
  }

  function pinConflictReason(page, pin, len, busy) {
    if (pin.start < 0 || pin.start + len > page.rows) {
      return `钉位第 ${pin.start + 1}–${pin.start + len} 行超出当前纸高（共 ${page.rows} 行）`;
    }
    const hit = busy.find((b) => overlap({ start: pin.start, len }, b));
    if (hit) return `钉位与「${hit.label || '已排旁注'}」相挤，第 ${pin.start + 1}–${pin.start + len} 行放不下`;
    return '钉位已无空间';
  }

  /* ------------------------------------------------------------------ */
  /* 主排版                                                               */
  /* ------------------------------------------------------------------ */
  /**
   * 主排版核心。opts.releasePinId：这次试排临时释放某条钉注（仅用于预览）。
   */
  function layoutCore(page, opts = {}) {
    const cap = page.rows;
    const reservations = resolvedReservations(page);
    const busy = {
      right: reservations.right.map((r) => ({ ...r })),
      left: reservations.left.map((r) => ({ ...r })),
    };
    const notes = (page.notes || []).slice().sort(compareNotes);
    const placements = {};
    const overflow = [];
    const conflicts = [];

    for (const note of notes) {
      const len = noteLineCount(note);
      const target = anchorTarget(page, note);
      const allowed = (note.edges || []).filter((e) => EDGES.includes(e));
      const edges = allowed.length ? allowed : EDGES.slice();

      // 手工钉住：保留原意图；放不下就标冲突，并把钉位当作占位幽灵，让其它注绕开。
      if (note.pin && opts.releasePinId !== note.id) {
        const pin = note.pin;
        if (canPlace(pin.start, len, cap, busy[pin.edge])) {
          placements[note.id] = { edge: pin.edge, start: pin.start, len, pinned: true, conflict: false };
          busy[pin.edge].push({ start: pin.start, len, noteId: note.id, label: note.text.slice(0, 6) });
          continue;
        }
        const reason = pinConflictReason(page, pin, len, busy[pin.edge]);
        conflicts.push({ noteId: note.id, reason, pin: { ...pin }, len });
        placements[note.id] = {
          edge: pin.edge, start: pin.start, len, pinned: true, conflict: true, conflictReason: reason,
        };
        busy[pin.edge].push({ start: pin.start, len, noteId: note.id, ghost: true, label: '钉位冲突' });
        continue;
      }

      let chosen = null;
      for (const edge of edges) {
        const iv = nearestInterval(cap, len, target, busy[edge]);
        if (iv) { chosen = { edge, start: iv.start, len }; break; } // 按允许纸边的偏好顺序
      }

      if (chosen) {
        placements[note.id] = { ...chosen, pinned: false };
        busy[chosen.edge].push({ start: chosen.start, len, noteId: note.id, label: note.text.slice(0, 6) });
      } else {
        placements[note.id] = { edge: 'page-end', start: overflow.length, len, pinned: false };
        overflow.push(note.id);
      }
    }

    return { order: notes.map((n) => n.id), placements, overflow, conflicts };
  }

  /**
   * 对外排版入口。
   * opts.previewReleaseId：在正式排版之外，再以「临时释放该钉注」重排一版，
   * 把该注的试排结果挂到 result.releasePreview（原页面钉状态不变）。
   */
  function layoutPage(page, opts = {}) {
    const result = layoutCore(page, { releasePinId: opts.releasePinId });
    if (opts.previewReleaseId) {
      const released = layoutCore(page, { releasePinId: opts.previewReleaseId });
      result.releasePreview = released.placements[opts.previewReleaseId] || null;
      result.releasedLayout = released;
    }
    return result;
  }

  /** 对比两版布局，标出换边 / 挪到页末 / 槽位移动。 */
  function diffLayout(prev, next) {
    const changes = [];
    const prevMap = prev || {};
    for (const id of Object.keys(next.placements)) {
      const p = prevMap[id];
      const q = next.placements[id];
      if (!p) continue;
      const loc = (x) => (x.edge === 'page-end' ? '页末' : `${x.edge === 'right' ? '右' : '左'}边第${x.start + 1}行`);
      if (p.edge !== q.edge) {
        let type = 'edge-switch';
        if (q.edge === 'page-end') type = 'to-end';
        else if (p.edge === 'page-end') type = 'from-end';
        changes.push({ noteId: id, type, from: loc(p), to: loc(q), fromEdge: p.edge, toEdge: q.edge });
      } else if (p.edge !== 'page-end' && p.start !== q.start) {
        changes.push({ noteId: id, type: 'shift', from: loc(p), to: loc(q), fromEdge: p.edge, toEdge: q.edge });
      }
    }
    return changes;
  }

  function placementMap(layout) {
    const m = {};
    for (const [id, p] of Object.entries(layout.placements)) m[id] = { edge: p.edge, start: p.start };
    return m;
  }

  /* ------------------------------------------------------------------ */
  /* 工厂：题设第 5 条的标准样例                                           */
  /* ------------------------------------------------------------------ */
  /**
   * 一页左右边各 3 行；正文先后两条旁注各 2 行，均首选右、也允许左。
   * 初始：右排第一条、左排第二条。左边预留 2 行后：页末只多第二条。
   */
  function createScenarioPage(opts = {}) {
    const withPageNumber = opts.withPageNumber !== false;
    const page = {
      id: 'scenario',
      kind: 'scenario',
      title: '题设验收样例 · 左右边各 3 行',
      subtitle: '两条 2 行批语 · 首选右边 · 左边预留 2 行',
      text: '月出于东山之上徘徊于斗牛之间', // 14 字；rows=3 → 5 列
      rows: 3,
      pageNoLabel: '样',
      reservations: [],
      notes: [
        {
          id: 'sc-a', createdAt: 1, manualOrder: 1,
          text: '起势开阔，四字立住全篇。', // 12 字 → 恰好 2 行（每行 9 字）
          a0: 0, a1: 2, // 锚「月出」（最右列首）
          priority: 4, edges: ['right', 'left'], lines: 2,
        },
        {
          id: 'sc-b', createdAt: 2, manualOrder: 2,
          text: '两列相承处，当从同一角落连读。', // 14 字 → 2 行
          a0: 7, a1: 9, // 锚「徘徊」（第 3 列下部）
          priority: 3, edges: ['right', 'left'], lines: 2,
        },
      ],
    };
    if (withPageNumber) {
      // 页码占每条纸边最底 1 槽（第 3 行），旁注不得占用。
      page.reservations.push(
        { id: 'sc-pn-r', edge: 'right', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
        { id: 'sc-pn-l', edge: 'left', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
      );
    }
    return page;
  }

  function reserveLeftTwoLines(page) {
    if ((page.reservations || []).some((r) => r.id === 'sc-seal-l')) return page;
    page.reservations.push({
      id: 'sc-seal-l', edge: 'left', kind: 'seal', label: '预留印记', len: 2, start: 0,
    });
    return page;
  }

  /* ------------------------------------------------------------------ */
  /* 工厂：三页内置短文手抄本（含预排批语、预留地、一条钉注）              */
  /* ------------------------------------------------------------------ */
  function findPhrase(text, phrase) {
    const i = text.indexOf(phrase);
    if (i < 0) throw new Error(`内置短文中找不到锚点短语：${phrase}`);
    return [i, i + [...phrase].length];
  }

  /** 把锚点扩成跨过最近列界（rows 的倍数）的区间，用于演示跨列两端跳转。 */
  function crossBoundaryRange(text, rows, near) {
    const boundaries = [];
    for (let b = rows; b < text.length; b += rows) boundaries.push(b);
    let best = boundaries[0];
    let bestD = Infinity;
    for (const b of boundaries) {
      const d = Math.min(Math.abs(b - near[0]), Math.abs(b - (near[1] - 1)));
      if (d < bestD) { bestD = d; best = b; }
    }
    let s = best - 2;
    let e = best + 2;
    if (e > text.length) { e = text.length; s = Math.max(0, e - 4); }
    if (s < 0) { s = 0; e = Math.min(text.length, 4); }
    return [s, e];
  }

  function createManuscriptPages() {
    const pages = [];

    /* ---- 第一页：陋室铭（16 行/列，6 列） ---- */
    {
      const t = TEXTS[0].body;
      const rows = 16;
      const [d0, d1] = findPhrase(t, '惟吾德馨');
      const [g0, g1] = findPhrase(t, '苔痕上阶绿');
      const cross = crossBoundaryRange(t, rows, findPhrase(t, '孔子云'));
      pages.push({
        id: 'p-loushi', kind: 'text', textId: 'loushi',
        title: TEXTS[0].title, author: TEXTS[0].author,
        text: t, rows, pageNoLabel: '一',
        reservations: [
          { id: 'lm-seal-r', edge: 'right', kind: 'seal', label: '预留印记', len: 2, start: 0 },
          { id: 'lm-pn-r', edge: 'right', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
          { id: 'lm-pn-l', edge: 'left', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
        ],
        notes: [
          {
            id: 'lm-n1', createdAt: 1, manualOrder: 1,
            text: '「德馨」二字是全篇根柢，以下皆从此生发。',
            a0: d0, a1: d1, priority: 4, edges: ['right', 'left'],
          },
          {
            id: 'lm-n2', createdAt: 2, manualOrder: 2,
            text: '此联以青绿之色写陋室之景，苔痕上阶、草色入帘，动静相涵，可与《归去来兮辞》园日涉以成趣并读。',
            a0: g0, a1: g1, priority: 2, edges: ['right', 'left'],
          },
          {
            id: 'lm-n3', createdAt: 3, manualOrder: 3,
            text: '跨列批：此段恰在两列接缝，两端角标都可点回本条。',
            a0: cross[0], a1: cross[1], priority: 3, edges: ['left', 'right'],
          },
        ],
      });
    }

    /* ---- 第二页：爱莲说（18 行/列，7 列）；含一条已钉住的批语，供缩纸冲突演示 ---- */
    {
      const t = TEXTS[1].body;
      const rows = 18;
      const [a0, a1] = findPhrase(t, '出淤泥而不染');
      const [b0, b1] = findPhrase(t, '可远观而不可亵玩焉');
      const cross = crossBoundaryRange(t, rows, findPhrase(t, '牡丹之爱'));
      pages.push({
        id: 'p-ailian', kind: 'text', textId: 'ailian',
        title: TEXTS[1].title, author: TEXTS[1].author,
        text: t, rows, pageNoLabel: '二',
        reservations: [
          { id: 'al-seal-r', edge: 'right', kind: 'seal', label: '预留印记', len: 2, start: 0 },
          { id: 'al-pn-r', edge: 'right', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
          { id: 'al-pn-l', edge: 'left', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
        ],
        notes: [
          {
            id: 'al-n1', createdAt: 1, manualOrder: 1,
            text: '「淤泥」「清涟」对举，写君子出处之节，钉在此处备校。',
            a0: a0, a1: a1, priority: 5, edges: ['right', 'left'],
            lines: 4,
            pin: { edge: 'right', start: 13 }, // 占 13–17 槽（底槽 17 为页码）；纸高缩到 12 即越界冲突
          },
          {
            id: 'al-n2', createdAt: 2, manualOrder: 2,
            text: '「远观」「亵玩」一拒一纳，作者分寸全在四字之间；后世题画多用此意。',
            a0: b0, a1: b1, priority: 3, edges: ['right', 'left'],
          },
          {
            id: 'al-n3', createdAt: 3, manualOrder: 3,
            text: '接缝处两列相承，注意角标同源。',
            a0: cross[0], a1: cross[1], priority: 2, edges: ['left', 'right'],
          },
        ],
      });
    }

    /* ---- 第三页：记承天寺夜游（16 行/列，6 列） ---- */
    {
      const t = TEXTS[2].body;
      const rows = 16;
      const [c0, c1] = findPhrase(t, '庭下如积水空明');
      const [d0, d1] = findPhrase(t, '但少闲人如吾两人者耳');
      pages.push({
        id: 'p-chengtian', kind: 'text', textId: 'chengtian',
        title: TEXTS[2].title, author: TEXTS[2].author,
        text: t, rows, pageNoLabel: '三',
        reservations: [
          { id: 'ct-seal-l', edge: 'left', kind: 'seal', label: '预留印记', len: 2, start: 0 },
          { id: 'ct-pn-r', edge: 'right', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
          { id: 'ct-pn-l', edge: 'left', kind: 'pagenum', label: '页码', len: 1, at: 'bottom' },
        ],
        notes: [
          {
            id: 'ct-n1', createdAt: 1, manualOrder: 1,
            text: '月光如水、藻荇交横，通篇只写一个「闲」字。',
            a0: c0, a1: c1, priority: 4, edges: ['right', 'left'],
          },
          {
            id: 'ct-n2', createdAt: 2, manualOrder: 2,
            text: '结句「闲人」与首句「夜」相应：既是自嘲，亦是自赏。',
            a0: d0, a1: d1, priority: 3, edges: ['right', 'left'],
          },
        ],
      });
    }

    pages.push(createScenarioPage());
    return pages;
  }

  function createWorkspace() {
    return {
      pages: createManuscriptPages(),
      currentPageId: 'p-loushi',
      focusNoteId: null,
      diff: null, // { reason, at, changes }
    };
  }

  /* ------------------------------------------------------------------ */
  /* 自检：题设第 5 条 + 其余关键规则                                     */
  /* ------------------------------------------------------------------ */
  function runReq5() {
    const steps = [];
    const page = createScenarioPage({ withPageNumber: false });
    const r0 = layoutPage(page);
    const a0 = r0.placements['sc-a'];
    const b0 = r0.placements['sc-b'];
    steps.push({
      name: '初始：左右边各 3 行，两条 2 行批语各就位（右一条、左一条）',
      ok: a0.edge === 'right' && b0.edge === 'left' && r0.overflow.length === 0
        && a0.len === 2 && b0.len === 2,
      detail: `第一条 → ${locText(a0)}；第二条 → ${locText(b0)}；页末：${r0.overflow.length ? r0.overflow.join(',') : '空'}`,
    });

    reserveLeftTwoLines(page);
    const r1 = layoutPage(page);
    const a1 = r1.placements['sc-a'];
    const b1 = r1.placements['sc-b'];
    steps.push({
      name: '左边预留 2 行后重排',
      ok: a1.edge === 'right' && r1.overflow.length === 1 && r1.overflow[0] === 'sc-b' && b1.edge === 'page-end',
      detail: `第一条仍在 ${locText(a1)}；第二条 → ${locText(b1)}；页末仅 ${r1.overflow.map(idName).join('、')}`,
    });

    // 带页码预留地的等价样例（UI 实页即此配置）
    const page2 = createScenarioPage({ withPageNumber: true });
    const s0 = layoutPage(page2);
    reserveLeftTwoLines(page2);
    const s1 = layoutPage(page2);
    steps.push({
      name: '含页码块时结论不变（页码占每条边底 1 槽）',
      ok: s0.placements['sc-a'].edge === 'right' && s0.placements['sc-b'].edge === 'left'
        && s1.overflow.length === 1 && s1.overflow[0] === 'sc-b',
      detail: `初始 ${locText(s0.placements['sc-a'])} / ${locText(s0.placements['sc-b'])}；预留后页末：${s1.overflow.map(idName).join('、') || '空'}`,
    });

    return { id: 'req5', title: '要求 5：3 行边样例与左边预留 2 行', ok: steps.every((s) => s.ok), steps };
  }

  function locText(p) {
    if (!p) return '无';
    if (p.edge === 'page-end') return '页末';
    return `${p.edge === 'right' ? '右边' : '左边'}第 ${p.start + 1} 行起（${p.len} 行）`;
  }
  function idName(id) {
    return id === 'sc-a' ? '第一条' : id === 'sc-b' ? '后一条' : id;
  }

  function runAllChecks() {
    const checks = [runReq5()];

    // 排序：同锚点先按优先级，再按人工顺序
    {
      const page = {
        id: 't-order', rows: 10, text: '甲乙丙丁戊己庚辛壬癸', reservations: [],
        notes: [
          { id: 'low', a0: 2, a1: 3, text: '低优先级', priority: 1, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
          { id: 'high', a0: 2, a1: 3, text: '高优先级', priority: 5, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
          { id: 'manual', a0: 2, a1: 3, text: '人工靠前', priority: 3, manualOrder: 1, edges: ['right', 'left'], lines: 1 },
          { id: 'manual2', a0: 2, a1: 3, text: '人工靠后', priority: 3, manualOrder: 2, edges: ['right', 'left'], lines: 1 },
          { id: 'early', a0: 0, a1: 1, text: '正文更早', priority: 1, manualOrder: 9, edges: ['right', 'left'], lines: 1 },
        ],
      };
      const r = layoutPage(page);
      const ok = JSON.stringify(r.order) === JSON.stringify(['early', 'high', 'manual', 'manual2', 'low']);
      checks.push({
        id: 'order', title: '要求 3：出现先后 → 同锚点优先级 → 人工顺序', ok,
        steps: [{ name: '队列顺序', ok, detail: r.order.join(' → ') }],
      });
    }

    // 跨列锚点两端映射到同一条注
    {
      const page = createManuscriptPages().find((p) => p.id === 'p-loushi');
      const crossNote = page.notes.find((n) => n.id === 'lm-n3');
      const [e0, e1] = anchorEndpoints(page, crossNote);
      const ok = e0.col !== e1.col;
      checks.push({
        id: 'cross-col', title: '要求 1：跨列选段两端同属一条旁注', ok,
        steps: [{
          name: 'lm-n3 锚点跨列', ok,
          detail: `端点 A：第 ${e0.col + 1} 列第 ${e0.row + 1} 字位（序号 ${e0.i}）；端点 B：第 ${e1.col + 1} 列第 ${e1.row + 1} 字位（序号 ${e1.i}）；两端角标均指向 ${crossNote.id}`,
        }],
      });
    }

    // 任何已排位置都不得与预留地相交
    {
      let ok = true; const msgs = [];
      for (const p of createManuscriptPages()) {
        const r = layoutPage(p);
        const res = resolvedReservations(p);
        for (const [id, pl] of Object.entries(r.placements)) {
          if (pl.edge === 'page-end' || pl.conflict) continue;
          for (const rv of res[pl.edge] || []) {
            if (overlap({ start: pl.start, len: pl.len }, rv)) { ok = false; msgs.push(`${p.id}/${id} 占了 ${rv.label}`); }
          }
        }
      }
      checks.push({ id: 'reserve', title: '要求 2：旁注不占预留印记 / 页码地', ok, steps: [{ name: '全页面区间互斥', ok, detail: ok ? '所有纸边排法均避开预留区间' : msgs.join('；') }] });
    }

    // 改长一条注 → diff 能标出换边 / 挪页末（级联）
    {
      const page = createScenarioPage({ withPageNumber: false });
      const before = layoutPage(page);
      const mapBefore = placementMap(before);
      page.notes[1].lines = null;
      page.notes[1].text = '这是一条被改得很长很长的批语，字数明显超过两行容量，足以把第二条挤到页末去看看效果如何。';
      const after = layoutPage(page);
      const changes = diffLayout(mapBefore, after);
      const touched = changes.filter((c) => c.noteId === 'sc-b' && (c.type === 'to-end' || c.type === 'edge-switch'));
      const ok = after.overflow.includes('sc-b') && touched.length === 1;
      checks.push({
        id: 'edit-diff', title: '要求 3：改写法后标出换边 / 挪到页末', ok,
        steps: [{ name: 'sc-b 改长后', ok, detail: changes.map((c) => `${c.noteId}:${c.type}(${c.from}→${c.to})`).join('；') || '无变动' }],
      });
    }

    // 钉注缩纸冲突 + 试释放一次
    {
      const page = createManuscriptPages().find((p) => p.id === 'p-ailian');
      const pin = page.notes.find((n) => n.id === 'al-n1').pin;
      const before = layoutPage(page);
      const pinnedBefore = before.placements['al-n1'];
      page.rows = 12; // 纸张缩小
      const shrunk = layoutPage(page);
      const conflict = shrunk.conflicts.find((c) => c.noteId === 'al-n1');
      const preview = layoutPage(page, { previewReleaseId: 'al-n1' });
      const pv = preview.releasePreview;
      const ok = !!pinnedBefore.pinned && pinnedBefore.edge === 'right'
        && !!conflict && shrunk.placements['al-n1'].conflict === true
        && !!pv && !(pv.edge === pin.edge && pv.start === pin.start);
      checks.push({
        id: 'pin-shrink', title: '要求 4：钉住缩纸冲突，保留意图并试释放', ok,
        steps: [
          { name: '缩纸前钉位', ok: pinnedBefore.pinned, detail: locText(pinnedBefore) },
          { name: '缩到 12 行后冲突', ok: !!conflict, detail: conflict ? conflict.reason : '未报冲突' },
          { name: '试释放一次的效果（不改变钉状态）', ok: !!pv, detail: pv ? `释放后将排到 ${locText(pv)}` : '无预览' },
        ],
      });
    }

    return checks;
  }

  return {
    EDGES, TEXTS, CHARS_PER_LINE, DEFAULT_PRIORITY,
    clone, clamp, overlap,
    cellOf, anchorTarget, anchorEndpoints, anchorText, noteLineCount,
    resolvedReservations, compareNotes, nearestInterval, canPlace,
    layoutPage, diffLayout, placementMap,
    createScenarioPage, reserveLeftTwoLines, createManuscriptPages, createWorkspace,
    runReq5, runAllChecks,
  };
});
