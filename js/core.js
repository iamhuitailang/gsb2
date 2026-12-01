/*
 * core.js — 打样验证页纯逻辑层
 * 不碰 DOM；浏览器挂 window.AP_CORE，Node 下 module.exports。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./data.js'));
  } else {
    root.AP_CORE = factory(root.AP_DATA);
  }
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  const STORAGE_KEY = 'allergy-proof-state-v1';

  function clone(obj) {
    if (typeof structuredClone === 'function') return structuredClone(obj);
    return JSON.parse(JSON.stringify(obj));
  }

  function sizeDef(sizeId) {
    return D.SIZES.find(function (s) {
      return s.id === sizeId;
    });
  }

  function allergenDef(id) {
    return D.ALLERGENS.find(function (a) {
      return a.id === id;
    });
  }

  function mainState(state) {
    return state.sizes.standard;
  }

  function mainEntryOf(state, allergenId) {
    return mainState(state).entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'body';
    });
  }

  /* ---------------- 文字成本与容量 ---------------- */

  // CJK 及全角字符按 2 个单位计，其余按 1；按码点切分避免代理对问题。
  function textCost(text) {
    if (!text) return 0;
    const chars = Array.from(text);
    return chars.reduce(function (sum, ch) {
      const code = ch.codePointAt(0);
      const wide =
        code >= 0x1100 &&
        (code <= 0x115f || //  Hangul Jamo
          code === 0x2329 ||
          code === 0x232a ||
          (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) || // CJK 部首/假名/谚文等
          (code >= 0xac00 && code <= 0xd7a3) || // Hangul 音节
          (code >= 0xf900 && code <= 0xfaff) || // CJK 兼容表意
          (code >= 0xfe30 && code <= 0xfe4f) || // CJK 兼容标点
          (code >= 0xff00 && code <= 0xff60) || // 全角 ASCII
          (code >= 0xffe0 && code <= 0xffe6) ||
          (code >= 0x20000 && code <= 0x3fffd)); // 扩展表意平面
      return sum + (wide ? 2 : 1);
    }, 0);
  }

  function entryLangText(entry, lang) {
    if (!entry) return null;
    if (entry.location === 'short') {
      const s = entry.shorts && entry.shorts[lang];
      return s ? s.text : null;
    }
    return entry.texts && entry.texts[lang] ? entry.texts[lang] : null;
  }

  function entryCost(entry) {
    let sum = D.ENTRY_OVERHEAD;
    if (entry.location === 'short') {
      D.LANGS.forEach(function (l) {
        const s = entry.shorts && entry.shorts[l.id];
        if (s) sum += textCost(s.text);
      });
    } else {
      D.LANGS.forEach(function (l) {
        sum += textCost(entryLangText(entry, l.id));
      });
    }
    return sum;
  }

  function labelCost(entries) {
    return D.BASE_COST + entries.reduce(function (sum, e) {
      return sum + entryCost(e);
    }, 0);
  }

  /* ---------------- 状态评估：缺失 / 重复 / 待确认 / 容量 ---------------- */

  function shortStatus(state, entry, lang) {
    const s = entry.shorts && entry.shorts[lang];
    if (!s) return 'missing';
    if (s.sourceType === 'manual') return 'confirmed';
    const main = mainEntryOf(state, entry.allergenId);
    if (!main) return 'confirmed';
    const mainText = D.BODY_VARIANTS[entry.allergenId][main.variantId][lang];
    const stale =
      s.sourceVariant !== main.variantId ||
      (s.sourceRev != null && s.sourceRev < main.rev) ||
      s.text !== mainText;
    return stale ? 'pending' : 'confirmed';
  }

  function entryFlags(state, sizeId, entry) {
    const flags = { missing: [], pending: [], confirmed: [] };
    if (entry.location !== 'short') return flags;
    D.LANGS.forEach(function (l) {
      const st = shortStatus(state, entry, l.id);
      if (st === 'missing') flags.missing.push(l.id);
      else if (st === 'pending') flags.pending.push(l.id);
      else flags.confirmed.push(l.id);
    });
    return flags;
  }

  // 返回每个尺寸的完整评估结果
  function evaluate(state) {
    const result = {};
    D.SIZES.forEach(function (size) {
      const box = state.sizes[size.id];
      const entries = box.entries;
      const present = new Set(entries.map(function (e) {
        return e.allergenId;
      }));

      // 缺失：规范要求但没有条目，或短句条目缺规范要求的语言文字
      const missing = [];
      size.required.forEach(function (aid) {
        const requiredLangs =
          (size.requiredLangs && size.requiredLangs[aid]) ||
          D.LANGS.map(function (l) {
            return l.id;
          });
        if (!present.has(aid)) {
          missing.push({ allergenId: aid, langs: requiredLangs.slice() });
          return;
        }
        const shortEntry = entries.find(function (e) {
          return e.allergenId === aid && e.location === 'short';
        });
        if (shortEntry) {
          const missLangs = requiredLangs.filter(function (lang) {
            return !shortEntry.shorts || !shortEntry.shorts[lang];
          });
          if (missLangs.length) missing.push({ allergenId: aid, langs: missLangs });
        }
      });

      // 重复：同一警示同时出现在正文与图标说明，按语言成对判定
      const dupGroups = [];
      const byAllergen = {};
      entries.forEach(function (e) {
        (byAllergen[e.allergenId] = byAllergen[e.allergenId] || []).push(e);
      });
      Object.keys(byAllergen).forEach(function (aid) {
        const group = byAllergen[aid];
        const body = group.find(function (e) {
          return e.location === 'body';
        });
        const icon = group.find(function (e) {
          return e.location === 'icon';
        });
        if (!body || !icon) return;
        const langs = D.LANGS.filter(function (l) {
          return entryLangText(body, l.id) && entryLangText(icon, l.id);
        }).map(function (l) {
          return l.id;
        });
        if (!langs.length) return;
        dupGroups.push({
          allergenId: aid,
          langs: langs,
          intentional: !!box.exceptions[aid],
          bodyEntryId: body.entryId,
          iconEntryId: icon.entryId,
        });
      });

      // 待确认：小号标上的抄录句落后于主标当前正文
      const pending = [];
      entries.forEach(function (e) {
        if (e.location !== 'short') return;
        D.LANGS.forEach(function (l) {
          if (shortStatus(state, e, l.id) === 'pending') {
            pending.push({
              entryId: e.entryId,
              allergenId: e.allergenId,
              lang: l.id,
            });
          }
        });
      });

      const used = labelCost(entries);
      // 装齐规范要求的理论最小成本：
      // 整条缺失按最短预置句补整套语言；条目存在但缺语言的只补缺口语言
      const fitAllCost =
        used +
        missing.reduce(function (sum, m) {
          const exists = entries.some(function (e) {
            return e.allergenId === m.allergenId && e.location === 'short';
          });
          return (
            sum +
            (exists ? 0 : D.ENTRY_OVERHEAD) +
            m.langs.reduce(function (a, lang) {
              return a + textCost(D.MANUAL_SHORTS[m.allergenId][lang]);
            }, 0)
          );
        }, 0);
      result[size.id] = {
        sizeId: size.id,
        missing: missing,
        dupGroups: dupGroups,
        pending: pending,
        used: used,
        capacity: size.capacity,
        overflow: used - size.capacity,
        fitAllCost: fitAllCost,
        cannotFitRequired: fitAllCost > size.capacity,
        frozen: !!box.frozen,
      };
    });
    return result;
  }

  /* ---------------- 主标改版 ---------------- */

  function switchMainVariant(state, allergenId, variantId) {
    const main = mainEntryOf(state, allergenId);
    if (!main || main.variantId === variantId) return false;
    main.variantId = variantId;
    main.rev += 1;
    main.texts = {
      zh: D.BODY_VARIANTS[allergenId][variantId].zh,
      en: D.BODY_VARIANTS[allergenId][variantId].en,
    };
    return true;
  }

  /* ---------------- 从主标复制到小号标 ---------------- */

  // 预览：逐语言给出当前文字、来源文字、变化类型、是否手工句
  function buildCopyPreview(state, toSizeId, allergenId) {
    const size = sizeDef(toSizeId);
    if (!size || size.role !== 'small') {
      return { ok: false, error: '只能复制到小号标签' };
    }
    const main = mainEntryOf(state, allergenId);
    if (!main) return { ok: false, error: '主标中没有该警示' };

    const box = state.sizes[toSizeId];
    const target = box.entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'short';
    });

    const rows = D.LANGS.map(function (l) {
      const sourceText = D.BODY_VARIANTS[allergenId][main.variantId][l.id];
      const cur = target && target.shorts ? target.shorts[l.id] : null;
      let changeKind;
      if (!cur) changeKind = 'new';
      else if (cur.text === sourceText) changeKind = 'same';
      else changeKind = 'change';
      return {
        lang: l.id,
        sourceType: 'copy',
        sourceVariant: main.variantId,
        sourceRev: main.rev,
        sourceText: sourceText,
        currentText: cur ? cur.text : null,
        currentSourceType: cur ? cur.sourceType : null,
        changeKind: changeKind,
        // 手工短句必须由用户决定去留，默认保留
        action: cur && cur.sourceType === 'manual' ? 'keep' : 'replace',
      };
    });

    return {
      ok: true,
      toSizeId: toSizeId,
      allergenId: allergenId,
      hasEntry: !!target,
      rows: rows,
    };
  }

  // 按预览中每行的 action 落盘：replace=用主标文字覆盖 / keep=保留原句
  function applyCopy(state, preview) {
    if (!preview || !preview.ok) return false;
    const box = state.sizes[preview.toSizeId];
    let entry = box.entries.find(function (e) {
      return e.allergenId === preview.allergenId && e.location === 'short';
    });
    if (!entry) {
      entry = D.smallEntry(preview.allergenId, {});
      box.entries.push(entry);
    }
    entry.shorts = entry.shorts || {};

    preview.rows.forEach(function (row) {
      if (row.action === 'keep' && entry.shorts[row.lang]) return; // 保留手工/原句
      if (row.action === 'skip') return; // 本次不复制该语言（常见于迷你标撤英文）
      entry.shorts[row.lang] = {
        text: row.sourceText,
        sourceType: 'copy',
        sourceVariant: row.sourceVariant,
        sourceRev: row.sourceRev,
        status: 'confirmed',
      };
    });
    return true;
  }

  // 选用预置手工短句（同样来自预置池，不是自由输入）
  function setManualShort(state, sizeId, allergenId, lang) {
    const box = state.sizes[sizeId];
    let entry = box.entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'short';
    });
    if (!entry) {
      entry = D.smallEntry(allergenId, {});
      box.entries.push(entry);
    }
    entry.shorts = entry.shorts || {};
    entry.shorts[lang] = D.manualShort(allergenId, lang);
    return true;
  }

  function confirmShort(state, sizeId, allergenId, lang) {
    const entry = state.sizes[sizeId].entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'short';
    });
    const s = entry && entry.shorts && entry.shorts[lang];
    if (!s || s.sourceType !== 'copy') return false;
    const main = mainEntryOf(state, allergenId);
    s.text = D.BODY_VARIANTS[allergenId][main.variantId][lang];
    s.sourceVariant = main.variantId;
    s.sourceRev = main.rev;
    s.status = 'confirmed';
    return true;
  }

  function removeShortLang(state, sizeId, allergenId, lang) {
    const entry = state.sizes[sizeId].entries.find(function (e) {
      return e.allergenId === allergenId && e.location === 'short';
    });
    if (entry && entry.shorts) delete entry.shorts[lang];
  }

  function removeEntry(state, sizeId, entryId) {
    const box = state.sizes[sizeId];
    const idx = box.entries.findIndex(function (e) {
      return e.entryId === entryId;
    });
    if (idx >= 0) box.entries.splice(idx, 1);
  }

  /* ---------------- 有意重复例外 ---------------- */

  function setException(state, sizeId, allergenId, on) {
    const box = state.sizes[sizeId];
    if (on) box.exceptions[allergenId] = true;
    else delete box.exceptions[allergenId];
  }

  /* ---------------- 文字差异（LCS，按字符） ---------------- */

  function diffTexts(before, after) {
    const a = Array.from(before || '');
    const b = Array.from(after || '');
    const n = a.length;
    const m = b.length;
    const dp = [];
    for (let i = 0; i <= n; i++) {
      dp.push(new Array(m + 1).fill(0));
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const segments = [];
    let i = 0;
    let j = 0;
    function push(type, text) {
      if (!text) return;
      const last = segments[segments.length - 1];
      if (last && last.type === type) last.text += text;
      else segments.push({ type: type, text: text });
    }
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        push('same', a[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push('del', a[i]);
        i++;
      } else {
        push('add', b[j]);
        j++;
      }
    }
    while (i < n) {
      push('del', a[i]);
      i++;
    }
    while (j < m) {
      push('add', b[j]);
      j++;
    }
    return segments;
  }

  // 两组条目之间的文字差异（before=快照，after=当前）
  function diffAgainstSnapshots(beforeEntries, afterEntries) {
    const beforeMap = {};
    beforeEntries.forEach(function (e) {
      beforeMap[e.entryId] = e;
    });
    const afterMap = {};
    afterEntries.forEach(function (e) {
      afterMap[e.entryId] = e;
    });
    const changed = [];
    const added = [];
    const removed = [];

    Object.keys(afterMap).forEach(function (id) {
      const after = afterMap[id];
      const before = beforeMap[id];
      if (!before) {
        added.push({ entryId: id, allergenId: after.allergenId });
        return;
      }
      D.LANGS.forEach(function (lang) {
        const b = entryLangText(before, lang.id);
        const a = entryLangText(after, lang.id);
        if ((b || null) !== (a || null)) {
          changed.push({
            entryId: id,
            allergenId: after.allergenId,
            location: after.location,
            lang: lang.id,
            before: b || '',
            after: a || '',
            segments: diffTexts(b || '', a || ''),
          });
        }
      });
    });
    Object.keys(beforeMap).forEach(function (id) {
      if (!afterMap[id]) {
        removed.push({ entryId: id, allergenId: beforeMap[id].allergenId });
      }
    });

    return { added: added, removed: removed, changed: changed };
  }

  // 当前版本与最近冻结版差异
  function diffAgainstFrozen(state, sizeId) {
    const box = state.sizes[sizeId];
    if (!box.frozen) return null;
    const diff = diffAgainstSnapshots(box.frozen.entries, box.entries);
    return {
      frozenAt: box.frozen.frozenAt,
      note: box.frozen.note,
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
    };
  }

  /* ---------------- 送印：冻结、重新送印、核对 ---------------- */

  function buildManifest(state, sizeId) {
    const size = sizeDef(sizeId);
    const entries = state.sizes[sizeId].entries;
    const items = [];
    entries.forEach(function (e) {
      D.LANGS.forEach(function (l) {
        const text = entryLangText(e, l.id);
        if (text) {
          items.push({
            entryId: e.entryId,
            allergenId: e.allergenId,
            location: e.location,
            lang: l.id,
            text: text,
          });
        }
      });
    });
    return {
      sizeId: size.id,
      sizeName: size.name,
      paperWidth: size.paperWidth,
      capacity: size.capacity,
      used: labelCost(entries),
      itemCount: items.length,
      items: items,
    };
  }

  // 标记准备送印：固定预览（深拷贝快照）并生成送印任务
  function freezeForPrint(state, sizeId, note) {
    const size = sizeDef(sizeId);
    if (!size) return { ok: false, error: '未知尺寸' };
    const box = state.sizes[sizeId];
    const manifest = buildManifest(state, sizeId);
    state.jobSeq += 1;
    const job = {
      jobId: 'JOB-' + String(state.jobSeq).padStart(3, '0'),
      sizeId: sizeId,
      sizeName: size.name,
      paperWidth: size.paperWidth,
      createdAt: new Date().toISOString(),
      note: note || '',
      manifest: manifest,
      // 任务自持送印时快照：历史任务永远按自己送印那一刻的版面核对
      snapshot: { entries: clone(box.entries), manifest: clone(manifest) },
      verification: null,
    };
    // 面板“与冻结版差异”始终指向最近一次冻结
    box.frozen = {
      jobId: job.jobId,
      frozenAt: job.createdAt,
      note: job.note,
      entries: clone(box.entries),
      manifest: clone(manifest),
    };
    state.printJobs.unshift(job);
    return { ok: true, jobId: job.jobId };
  }

  function unfreeze(state, sizeId) {
    const box = state.sizes[sizeId];
    if (box.frozen) box.frozen = null;
  }

  // 文字是否出自预置池：手工短句池，或主标该警示任一版本的正文
  function textInPresetPool(allergenId, lang, text) {
    if (D.MANUAL_SHORTS[allergenId] && D.MANUAL_SHORTS[allergenId][lang] === text) return true;
    const variants = D.BODY_VARIANTS[allergenId];
    return Object.keys(variants).some(function (v) {
      return variants[v][lang] === text;
    });
  }

  // 重读送印任务输出：核对尺寸与文字是否一一对应
  function verifyPrint(state, jobId) {
    const job = state.printJobs.find(function (j) {
      return j.jobId === jobId;
    });
    if (!job) return { ok: false, error: '找不到送印任务' };
    const size = sizeDef(job.sizeId);
    const box = state.sizes[job.sizeId];
    const checks = [];

    // 1. 尺寸对应
    checks.push({
      id: 'size',
      label: '尺寸对应',
      pass: job.manifest.sizeId === size.id && job.manifest.paperWidth === size.paperWidth,
      detail: size.name + '（版面宽 ' + size.paperWidth + '）',
    });

    // 2. 缺失项
    const evalNow = evaluate(state)[job.sizeId];
    checks.push({
      id: 'missing',
      label: '必备提示齐全',
      pass: evalNow.missing.length === 0,
      detail: evalNow.missing.length
        ? '缺少：' +
          evalNow.missing
            .map(function (m) {
              return allergenDef(m.allergenId).name + '（' + m.langs.join('/') + '）';
            })
            .join('、')
        : '规范要求的 ' + size.required.length + ' 条警示均已就位',
    });

    // 3. 文字对应：逐条与预置池比对
    const offPool = [];
    job.manifest.items.forEach(function (item) {
      if (!textInPresetPool(item.allergenId, item.lang, item.text)) {
        offPool.push(item);
      }
    });
    checks.push({
      id: 'pool',
      label: '文字均出自预置文本',
      pass: offPool.length === 0,
      detail: offPool.length
        ? offPool
            .map(function (i) {
              return i.entryId + '/' + i.lang;
            })
            .join('、') + ' 不在预置池'
        : job.manifest.itemCount + ' 条文字全部可在预置文本池找到',
    });

    // 4. 快照一致：当前版面逐条比对该任务送印时自持的快照
    // 兼容旧版本持久化数据：没有自持快照时回退到该尺寸当前冻结版
    const snapshotEntries =
      (job.snapshot && job.snapshot.entries) ||
      (box.frozen && box.frozen.entries) ||
      [];
    const snapDiff = diffAgainstSnapshots(snapshotEntries, box.entries);
    const snapshotOk =
      !!snapshotEntries.length &&
      snapDiff.changed.length === 0 &&
      snapDiff.added.length === 0 &&
      snapDiff.removed.length === 0;
    let snapshotDetail;
    if (snapshotOk) {
      snapshotDetail = '当前版面与该任务送印快照一致（' + job.manifest.itemCount + ' 条文字）';
    } else {
      const parts = [];
      snapDiff.changed.forEach(function (ch) {
        parts.push(allergenDef(ch.allergenId).name + '·' + ch.lang + ' 已改');
      });
      snapDiff.added.forEach(function (a) {
        parts.push('新增 ' + allergenDef(a.allergenId).name);
      });
      snapDiff.removed.forEach(function (r) {
        parts.push('移除 ' + allergenDef(r.allergenId).name);
      });
      snapshotDetail = '送印后版面已偏离快照：' + parts.join('、') + '（需重新送印）';
    }
    checks.push({
      id: 'snapshot',
      label: '与送印快照一致',
      pass: snapshotOk,
      detail: snapshotDetail,
    });

    // 5. 容量：当前占用不超限，且按当前版面能装齐规范要求的警示
    const capPass =
      evalNow.overflow <= 0 &&
      evalNow.missing.length === 0 &&
      !evalNow.cannotFitRequired;
    let capDetail =
      '占用 ' +
      evalNow.used +
      ' / 容量 ' +
      evalNow.capacity +
      (evalNow.overflow > 0
        ? '（超出 ' + evalNow.overflow + '）'
        : '（余 ' + (evalNow.capacity - evalNow.used) + '）');
    if (evalNow.cannotFitRequired) {
      capDetail += '；装齐必备警示需 ' + evalNow.fitAllCost + '，版面不足';
    }
    checks.push({
      id: 'capacity',
      label: '版面容量',
      pass: capPass,
      detail: capDetail,
    });

    const result = {
      ok: true,
      jobId: job.jobId,
      checkedAt: new Date().toISOString(),
      pass: checks.every(function (c) {
        return c.pass;
      }),
      checks: checks,
    };
    job.verification = {
      checkedAt: result.checkedAt,
      pass: result.pass,
      checks: result.checks,
    };
    return result;
  }

  /* ---------------- 持久化 ---------------- */

  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.sizes) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function clearState() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  return {
    STORAGE_KEY,
    clone,
    textCost,
    entryLangText,
    entryCost,
    labelCost,
    shortStatus,
    entryFlags,
    evaluate,
    switchMainVariant,
    buildCopyPreview,
    applyCopy,
    setManualShort,
    confirmShort,
    removeShortLang,
    removeEntry,
    setException,
    diffTexts,
    diffAgainstFrozen,
    buildManifest,
    freezeForPrint,
    unfreeze,
    verifyPrint,
    saveState,
    loadState,
    clearState,
  };
});
