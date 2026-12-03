/*
 * tokens.js — 语义角色、内置三套主题、预览组件、对比度校验清单
 * 同时可在 Node(测试) 与浏览器中加载。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThemeTokens = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  // 语义角色: 组件只认角色, 不直接认颜色
  const ROLES = [
    { name: 'text.strong',      label: '强调文字',       group: '文字' },
    { name: 'text.main',        label: '正文文字',       group: '文字' },
    { name: 'text.muted',       label: '弱化文字',       group: '文字' },
    { name: 'text.placeholder', label: '占位文字',       group: '文字' },

    { name: 'surface.base',     label: '基础表面',       group: '表面' },
    { name: 'surface.raised',   label: '卡片表面',       group: '表面' },
    { name: 'surface.input',    label: '输入框表面',     group: '表面' },

    { name: 'border.default',   label: '默认边框',       group: '边框' },
    { name: 'border.strong',    label: '强边框',         group: '边框' },

    { name: 'accent.primary',      label: '主强调色',    group: '强调' },
    { name: 'accent.primaryHover', label: '主强调悬停色', group: '强调' },
    { name: 'text.onPrimary',      label: '强调色上的文字', group: '强调' },
    { name: 'link.text',           label: '链接文字',    group: '强调' },

    { name: 'alert.info.text',    label: '信息提示文字',  group: '提示' },
    { name: 'alert.warning.text', label: '警告提示文字',  group: '提示' },
    { name: 'alert.danger.text',  label: '危险提示文字',  group: '提示' },

    { name: 'form.helper', label: '表单辅助文字', group: '表单' },
    { name: 'form.error',  label: '表单错误文字', group: '表单' }
  ];

  const ROLE_NAMES = ROLES.map(r => r.name);
  const ROLE_LABELS = Object.fromEntries(ROLES.map(r => [r.name, r.label]));

  // 内置主题。值为字符串 = 直接指定(literal); 对象 = 引用别的角色(ref)。
  // link.text 在三套主题中都引用 accent.primary, 用于演示引用链与传递影响。
  const BUILTIN_THEMES = {
    light: {
      label: '亮色',
      base: {
        'text.strong':      '#0b1220',
        'text.main':        '#1f2937',
        'text.muted':       '#475467',
        'text.placeholder': '#667085',

        'surface.base':     '#ffffff',
        'surface.raised':   '#f7f8fa',
        'surface.input':    '#ffffff',

        'border.default':   '#d0d5dd',
        'border.strong':    '#475467',

        'accent.primary':      '#175cd3',
        'accent.primaryHover': '#1849a9',
        'text.onPrimary':      '#ffffff',
        'link.text':           { type: 'ref', value: 'accent.primary' },

        'alert.info.text':    '#175cd3',
        'alert.warning.text': '#b54708',
        'alert.danger.text':  '#b42318',

        'form.helper': '#475467',
        'form.error':  '#b42318'
      }
    },
    dark: {
      label: '暗色',
      base: {
        'text.strong':      '#f5f7fa',
        'text.main':        '#e4e7ec',
        'text.muted':       '#b2b8c3',
        'text.placeholder': '#9aa4b2',

        'surface.base':     '#0b1220',
        'surface.raised':   '#161c28',
        'surface.input':    '#141b27',

        'border.default':   '#344054',
        'border.strong':    '#98a2b3',

        'accent.primary':      '#84adff',
        'accent.primaryHover': '#a6c2ff',
        'text.onPrimary':      '#101828',
        'link.text':           { type: 'ref', value: 'accent.primary' },

        'alert.info.text':    '#84adff',
        'alert.warning.text': '#f79009',
        'alert.danger.text':  '#f97066',

        'form.helper': '#b2b8c3',
        'form.error':  '#f97066'
      }
    },
    'high-contrast': {
      label: '高对比',
      base: {
        'text.strong':      '#ffffff',
        'text.main':        '#ffffff',
        'text.muted':       '#ffffff',
        'text.placeholder': '#ffffff',

        'surface.base':     '#000000',
        'surface.raised':   '#000000',
        'surface.input':    '#000000',

        'border.default':   '#ffffff',
        'border.strong':    '#ffffff',

        'accent.primary':      '#ffdd00',
        'accent.primaryHover': '#ffe95c',
        'text.onPrimary':      '#000000',
        'link.text':           { type: 'ref', value: 'accent.primary' },

        'alert.info.text':    '#80d8ff',
        'alert.warning.text': '#ffe14d',
        'alert.danger.text':  '#ff8a8a',

        'form.helper': '#ffffff',
        'form.error':  '#ff8a8a'
      }
    }
  };

  // 预览组件与它们消费的角色(用于受影响定位)
  const COMPONENTS = [
    {
      id: 'page-header', name: '页头',
      roles: ['text.strong', 'text.muted', 'surface.base', 'border.default']
    },
    {
      id: 'alert-info', name: '信息提示框',
      roles: ['alert.info.text', 'text.main', 'surface.raised', 'border.default']
    },
    {
      id: 'alert-warning', name: '警告提示框',
      roles: ['alert.warning.text', 'text.main', 'surface.raised', 'border.default']
    },
    {
      id: 'alert-danger', name: '危险提示框',
      roles: ['alert.danger.text', 'text.main', 'surface.raised', 'border.default']
    },
    {
      id: 'form-card', name: '表单卡片',
      roles: [
        'text.main', 'text.placeholder', 'surface.raised', 'surface.input',
        'border.default', 'border.strong', 'accent.primary', 'accent.primaryHover',
        'text.onPrimary', 'link.text', 'form.helper', 'form.error'
      ]
    }
  ];

  // WCAG 对比度校验清单。large=true 为大号/粗体文字, 阈值 3:1, 否则 4.5:1。
  const CONTRAST_CHECKS = [
    { component: 'page-header', slot: '主标题', role: 'text.strong',      bg: 'surface.base',   large: true  },
    { component: 'page-header', slot: '副标题', role: 'text.muted',       bg: 'surface.base',   large: false },

    { component: 'alert-info',    slot: '提示标题', role: 'alert.info.text',    bg: 'surface.raised', large: false },
    { component: 'alert-warning', slot: '提示标题', role: 'alert.warning.text', bg: 'surface.raised', large: false },
    { component: 'alert-danger',  slot: '提示标题', role: 'alert.danger.text',  bg: 'surface.raised', large: false },
    { component: 'alert-info',    slot: '正文',     role: 'text.main',          bg: 'surface.raised', large: false },
    { component: 'alert-warning', slot: '正文',     role: 'text.main',          bg: 'surface.raised', large: false },
    { component: 'alert-danger',  slot: '正文',     role: 'text.main',          bg: 'surface.raised', large: false },

    { component: 'form-card', slot: '字段标签',   role: 'text.main',        bg: 'surface.raised', large: false },
    { component: 'form-card', slot: '输入文字',   role: 'text.main',        bg: 'surface.input',  large: false },
    { component: 'form-card', slot: '占位文字',   role: 'text.placeholder', bg: 'surface.input',  large: false },
    { component: 'form-card', slot: '辅助说明',   role: 'form.helper',      bg: 'surface.raised', large: false },
    { component: 'form-card', slot: '错误提示',   role: 'form.error',       bg: 'surface.raised', large: false },
    { component: 'form-card', slot: '主按钮文字', role: 'text.onPrimary',   bg: 'accent.primary', large: false },
    { component: 'form-card', slot: '次按钮文字', role: 'text.main',        bg: 'surface.raised', large: false },
    { component: 'form-card', slot: '链接文字',   role: 'link.text',        bg: 'surface.raised', large: false }
  ];

  // 需求 5 的样例: 两个不同角色赋同一个颜色, 改一个不影响另一个
  const SAME_COLOR_SAMPLE = {
    layerName: '同色不同角色样例',
    entries: {
      'alert.warning.text': { type: 'literal', value: '#b54708' },
      'text.main':          { type: 'literal', value: '#b54708' }
    },
    // 演示动作: 只改警告文字
    tweak: { role: 'alert.warning.text', entry: { type: 'literal', value: '#7a2e0e' } },
    note: 'alert.warning.text 与 text.main 是两个独立角色, 此处被赋了同一个十六进制值; 修改其中一个, 另一个不会跟随。'
  };

  return {
    ROLES, ROLE_NAMES, ROLE_LABELS,
    BUILTIN_THEMES, COMPONENTS, CONTRAST_CHECKS, SAME_COLOR_SAMPLE
  };
});
