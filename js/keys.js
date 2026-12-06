/*
 * 按键模型: 规范化、解析、展示。
 * 一个「和弦(chord)」= 可选修饰键 + 一个主键, 如 Ctrl+K、G、Shift+G。
 * 一个「绑定(binding)」= 一个和弦, 或两个和弦组成的序列(空格分隔), 如 "Ctrl+K Ctrl+0"。
 * 规范字符串与平台无关(修饰键固定写作 Ctrl/Alt/Shift/Meta), 展示时再映射为 macOS 符号。
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else root.KB = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const MOD_ALIASES = {
    ctrl: 'Ctrl', control: 'Ctrl', ctl: 'Ctrl',
    alt: 'Alt', opt: 'Alt', option: 'Alt',
    shift: 'Shift',
    meta: 'Meta', cmd: 'Meta', command: 'Meta', win: 'Meta',
    mod: '__MOD__', // 平台主键: macOS=Meta, 其他=Ctrl, 解析时按平台替换
  };

  const NAMED_KEYS = new Set([
    'Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Insert',
    'Home', 'End', 'PageUp', 'PageDown', 'Space',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
    'Control', 'Alt', 'Shift', 'Meta',
  ]);
  const PUNCT_CODES = new Set([
    'Comma', 'Period', 'Slash', 'Semicolon', 'Quote',
    'BracketLeft', 'BracketRight', 'Minus', 'Equal',
    'Backquote', 'Backslash', 'IntlBackslash',
  ]);
  const NUMPAD_NAMED = new Set([
    'NumpadEnter', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply',
    'NumpadDivide', 'NumpadDecimal',
  ]);

  const KEY_DISPLAY = {
    Enter: '回车', Escape: 'Esc', Tab: 'Tab', Backspace: '退格', Delete: 'Del',
    Insert: '插入', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
    Space: '空格', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
    BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=',
    Backquote: '`', Backslash: '\\', IntlBackslash: '\\',
    NumpadEnter: '小回车', NumpadAdd: '小键盘+', NumpadSubtract: '小键盘-',
    NumpadMultiply: '小键盘*', NumpadDivide: '小键盘/', NumpadDecimal: '小键盘.',
  };
  for (let i = 0; i <= 9; i++) {
    KEY_DISPLAY['Numpad' + i] = '小键盘' + i;
    KEY_DISPLAY['Digit' + i] = String(i);
  }

  // 单字符标点 → 标准代码名(与 KeyboardEvent.code 对齐)
  const CHAR_ALIASES = {
    ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon',
    "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight',
    '-': 'Minus', '=': 'Equal', '`': 'Backquote', '\\': 'Backslash',
  };

  const LEGACY_KEY_ALIASES = {
    return: 'Enter', esc: 'Escape', space: 'Space', spacebar: 'Space',
    del: 'Delete', ins: 'Insert', pgup: 'PageUp', pgdn: 'PageDown',
    plus: 'Equal',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
  };

  const MODIFIER_CODES = new Set([
    'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
    'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
  ]);
  const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

  function isMac() {
    return typeof navigator !== 'undefined' &&
      /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  }

  function isAllowedMain(main) {
    if (!main) return false;
    if (/^[A-Z]$/.test(main) || /^[0-9]$/.test(main)) return true;
    if (NAMED_KEYS.has(main) || PUNCT_CODES.has(main) || NUMPAD_NAMED.has(main)) return true;
    if (/^Numpad[0-9]$/.test(main)) return true;
    return false;
  }

  /* 从真实 KeyboardEvent 取出规范和弦; 纯修饰键按下返回 {modOnly:true} */
  function normalizeEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    if (e.metaKey) mods.push('Meta');

    const code = e.code || '';
    let main = null;
    if (/^Key[A-Z]$/.test(code)) main = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) main = code.slice(5);
    else if (/^Numpad[0-9]$/.test(code)) main = code;
    else if (/^F\d{1,2}$/.test(code)) main = code;
    else if (code === 'Space') main = 'Space';
    else if (PUNCT_CODES.has(code) || NUMPAD_NAMED.has(code)) main = code;
    else if (NAMED_KEYS.has(e.key)) main = e.key;
    else if (e.key && e.key.length === 1) main = e.key.toUpperCase();

    if (!main) return { unsupported: true, raw: e.key || code };
    if (!isAllowedMain(main)) return { unsupported: true, raw: main };
    // 主键本身是修饰键 → 这是一次纯修饰键动作(e.key 可能是 Control 等原始名)
    if (MODIFIER_CODES.has(code) || MODIFIER_KEYS.has(e.key)) {
      return { modOnly: true };
    }

    return { chordId: mods.concat(main).join('+'), mods, main };
  }

  /* 解析单个和弦字符串, 失败抛 Error(带 reason) */
  function parseChord(text, mac) {
    const raw = String(text).trim();
    if (!raw) throw new Error('空按键');
    const parts = raw.split('+').map(s => s.trim()).filter(Boolean);
    const mods = [];
    let main = null;
    for (const p of parts) {
      const low = p.toLowerCase();
      if (MOD_ALIASES[low]) {
        const mapped = MOD_ALIASES[low] === '__MOD__' ? (mac ? 'Meta' : 'Ctrl') : MOD_ALIASES[low];
        if (!mods.includes(mapped)) mods.push(mapped);
        continue;
      }
      if (main) throw new Error('一个和弦只能有一个主键: ' + raw);
      let candidate;
      if (CHAR_ALIASES[p]) candidate = CHAR_ALIASES[p];
      else if (p.length === 1) candidate = p.toUpperCase();
      else candidate = LEGACY_KEY_ALIASES[low] || (p[0].toUpperCase() + p.slice(1).toLowerCase());
      if (!isAllowedMain(candidate)) {
        throw new Error('未知按键「' + p + '」');
      }
      main = candidate;
    }
    if (!main) throw new Error('缺少主键(不能只按修饰键): ' + raw);
    mods.sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
    return mods.concat(main).join('+');
  }

  /* 解析完整绑定(单和弦或两步序列), 返回 {binding, chords, error} */
  function parseBinding(text, mac) {
    const raw = String(text || '').trim();
    if (!raw) return { error: '空绑定' };
    // 支持 "g g"、"g,g"、"g -> g"、老写法 "ctrl-k ctrl-j"
    const tokens = raw.split(/(?:\s+|->|→|,)/).map(s => s.trim()).filter(Boolean);
    // 老写法 ctrl-k 视为和弦内部连字符(F 键写作 F1 不带连字符, 不受影响)
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].includes('-')) tokens[i] = tokens[i].replace(/-/g, '+');
    }
    if (tokens.length < 1 || tokens.length > 2) {
      return { error: '只支持单键/组合键或两步序列, 实际 ' + tokens.length + ' 段' };
    }
    const chords = [];
    for (const t of tokens) {
      try {
        chords.push(parseChord(t, mac));
      } catch (err) {
        return { error: err.message };
      }
    }
    // 注: 两步相同是合法的(如 Vim 风格 G G), 不做拒绝
    return { binding: chords.join(' '), chords };
  }

  function splitBinding(binding) {
    return String(binding || '').split(/\s+/).filter(Boolean);
  }

  function displayMain(main) {
    return KEY_DISPLAY[main] || main;
  }

  function displayChord(chordId, mac) {
    const parts = chordId.split('+');
    if (mac) {
      const sym = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' };
      return parts.map(p => sym[p] || displayMain(p)).join('');
    }
    return parts.map(p => MOD_ORDER.includes(p) ? p : displayMain(p)).join('+');
  }

  function displayBinding(binding, mac) {
    return splitBinding(binding).map(c => displayChord(c, mac)).join(' → ');
  }

  /* 是否为不带修饰键的「打字键」(字母/数字/空格/标点) */
  function isBareTypingChord(chordId) {
    const parts = chordId.split('+');
    if (parts.some(p => MOD_ORDER.includes(p))) return false;
    const main = parts[parts.length - 1];
    return /^[A-Z0-9]$/.test(main) || main === 'Space' || PUNCT_CODES.has(main);
  }

  return {
    MOD_ORDER, NAMED_KEYS, PUNCT_CODES,
    isMac, isAllowedMain,
    normalizeEvent, parseChord, parseBinding,
    splitBinding, displayChord, displayBinding, displayMain,
    isBareTypingChord, LEGACY_KEY_ALIASES,
  };
});
