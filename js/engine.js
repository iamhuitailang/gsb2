/*
 * engine.js — 主题解析引擎
 * 职责:
 *  1. 按 基础主题 -> 覆盖层(从下到上) 解析每个角色的最终颜色
 *  2. 区分直接指定(literal) 与角色引用(ref), 并保留来源层信息
 *  3. 检测引用循环 / 缺失引用, 给出角色与引用链
 *  4. WCAG 对比度计算与组件级校验
 *  5. 反向依赖(改一个角色会牵连哪些角色/组件)
 *  6. 层与层之间的差异比对、导出/导入校验
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./tokens.js') : root.ThemeTokens);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ThemeEngine = api;
})(typeof self !== 'undefined' ? self : globalThis, function (T) {
  'use strict';

  const HEX = /^#([0-9a-f]{6})$/i;

  function isHex(v) { return typeof v === 'string' && HEX.test(v); }

  function normalizeEntry(raw) {
    if (typeof raw === 'string') return { type: 'literal', value: raw.trim() };
    if (raw && (raw.type === 'literal' || raw.type === 'ref') && typeof raw.value === 'string') {
      return { type: raw.type, value: raw.value.trim() };
    }
    return null;
  }

  // ---------- 颜色与 WCAG ----------

  function hexToRgb(hex) {
    const m = HEX.exec(hex);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function channelLuminance(c) {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }

  function relativeLuminance(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    return 0.2126 * channelLuminance(rgb.r)
      + 0.7152 * channelLuminance(rgb.g)
      + 0.0722 * channelLuminance(rgb.b);
  }

  function contrastRatio(hexA, hexB) {
    const la = relativeLuminance(hexA);
    const lb = relativeLuminance(hexB);
    if (la === null || lb === null) return null;
    const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
    return (hi + 0.05) / (lo + 0.05);
  }

  // ---------- 层栈 ----------

  // 把基础主题和覆盖层整理成统一的栈: [{name, kind, entries}]
  function buildStack(baseThemeName, layers) {
    const theme = T.BUILTIN_THEMES[baseThemeName];
    const stack = [{
      name: theme.label + '基础值',
      kind: 'base',
      entries: { ...theme.base }
    }];
    layers.forEach((layer, i) => {
      stack.push({ name: layer.name || ('覆盖层 ' + (i + 1)), kind: 'layer', layerId: layer.id, entries: layer.entries || {} });
    });
    return stack;
  }

  function findEntry(stack, role) {
    for (let i = stack.length - 1; i >= 0; i--) {
      const e = stack[i].entries[role];
      if (e !== undefined) return { layer: stack[i], entry: normalizeEntry(e) };
    }
    return null;
  }

  /**
   * 解析单个角色。
   * 返回 { role, color, type, source:{layerName,kind,layerId}, refChain:[roles], error }
   * error: null | { kind:'cycle'|'missing'|'malformed'|'unresolved', chain, detail, role }
   */
  function resolveRole(role, stack) {
    const chain = [];
    let current = role;
    let guard = 0;

    while (guard++ < 200) {
      chain.push(current);
      const found = findEntry(stack, current);
      if (!found) {
        return {
          role, color: null, type: null, source: null, refChain: chain,
          error: { kind: 'unresolved', role: current, chain: chain.slice(), detail: '角色没有任何取值' }
        };
      }
      const entry = found.entry;
      if (!entry) {
        return {
          role, color: null, type: null, source: { layerName: found.layer.name, kind: found.layer.kind, layerId: found.layer.layerId },
          refChain: chain,
          error: { kind: 'malformed', role: current, chain: chain.slice(), detail: '取值格式不正确(应为 #rrggbb 或引用对象)' }
        };
      }
      if (entry.type === 'literal') {
        if (!isHex(entry.value)) {
          return {
            role, color: null, type: 'literal',
            source: { layerName: found.layer.name, kind: found.layer.kind, layerId: found.layer.layerId },
            refChain: chain,
            error: { kind: 'malformed', role: current, chain: chain.slice(), detail: '颜色必须是 #rrggbb 六位十六进制' }
          };
        }
        return {
          role, color: entry.value, type: chain.length > 1 ? 'ref' : 'literal',
          // roleRole 记录入口角色本身是 ref 还是 literal, 供 UI 标注
          entryType: role === current ? 'literal' : 'ref',
          source: { layerName: found.layer.name, kind: found.layer.kind, layerId: found.layer.layerId },
          refChain: chain, error: null
        };
      }
      // ref
      if (chain.includes(entry.value)) {
        const cyc = chain.slice(chain.indexOf(entry.value)).concat(entry.value);
        return {
          role, color: null, type: 'ref',
          source: { layerName: found.layer.name, kind: found.layer.kind, layerId: found.layer.layerId },
          refChain: chain,
          error: { kind: 'cycle', role: current, chain: cyc, detail: '角色引用形成循环: ' + cyc.join(' → ') }
        };
      }
      current = entry.value;
    }
    return {
      role, color: null, type: null, source: null, refChain: chain,
      error: { kind: 'cycle', role, chain, detail: '引用链过长' }
    };
  }

  function resolveAll(baseThemeName, layers) {
    const stack = buildStack(baseThemeName, layers);
    const out = {};
    T.ROLE_NAMES.forEach(role => { out[role] = resolveRole(role, stack); });
    return out;
  }

  // ---------- 校验 ----------

  function validate(baseThemeName, layers) {
    const resolved = resolveAll(baseThemeName, layers);
    const errors = [];   // 阻断性: 循环 / 缺失 / 格式
    const warnings = []; // 提醒性: 对比度不达标

    T.ROLE_NAMES.forEach(role => {
      const r = resolved[role];
      if (r.error) {
        errors.push({
          kind: r.error.kind, role: r.error.role, chain: r.error.chain,
          detail: r.error.detail, components: componentsUsing(r.error.role)
        });
      }
    });

    T.CONTRAST_CHECKS.forEach(check => {
      const fg = resolved[check.role];
      const bg = resolved[check.bg];
      if (!fg.color || !bg.color) return; // 解析错误已在 errors 里报告
      const ratio = contrastRatio(fg.color, bg.color);
      if (ratio === null) return;
      const minimum = check.large ? 3 : 4.5;
      if (ratio < minimum) {
        warnings.push({
          kind: 'contrast',
          role: check.role, bgRole: check.bg,
          component: check.component, slot: check.slot,
          ratio: round2(ratio), minimum, large: !!check.large,
          fg: fg.color, bg: bg.color,
          detail: T.ROLE_LABELS[check.role] + ' 在「' + componentName(check.component) + ' / ' + check.slot +
            '」对比度 ' + round2(ratio) + ':1, 低于 ' + minimum + ':1'
        });
      }
    });

    return { resolved, errors, warnings };
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  function componentName(id) {
    const c = T.COMPONENTS.find(x => x.id === id);
    return c ? c.name : id;
  }

  function componentsUsing(role) {
    return T.COMPONENTS.filter(c => c.roles.includes(role)).map(c => ({ id: c.id, name: c.name }));
  }

  // 直接或间接引用 role 的所有角色(反向依赖, 含自身)
  function reverseDependents(role, baseThemeName, layers) {
    const stack = buildStack(baseThemeName, layers);
    // 建正向引用边: A -> B 表示 A 的入口取值引用 B
    const edges = {};
    T.ROLE_NAMES.forEach(r => {
      const found = findEntry(stack, r);
      if (found && found.entry && found.entry.type === 'ref') edges[r] = found.entry.value;
    });
    const result = new Set([role]);
    let changed = true;
    while (changed) {
      changed = false;
      Object.entries(edges).forEach(([from, to]) => {
        if (result.has(to) && !result.has(from)) { result.add(from); changed = true; }
      });
    }
    return [...result];
  }

  // 修改 role 后受影响的组件(角色本身 + 传递依赖所涉及的组件)
  function affectedComponents(role, baseThemeName, layers) {
    const roles = reverseDependents(role, baseThemeName, layers);
    const comps = new Map();
    roles.forEach(r => {
      componentsUsing(r).forEach(c => {
        if (!comps.has(c.id)) comps.set(c.id, { ...c, via: [] });
        comps.get(c.id).via.push(r);
      });
    });
    return { roles, components: [...comps.values()] };
  }

  // ---------- 差异 ----------

  // 两个覆盖层之间的条目差异
  function diffEntries(before, after) {
    const names = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    const added = [], removed = [], changed = [];
    names.forEach(role => {
      const a = before && before[role] !== undefined ? normalizeEntry(before[role]) : null;
      const b = after && after[role] !== undefined ? normalizeEntry(after[role]) : null;
      if (!a && b) added.push({ role, after: b });
      else if (a && !b) removed.push({ role, before: a });
      else if (JSON.stringify(a) !== JSON.stringify(b)) changed.push({ role, before: a, after: b });
    });
    return { added, removed, changed };
  }

  // 两套解析结果的最终颜色差异(用于预览对照)
  function diffResolved(beforeMap, afterMap) {
    const diffs = [];
    T.ROLE_NAMES.forEach(role => {
      const a = beforeMap[role], b = afterMap[role];
      const ca = a ? a.color : null;
      const cb = b ? b.color : null;
      if (ca !== cb) diffs.push({ role, before: ca, after: cb });
    });
    return diffs;
  }

  // ---------- 导出 / 导入 ----------

  const FORMAT_VERSION = 1;

  function exportTheme(layers, meta) {
    return {
      format: 'theme-debugger',
      version: FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      meta: meta || {},
      layers: layers.map(l => ({ id: l.id, name: l.name, entries: l.entries })),
      // 三套内置主题下的解析快照, 重新载入后用于核对对照结果一致
      resolvedSnapshot: Object.fromEntries(
        Object.keys(T.BUILTIN_THEMES).map(name => {
          const v = validate(name, layers);
          return [name, {
            colors: Object.fromEntries(T.ROLE_NAMES.map(r => [r, v.resolved[r].color])),
            errors: v.errors.length,
            warnings: v.warnings.length
          }];
        })
      )
    };
  }

  // 导入校验。返回 { ok, errors:[], layers } 。不合法的条目逐条报告并跳过。
  function importTheme(payload) {
    const errors = [];
    if (!payload || typeof payload !== 'object') {
      return { ok: false, errors: ['文件内容不是合法 JSON 对象'], layers: [] };
    }
    if (payload.format !== 'theme-debugger') {
      errors.push('缺少 format: "theme-debugger" 标识, 可能不是本工具导出的文件');
    }
    if (!Array.isArray(payload.layers)) {
      return { ok: false, errors: errors.concat(['layers 必须是数组']), layers: [] };
    }
    const layers = [];
    payload.layers.forEach((layer, i) => {
      const entries = {};
      if (!layer || typeof layer !== 'object' || !layer.entries || typeof layer.entries !== 'object') {
        errors.push('第 ' + (i + 1) + ' 个覆盖层格式不正确, 已跳过');
        return;
      }
      Object.entries(layer.entries).forEach(([role, raw]) => {
        if (!T.ROLE_NAMES.includes(role)) {
          errors.push('未知角色 ' + role + ' 已忽略');
          return;
        }
        const entry = normalizeEntry(raw);
        if (!entry) {
          errors.push(role + ' 的取值格式不正确, 已忽略');
          return;
        }
        if (entry.type === 'literal' && !isHex(entry.value)) {
          errors.push(role + ' 的颜色 ' + entry.value + ' 不是 #rrggbb, 已忽略');
          return;
        }
        if (entry.type === 'ref' && !T.ROLE_NAMES.includes(entry.value)) {
          errors.push(role + ' 引用了未知角色 ' + entry.value + ', 已忽略');
          return;
        }
        entries[role] = entry;
      });
      layers.push({
        id: layer.id || ('imported-' + Date.now() + '-' + i),
        name: String(layer.name || ('导入层 ' + (i + 1))),
        entries
      });
    });
    return { ok: errors.length === 0, errors, layers, snapshot: payload.resolvedSnapshot || null };
  }

  // 解析一批手工输入的覆盖条目(批量替换对话框用)
  function parseEntries(record) {
    const errors = [], entries = {};
    if (!record || typeof record !== 'object') return { ok: false, errors: ['内容必须是 { "角色": "值" } 的对象'], entries: {} };
    Object.entries(record).forEach(([role, raw]) => {
      if (!T.ROLE_NAMES.includes(role)) { errors.push('未知角色 ' + role + ', 已忽略'); return; }
      const entry = normalizeEntry(raw);
      if (!entry) { errors.push(role + ' 取值格式不正确, 已忽略'); return; }
      if (entry.type === 'literal' && !isHex(entry.value)) { errors.push(role + ' 颜色 ' + entry.value + ' 非法, 已忽略'); return; }
      if (entry.type === 'ref' && !T.ROLE_NAMES.includes(entry.value)) { errors.push(role + ' 引用未知角色, 已忽略'); return; }
      entries[role] = entry;
    });
    return { ok: errors.length === 0, errors, entries };
  }

  return {
    isHex, hexToRgb, contrastRatio, relativeLuminance,
    buildStack, resolveRole, resolveAll, validate,
    reverseDependents, affectedComponents, componentsUsing,
    diffEntries, diffResolved,
    exportTheme, importTheme, parseEntries, normalizeEntry
  };
});
