// 两款展签模板：尺寸不同，但共用同一组参考线 id/命名与文字样式字段。
// 单位：mm。参考线位置是「相对展签左上角」的局部坐标。

export const ELEMENT_KEYS = ['number', 'title', 'desc'];
export const V = 'v';
export const H = 'h';

/**
 * 共用参考线定义。两款模板共享同一组 id 与命名（「共用的参考线」），
 * 但不同尺寸模板各自给出局部坐标（见 TEMPLATE_GUIDE_LOCAL）。
 */
export function sharedGuideDefs() {
  return [
    { id: 'g-v-left', orient: V, label: '左对齐线' },
    { id: 'g-v-right', orient: V, label: '右界参考线' },
    { id: 'g-h-number', orient: H, label: '编号基线' },
    { id: 'g-h-title', orient: H, label: '标题基线' },
    { id: 'g-h-desc', orient: H, label: '说明基线' },
  ];
}

/** 两款模板共用的文字样式，样式修改对两款模板同时生效。 */
export function defaultTextStyles() {
  return {
    number: { fontFamily: 'Noto Sans SC, sans-serif', fontSize: 11, fontWeight: 700, color: '#1a1a1a', align: 'left' },
    title: { fontFamily: 'Noto Sans SC, sans-serif', fontSize: 16, fontWeight: 700, color: '#111111', align: 'left' },
    desc: { fontFamily: 'Noto Sans SC, sans-serif', fontSize: 9, fontWeight: 400, color: '#444444', align: 'left' },
  };
}

function largeTemplate() {
  return {
    id: 'tpl-large',
    name: '大展签 100×80',
    w: 100,
    h: 80,
    elements: {
      // 锚点 = (vGuide, hGuide) 交点，dx/dy 为相对锚点偏移
      number: { key: 'number', vGuide: 'g-v-left', hGuide: 'g-h-number', dx: 0, dy: 0, w: 76, h: 8 },
      title: { key: 'title', vGuide: 'g-v-left', hGuide: 'g-h-title', dx: 0, dy: 0, w: 76, h: 12 },
      desc: { key: 'desc', vGuide: 'g-v-left', hGuide: 'g-h-desc', dx: 0, dy: 0, w: 76, h: 20 },
    },
    defaultText: {
      number: 'No.001',
      title: '展品标题',
      desc: '这是展品说明文字，介绍年代、材质与背景。',
    },
  };
}

function smallTemplate() {
  return {
    id: 'tpl-small',
    name: '小展签 70×50',
    w: 70,
    h: 50,
    elements: {
      number: { key: 'number', vGuide: 'g-v-left', hGuide: 'g-h-number', dx: 0, dy: 0, w: 52, h: 6 },
      title: { key: 'title', vGuide: 'g-v-left', hGuide: 'g-h-title', dx: 0, dy: 0, w: 52, h: 9 },
      desc: { key: 'desc', vGuide: 'g-v-left', hGuide: 'g-h-desc', dx: 0, dy: 0, w: 52, h: 12 },
    },
    defaultText: {
      number: 'No.001',
      title: '展品标题',
      desc: '简短说明。',
    },
  };
}

export function defaultTemplates() {
  return [largeTemplate(), smallTemplate()];
}

/**
 * 不同尺寸模板的参考线局部坐标（相对展签左上角）。
 * 同一 guide id 在两款模板上语义相同，位置随尺寸内缩。
 * 这是出厂默认值；每个文档在 createDocument 时深拷贝一份到 doc.templateGuideLocal，
 * 模板编辑只改文档实例，不污染模块常量（测试与多文档并存时互不干扰）。
 */
export const DEFAULT_TEMPLATE_GUIDE_LOCAL = {
  'tpl-large': {
    'g-v-left': 12,
    'g-v-right': 88,
    'g-h-number': 12,
    'g-h-title': 30,
    'g-h-desc': 52,
  },
  'tpl-small': {
    'g-v-left': 8,
    'g-v-right': 62,
    'g-h-number': 7,
    'g-h-title': 19,
    'g-h-desc': 31,
  },
};

export function defaultTemplateGuideLocal() {
  return structuredClone(DEFAULT_TEMPLATE_GUIDE_LOCAL);
}
