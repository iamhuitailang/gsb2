/**
 * 内置样例数据：素材库、使用规则、两套版面。
 * 浏览器挂到 window.SampleData，Node 下 module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SampleData = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const REGIONS = [
    { id: 'CN', label: '中国' },
    { id: 'EU', label: '欧洲' },
    { id: 'JP', label: '日本' },
  ];

  const LANGUAGES = [
    { id: 'zh', label: '中文' },
    { id: 'en', label: '英文' },
    { id: 'ja', label: '日文' },
    { id: 'de', label: '德文' },
    { id: 'fr', label: '法文' },
  ];

  /**
   * 素材：regions / languages 为 null 或空数组表示不限制；
   * dateStart / dateEnd 控制素材自身的可用日期窗口。
   * color 用于占位素材的色块渲染。
   */
  const MATERIALS = {
    'm-spring-banner': {
      id: 'm-spring-banner',
      name: '春促主视觉横幅',
      kind: '横幅',
      color: '#7c9cff',
      note: '2026 秋季大促头图，两版版面都在使用',
      regions: null,
      languages: null,
      dateStart: '2026-09-01',
      dateEnd: '2026-11-30',
    },
    'm-winter-banner': {
      id: 'm-winter-banner',
      name: '冬季主视觉横幅',
      kind: '横幅',
      color: '#5ac8b8',
      note: '春促横幅的冬季接替素材，12 月 1 日起生效',
      regions: null,
      languages: null,
      dateStart: '2026-12-01',
      dateEnd: '2027-02-28',
    },
    'm-apac-coupon': {
      id: 'm-apac-coupon',
      name: '亚太专属优惠券图',
      kind: '运营图',
      color: '#f0a35e',
      note: '仅投放亚太；日本因备案另有规则限制',
      regions: ['CN', 'JP'],
      languages: null,
      dateStart: null,
      dateEnd: null,
    },
    'm-legacy-banner': {
      id: 'm-legacy-banner',
      name: '老合同头图',
      kind: '横幅',
      color: '#b48ce8',
      note: '素材本身仅限欧洲；V1 版面有中国区特批放行规则',
      regions: ['EU'],
      languages: null,
      dateStart: null,
      dateEnd: null,
    },
    'm-cn-poster': {
      id: 'm-cn-poster',
      name: '中文本地海报',
      kind: '海报',
      color: '#ef7d9c',
      note: '仅限中国区中文语境',
      regions: ['CN'],
      languages: ['zh'],
      dateStart: null,
      dateEnd: null,
    },
    'm-eu-cookie': {
      id: 'm-eu-cookie',
      name: '欧盟 Cookie 合规插画',
      kind: '插画',
      color: '#6fb1e6',
      note: '欧盟专属，支持英/德/法三种语言',
      regions: ['EU'],
      languages: ['en', 'de', 'fr'],
      dateStart: null,
      dateEnd: null,
    },
    'm-jp-hero': {
      id: 'm-jp-hero',
      name: '日本首屏图',
      kind: '横幅',
      color: '#e66f6f',
      note: '日本专属日文首屏素材',
      regions: ['JP'],
      languages: ['ja'],
      dateStart: null,
      dateEnd: null,
    },
    'm-global-badge': {
      id: 'm-global-badge',
      name: '通用安全角标',
      kind: '角标',
      color: '#8a97a8',
      note: '全球全语言可用，无日期限制，常用兜底替换素材',
      regions: null,
      languages: null,
      dateStart: null,
      dateEnd: null,
    },
  };

  /**
   * 规则：
   * - null / 空数组维度为通配
   * - allow 命中即放行（压制素材自身限制与 deny）
   * - deny 命中即在该上下文拦截
   */
  const RULES = [
    {
      id: 'r-legacy-v1-cn',
      name: '老合同头图 V1 中国特批',
      type: 'allow',
      materialId: 'm-legacy-banner',
      regions: ['CN'],
      languages: null,
      versions: ['v1'],
      layoutIds: null,
      dateStart: null,
      dateEnd: null,
      reason: '老合同约定仅 V1 已确认版面可在中国区使用，V2 不享受放行',
    },
    {
      id: 'r-jp-coupon-filing',
      name: '日本券图备案拦截',
      type: 'deny',
      materialId: 'm-apac-coupon',
      regions: ['JP'],
      languages: null,
      versions: null,
      layoutIds: null,
      dateStart: null,
      dateEnd: null,
      reason: '日本合规要求券图本地备案，该素材尚未完成备案',
    },
  ];

  /**
   * 两套版面：v1 已确认锁定（只读），v2 为草稿（可替换引用）。
   * 同一素材在一个版面内可被多个槽位引用，用于演示“本版全部替换”。
   */
  const LAYOUTS = [
    {
      id: 'layout-v1',
      name: '春季版 · 已确认',
      version: 'v1',
      language: 'zh',
      locked: true,
      refs: [
        { id: 'ref-v1-hero', slotId: 'hero', slotName: '首屏头图', materialId: 'm-spring-banner' },
        { id: 'ref-v1-sub', slotId: 'subbanner', slotName: '副横幅', materialId: 'm-spring-banner' },
        { id: 'ref-v1-coupon', slotId: 'coupon', slotName: '优惠区', materialId: 'm-apac-coupon' },
        { id: 'ref-v1-compliance', slotId: 'compliance', slotName: '合规模块', materialId: 'm-legacy-banner' },
        { id: 'ref-v1-footer', slotId: 'footer', slotName: '页脚角标', materialId: 'm-global-badge' },
      ],
    },
    {
      id: 'layout-v2',
      name: '冬季新版 · 草稿',
      version: 'v2',
      language: 'zh',
      locked: false,
      refs: [
        { id: 'ref-v2-hero', slotId: 'hero', slotName: '首屏头图', materialId: 'm-spring-banner' },
        { id: 'ref-v2-sub', slotId: 'subbanner', slotName: '副横幅', materialId: 'm-spring-banner' },
        { id: 'ref-v2-coupon', slotId: 'coupon', slotName: '优惠区', materialId: 'm-apac-coupon' },
        { id: 'ref-v2-compliance', slotId: 'compliance', slotName: '合规模块', materialId: 'm-legacy-banner' },
        { id: 'ref-v2-locale', slotId: 'locale', slotName: '本地海报', materialId: 'm-cn-poster' },
        { id: 'ref-v2-footer', slotId: 'footer', slotName: '页脚角标', materialId: 'm-global-badge' },
      ],
    },
  ];

  return { REGIONS, LANGUAGES, MATERIALS, RULES, LAYOUTS };
});
