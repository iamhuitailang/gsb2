/*
 * 内置固定问答样例与参考（基线）评分规则。
 * 纯数据文件：浏览器挂到 window.GRData，Node 下通过 module.exports 导出。
 */
(function (global) {
  'use strict';

  // 错误类型字典，界面与引擎共用
  var ERROR_TYPES = {
    wrong_char: { label: '错字' },
    missing_char: { label: '漏字' },
    extra_char: { label: '多字' },
    wrong_punct: { label: '标点错误' },
    wrong_tone: { label: '声调错误' }
  };

  // groupKey 字典：分组扣分时“同一次扣分”的分组依据
  var GROUP_KEYS = {
    pair: {
      label: '按错字对（正字→误字）',
      value: function (e) { return (e.answerChar || '') + '→' + (e.responseChar || ''); }
    },
    answer: {
      label: '按标准答案中的字/标点',
      value: function (e) { return e.answerChar || e.answerToken || ''; }
    },
    answerToken: {
      label: '按标准读音（声调整体）',
      value: function (e) { return e.answerToken || ''; }
    },
    response: {
      label: '按学生写出的字',
      value: function (e) { return e.responseChar || ''; }
    }
  };

  var SAMPLES = [
    {
      id: 's1',
      title: '样例一 · 同一种错误重复出现',
      question: '听写下面的句子，注意同音字“蓝 / 篮”的写法。',
      answer: '蓝天白云下，同学们在篮球场上打篮球，笑声不断。',
      response: '兰天白云下，同学们在蓝球场上打蓝球，笑声不断。',
      fullScore: 100,
      errors: [
        { id: 's1-e1', type: 'wrong_char', index: 0, answerChar: '蓝', responseChar: '兰', homophone: true,
          note: '句首“蓝”写成“兰”' },
        { id: 's1-e2', type: 'wrong_char', index: 10, answerChar: '篮', responseChar: '蓝', homophone: true,
          note: '“篮球”的“篮”写成“蓝”（第 1 次）' },
        { id: 's1-e3', type: 'wrong_char', index: 15, answerChar: '篮', responseChar: '蓝', homophone: true,
          note: '“篮球”的“篮”写成“蓝”（第 2 次）' }
      ]
    },
    {
      id: 's2',
      title: '样例二 · 多个分项共存，规则嵌套冲突',
      question: '听写古诗《春晓》的前两句，并写对标点。',
      answer: '春眠不觉晓，处处闻啼鸟。',
      response: '春眠不觉小 处处闻啼鸟',
      fullScore: 100,
      errors: [
        { id: 's2-e1', type: 'wrong_char', index: 4, answerChar: '晓', responseChar: '小', homophone: true,
          note: '“晓”与“小”同音，属同音字错字' },
        { id: 's2-e2', type: 'wrong_punct', index: 5, answerChar: '，', responseChar: '空格',
          note: '句中逗号写成空格' },
        { id: 's2-e3', type: 'wrong_punct', index: 11, answerChar: '。', responseChar: '（缺失）',
          note: '句末句号漏写' }
      ]
    },
    {
      id: 's3',
      title: '样例三 · 错字与漏字两个分项共存',
      question: '听写句子，每个词语读两遍。',
      answer: '树叶从树枝上飘落下来。',
      response: '树叶从树技上飘落来。',
      fullScore: 100,
      errors: [
        { id: 's3-e1', type: 'wrong_char', index: 4, answerChar: '枝', responseChar: '技', homophone: false,
          note: '“树枝”的“枝”写成“技”' },
        { id: 's3-e2', type: 'missing_char', index: 8, answerChar: '下',
          note: '“飘落下来”漏写“下”字' }
      ]
    },
    {
      id: 's4',
      title: '样例四 · 拼音声调与多字共存',
      question: '听拼音写句子，注意声调和轻声。',
      tokenized: true,
      answer: 'wǒ men ài chī bō luó',
      response: 'wǒ men dōu ài chī bo luó',
      fullScore: 100,
      errors: [
        { id: 's4-e1', type: 'extra_char', index: 2, answerChar: '', responseChar: 'dōu',
          note: '句子中间多出一个读音 dōu' },
        { id: 's4-e2', type: 'wrong_tone', index: 0, answerToken: 'wǒ', responseToken: 'wo',
          answerChar: 'wǒ', responseChar: 'wo',
          note: '第三声 wǒ 写成轻声 wo' },
        { id: 's4-e3', type: 'wrong_tone', index: 4, answerToken: 'bō', responseToken: 'bo',
          answerChar: 'bō', responseChar: 'bo',
          note: '第一声 bō 写成轻声 bo' }
      ]
    }
  ];

  // 参考（基线）规则：老师现用的扣分规则
  // mode: independent = 每处独立扣分；grouped = 同组错误只算一次扣分
  // parentId: 嵌套子规则；子规则与父规则同时命中时，深度大的子规则胜出
  var REFERENCE_RULES = [
    {
      id: 'R-char',
      name: '错字通用规则',
      types: ['wrong_char'],
      conditions: {},
      mode: 'grouped',
      groupKey: 'pair',
      penalty: 2,
      priority: 0,
      parentId: null,
      active: true
    },
    {
      id: 'R-char-homo',
      name: '同音字错字（子规则）',
      types: ['wrong_char'],
      conditions: { homophone: true },
      mode: 'grouped',
      groupKey: 'pair',
      penalty: 1,
      priority: 0,
      parentId: 'R-char',
      active: true
    },
    {
      id: 'R-miss',
      name: '漏字规则',
      types: ['missing_char'],
      conditions: {},
      mode: 'independent',
      groupKey: 'answer',
      penalty: 2,
      priority: 0,
      parentId: null,
      active: true
    },
    {
      id: 'R-extra',
      name: '多字规则',
      types: ['extra_char'],
      conditions: {},
      mode: 'independent',
      groupKey: 'response',
      penalty: 1,
      priority: 0,
      parentId: null,
      active: true
    },
    {
      id: 'R-punct',
      name: '标点错误规则',
      types: ['wrong_punct'],
      conditions: {},
      mode: 'grouped',
      groupKey: 'answer',
      penalty: 1,
      priority: 0,
      parentId: null,
      active: true
    },
    {
      id: 'R-tone',
      name: '声调错误规则',
      types: ['wrong_tone'],
      conditions: {},
      mode: 'grouped',
      groupKey: 'answerToken',
      penalty: 2,
      priority: 0,
      parentId: null,
      active: true
    }
  ];

  // 草稿规则的初始内容：在参考规则基础上预改四处，便于直接看到各样本差异。
  // 老师可以随时“恢复为参考规则”或继续编辑。
  function buildDraftRules() {
    var draft = REFERENCE_RULES.map(function (r) { return JSON.parse(JSON.stringify(r)); });
    function byId(id) { return draft.filter(function (r) { return r.id === id; })[0]; }
    // 1) 错字由“同字对合并扣一次”改为“每处独立扣分”（影响样例一）
    byId('R-char').mode = 'independent';
    // 2) 停用同音字子规则，触发冲突回退到父规则（影响样例二）
    byId('R-char-homo').active = false;
    // 3) 漏字分值 2 → 3（影响样例三，且该项标记为待确认）
    byId('R-miss').penalty = 3;
    // 4) 声调分值 2 → 3（影响样例四）
    byId('R-tone').penalty = 3;
    return draft;
  }

  var DRAFT_META_INIT = {
    pendingRuleId: 'R-miss',
    pendingNote: '漏字扣分是否从 2 分提到 3 分，待教研组确认',
    savedAt: null,
    dirty: false
  };

  var DATA_VERSION = 1;

  global.GRData = {
    VERSION: DATA_VERSION,
    ERROR_TYPES: ERROR_TYPES,
    GROUP_KEYS: GROUP_KEYS,
    SAMPLES: SAMPLES,
    REFERENCE_RULES: REFERENCE_RULES,
    buildDraftRules: buildDraftRules,
    DRAFT_META_INIT: DRAFT_META_INIT
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.GRData;
  }
})(typeof window !== 'undefined' ? window : globalThis);
