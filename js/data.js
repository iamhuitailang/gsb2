/*
 * data.js — 预置数据与初始样例
 * 纯数据模块：所有可印刷文字只能来自本文件的预置文本池，页面不提供自由输入。
 * UMD：浏览器挂到 window.AP_DATA，Node 下走 module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AP_DATA = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LANGS = [
    { id: 'zh', label: '中文' },
    { id: 'en', label: 'English' },
  ];

  const ALLERGENS = [
    { id: 'peanut', name: '花生', icon: '🥜' },
    { id: 'milk', name: '乳', icon: '🥛' },
    { id: 'egg', name: '蛋', icon: '🥚' },
    { id: 'wheat', name: '小麦', icon: '🌾' },
    { id: 'soy', name: '大豆', icon: '🫘' },
    { id: 'treenut', name: '坚果', icon: '🌰' },
  ];

  /*
   * 主标正文：每条警示两个版本（v1/v2），双语。
   * 主标改版 = 切换 variant，rev 递增，小号标上已抄录的短句据此判定“待确认”。
   */
  const BODY_VARIANTS = {
    peanut: {
      v1: {
        zh: '本产品含有花生，对花生过敏者请勿食用。',
        en: 'Contains peanuts. Do not consume if allergic to peanuts.',
      },
      v2: {
        zh: '含花生成分；花生过敏人群食用可能引发过敏反应。',
        en: 'Contains peanut ingredients; may trigger an allergic reaction in peanut-allergic persons.',
      },
    },
    milk: {
      v1: {
        zh: '本产品含有乳成分（含乳糖），乳制品过敏者请勿食用。',
        en: 'Contains milk (including lactose). Do not consume if allergic to dairy.',
      },
      v2: {
        zh: '含乳及乳制品；乳糖不耐或乳蛋白过敏者请避免食用。',
        en: 'Contains milk and dairy products; avoid if lactose intolerant or allergic to milk protein.',
      },
    },
    egg: {
      v1: {
        zh: '本产品含有蛋类成分，对鸡蛋过敏者请勿食用。',
        en: 'Contains egg. Do not consume if allergic to eggs.',
      },
      v2: {
        zh: '含鸡蛋及蛋制品；蛋过敏人群请勿食用。',
        en: 'Contains eggs and egg products; not suitable for egg-allergic consumers.',
      },
    },
    wheat: {
      v1: {
        zh: '本产品含有小麦（麸质），麸质过敏者请谨慎食用。',
        en: 'Contains wheat (gluten). Exercise caution if gluten intolerant.',
      },
      v2: {
        zh: '含小麦麸质；乳糜泻及麸质过敏人群请避免食用。',
        en: 'Contains wheat gluten; avoid if coeliac or gluten sensitive.',
      },
    },
    soy: {
      v1: {
        zh: '本产品含有大豆成分，对大豆过敏者请勿食用。',
        en: 'Contains soy. Do not consume if allergic to soy.',
      },
      v2: {
        zh: '含大豆及豆制品；大豆过敏人群请避免食用。',
        en: 'Contains soy and soy products; avoid if allergic to soy.',
      },
    },
    treenut: {
      v1: {
        zh: '本产品可能含有坚果类成分，坚果过敏者请勿食用。',
        en: 'May contain tree nuts. Do not consume if allergic to tree nuts.',
      },
      v2: {
        zh: '生产线同时加工坚果，存在微量坚果交叉接触风险。',
        en: 'Produced on a line that also processes tree nuts; risk of trace cross-contact.',
      },
    },
  };

  /* 图标说明文字（与正文配对出现时构成“同一警示写了两遍”） */
  const ICON_TEXTS = {
    peanut: { zh: '花生过敏警示', en: 'Peanut allergy warning' },
    milk: { zh: '乳过敏警示', en: 'Milk allergy warning' },
    egg: { zh: '蛋过敏警示', en: 'Egg allergy warning' },
    wheat: { zh: '小麦麸质警示', en: 'Wheat gluten warning' },
    soy: { zh: '大豆过敏警示', en: 'Soy allergy warning' },
    treenut: { zh: '坚果过敏警示', en: 'Tree nut allergy warning' },
  };

  /*
   * 小号标签手工短句池（印刷版拟好的短文案）。
   * 抄录句不需要单独存池：其文字必然等于主标 BODY_VARIANTS 的某一版。
   */
  const MANUAL_SHORTS = {
    peanut: { zh: '含花生，过敏者勿食', en: 'Contains peanuts' },
    milk: { zh: '含乳，乳过敏者勿食', en: 'Contains milk' },
    egg: { zh: '含蛋，蛋过敏者勿食', en: 'Contains egg' },
    wheat: { zh: '含小麦（麸质），过敏者慎食', en: 'Contains wheat gluten' },
    soy: { zh: '含大豆，过敏者勿食', en: 'Contains soy' },
    treenut: { zh: '可能含坚果，过敏者勿食', en: 'May contain tree nuts' },
  };

  /*
   * 三种标签尺寸。capacity 为版面容量（按文字成本计，单位见 core.textCost）。
   * required 为该尺寸按排版规范必须出现的警示条目。
   */
  const SIZES = [
    {
      id: 'standard',
      name: '常规标签（主标）',
      role: 'main',
      paperWidth: 620,
      capacity: 1020,
      required: ['peanut', 'milk', 'egg', 'wheat', 'soy', 'treenut'],
      note: '正文 + 图标说明，完整警示',
    },
    {
      id: 'compact',
      name: '小号标签',
      role: 'small',
      paperWidth: 400,
      capacity: 380,
      required: ['peanut', 'milk', 'egg', 'wheat', 'soy', 'treenut'],
      note: '盒侧收缩标，只放短句',
    },
    {
      id: 'mini',
      name: '迷你标签',
      role: 'small',
      paperWidth: 250,
      capacity: 160,
      required: ['peanut', 'milk', 'soy'],
      requiredLangs: { peanut: ['zh'], milk: ['zh'], soy: ['zh'] },
      note: '小袋封口贴，版面最紧；规范只要求中文警示，英文按余量取舍',
    },
  ];

  const BASE_COST = 12; // 每张标签固定开销（标题/留白折算）
  const ENTRY_OVERHEAD = 6; // 每条警示的图标/间距折算

  /* ---- 条目构造小工具 ---- */

  function mainBodyEntry(allergenId, variantId, rev) {
    return {
      entryId: 'e-' + allergenId + '-body',
      allergenId,
      location: 'body',
      variantId,
      rev: rev,
      texts: {
        zh: BODY_VARIANTS[allergenId][variantId].zh,
        en: BODY_VARIANTS[allergenId][variantId].en,
      },
    };
  }

  function iconEntry(allergenId) {
    return {
      entryId: 'e-' + allergenId + '-icon',
      allergenId,
      location: 'icon',
      texts: { zh: ICON_TEXTS[allergenId].zh, en: ICON_TEXTS[allergenId].en },
    };
  }

  function manualShort(allergenId, lang) {
    return {
      text: MANUAL_SHORTS[allergenId][lang],
      sourceType: 'manual',
      sourceVariant: null,
      sourceRev: null,
      status: 'confirmed',
    };
  }

  function copyShort(allergenId, lang, variantId, rev, status) {
    return {
      text: BODY_VARIANTS[allergenId][variantId][lang],
      sourceType: 'copy',
      sourceVariant: variantId,
      sourceRev: rev,
      status: status || 'pending',
    };
  }

  function smallEntry(allergenId, shorts) {
    return {
      entryId: 'e-' + allergenId + '-short',
      allergenId,
      location: 'short',
      shorts: shorts,
    };
  }

  /*
   * 初始样例（对应需求第 5 条）：
   * - standard：六条正文 + 六个图标说明，花生一组已标“有意重复”，其余五组仍提示重复
   * - compact：缺大豆；蛋/坚果的英文抄录句因主标改版待确认
   * - mini：缺大豆；乳的英文用了主标长句导致容量超限，且该句待确认
   */
  function buildInitialState() {
    // 主标当前为第 2 版（v1 → v2 改过一次）；抄录句仍记录第 1 版，因此初始即有“待确认”
    const standardEntries = [];
    ALLERGENS.forEach(function (a) {
      standardEntries.push(mainBodyEntry(a.id, 'v2', 2));
      standardEntries.push(iconEntry(a.id));
    });

    const compact = smallEntry;
    const compactEntries = [
      compact('peanut', { zh: manualShort('peanut', 'zh'), en: manualShort('peanut', 'en') }),
      compact('milk', { zh: manualShort('milk', 'zh'), en: manualShort('milk', 'en') }),
      compact('egg', {
        zh: manualShort('egg', 'zh'),
        en: copyShort('egg', 'en', 'v1', 1, 'pending'),
      }),
      compact('wheat', { zh: manualShort('wheat', 'zh'), en: manualShort('wheat', 'en') }),
      compact('treenut', {
        zh: copyShort('treenut', 'zh', 'v1', 1, 'confirmed'),
        en: copyShort('treenut', 'en', 'v1', 1, 'pending'),
      }),
    ];

    const miniEntries = [
      smallEntry('peanut', {
        zh: manualShort('peanut', 'zh'),
        en: manualShort('peanut', 'en'),
      }),
      smallEntry('milk', {
        zh: manualShort('milk', 'zh'),
        en: copyShort('milk', 'en', 'v1', 1, 'pending'),
      }),
    ];

    return {
      version: 1,
      createdAt: new Date().toISOString(),
      jobSeq: 0,
      sizes: {
        standard: { entries: standardEntries, exceptions: { peanut: true }, frozen: null },
        compact: { entries: compactEntries, exceptions: {}, frozen: null },
        mini: { entries: miniEntries, exceptions: {}, frozen: null },
      },
      printJobs: [],
    };
  }

  return {
    LANGS,
    ALLERGENS,
    BODY_VARIANTS,
    ICON_TEXTS,
    MANUAL_SHORTS,
    SIZES,
    BASE_COST,
    ENTRY_OVERHEAD,
    buildInitialState,
    mainBodyEntry,
    iconEntry,
    manualShort,
    copyShort,
    smallEntry,
  };
});
