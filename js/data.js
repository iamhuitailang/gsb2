/*
 * 内置样例数据：6 张名牌、13 条替换规则、5 条例外（固定品牌/人名）。
 * 样例刻意覆盖：重叠词（AI / AI-powered、艺术 / 艺术展、Co-op / op）、
 * 连字符（Co-op、jean-luc、AI-powered）、整词边界（TechCorp、当代）。
 */
(function (global) {
  'use strict';

  const FIELDS = [
    { key: 'title', label: '标题' },
    { key: 'name', label: '姓名' },
    { key: 'org', label: '组织' },
    { key: 'free', label: '可编辑文本' }
  ];

  const LANGS = [
    { key: 'zh', label: '中文' },
    { key: 'en', label: '外文' }
  ];

  const FIELD_ANY = 'any';

  function badge(id, title, name, org, free) {
    return { id, title, name, org, free };
  }

  const BUILTIN_BADGES = [
    badge(
      'b1',
      { zh: '全球人工智能科技论坛', en: 'Global AI-powered Tech Forum' },
      { zh: '约翰·史密斯博士', en: 'Dr. John Smith Jr.' },
      { zh: '科技与人工智能合作论坛', en: 'TechCorp & AI Co-op' },
      { zh: '由人工智能驱动的展台', en: 'Booth: TechCorp hall, powered by AI' }
    ),
    badge(
      'b2',
      { zh: '智慧城市论坛', en: 'Smart City Forum' },
      { zh: '约翰·杜', en: 'John Jr. Doe' },
      { zh: '智慧城市解决方案', en: 'TechCorp Solutions' },
      { zh: '现场咨询台', en: 'Meet John Jr. at the Smart City desk' }
    ),
    badge(
      'b3',
      { zh: '科技艺术展', en: 'tech art Exhibition' },
      { zh: '约翰·麦克唐纳', en: 'john MACDONALD' },
      { zh: '人工智能空间', en: 'AI Art Space' },
      { zh: '艺术展周边活动', en: 'tech support for the art show' }
    ),
    badge(
      'b4',
      { zh: '绿色能源峰会', en: 'The Green Energy Summit' },
      { zh: '安娜·冯·伯格', en: 'Anna von Berg' },
      { zh: '绿色科技合作实验室', en: 'GreenTech & Co-op Lab' },
      { zh: '合作实验室参观', en: 'Co-op partners welcome' }
    ),
    badge(
      'b5',
      { zh: '双年艺术展', en: 'AI Art Biennale' },
      { zh: '李伟', en: 'Li Wei' },
      { zh: '泰克科普人工智能实验室', en: 'TechCorp AI Lab' },
      { zh: '人工智能导览', en: 'AI-powered curation' }
    ),
    badge(
      'b6',
      { zh: '当代艺术展', en: 'Contemporary Art Fair' },
      { zh: '让-吕克·戈达尔', en: 'Jean-Luc Godard' },
      { zh: '美术馆', en: 'Art Museum' },
      { zh: '艺术与公众', en: 'jean-luc godard retrospective' }
    )
  ];

  // rule: { id, find, replace, field: 'title'|'name'|'org'|'free'|'any', lang: 'zh'|'en', wholeWord, enabled }
  const BUILTIN_RULES = [
    { id: 'r1', find: 'tech', replace: 'Technology', field: FIELD_ANY, lang: 'en', wholeWord: true, enabled: true },
    { id: 'r2', find: 'Lab', replace: 'Laboratory', field: 'org', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r3', find: 'AI', replace: 'Artificial Intelligence', field: FIELD_ANY, lang: 'en', wholeWord: true, enabled: true },
    { id: 'r4', find: 'john', replace: 'John', field: 'name', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r5', find: 'Co-op', replace: 'Cooperative', field: 'org', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r6', find: 'Tech', replace: 'Technology', field: FIELD_ANY, lang: 'en', wholeWord: true, enabled: true },
    { id: 'r7', find: 'op', replace: 'Op', field: FIELD_ANY, lang: 'en', wholeWord: true, enabled: true },
    { id: 'r8', find: 'Jr', replace: 'Junior', field: 'name', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r9', find: 'MACDONALD', replace: 'MacDonald', field: 'name', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r10', find: '艺术', replace: 'Art', field: FIELD_ANY, lang: 'zh', wholeWord: false, enabled: true },
    { id: 'r11', find: '艺术展', replace: 'Art Exhibition', field: 'title', lang: 'zh', wholeWord: false, enabled: true },
    { id: 'r12', find: '当代', replace: 'Contemporary', field: 'title', lang: 'zh', wholeWord: true, enabled: true },
    { id: 'r13', find: '人工智能', replace: '人工智能(AI)', field: 'org', lang: 'zh', wholeWord: false, enabled: true }
  ];

  // exception: 固定品牌拼写与人名，任何规则都不得改动
  // { id, text, field: 'any'|具体字段, lang: 'zh'|'en', note }
  const BUILTIN_PROTECTED = [
    { id: 'p1', text: 'AI-powered', field: FIELD_ANY, lang: 'en', note: '固定品牌写法' },
    { id: 'p2', text: 'John Smith', field: FIELD_ANY, lang: 'en', note: '人名保留' },
    { id: 'p3', text: 'TechCorp', field: FIELD_ANY, lang: 'en', note: '品牌拼写' },
    { id: 'p4', text: 'Anna von Berg', field: FIELD_ANY, lang: 'en', note: '人名保留' },
    { id: 'p5', text: '美术馆', field: FIELD_ANY, lang: 'zh', note: '机构专名' }
  ];

  function builtinState() {
    return {
      badges: JSON.parse(JSON.stringify(BUILTIN_BADGES)),
      rules: JSON.parse(JSON.stringify(BUILTIN_RULES)),
      protected: JSON.parse(JSON.stringify(BUILTIN_PROTECTED))
    };
  }

  global.NameplateData = {
    FIELDS,
    LANGS,
    FIELD_ANY,
    BUILTIN_BADGES,
    BUILTIN_RULES,
    BUILTIN_PROTECTED,
    builtinState
  };
})(typeof window !== 'undefined' ? window : globalThis);
