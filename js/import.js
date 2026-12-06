/*
 * 配置导入: 支持当前 v2 结构与 v1 老写法。
 * 老写法特征: area 命名(app/richtext/table…)、连字符组合键(ctrl-k)、旧式键名(esc/return)。
 * 只解析、不碰当前配置; 返回逐项结论与一份「暂存配置」供预览。
 */
(function (root, factory) {
  const deps = (typeof require === 'function')
    ? { keys: require('./keys.js'), defaults: require('./defaults.js') }
    : { keys: root.KB, defaults: root.DEFAULTS };
  const mod = factory(deps.keys, deps.defaults);
  if (typeof module !== 'undefined' && module.exports) module.exports = mod;
  else root.Import = mod;
})(typeof self !== 'undefined' ? self : this, function (KB, DEFAULTS) {
  'use strict';

  const LEGACY_SCOPES = {
    app: 'global', application: 'global', global: 'global',
    text: 'editor', richtext: 'editor', editor: 'editor',
    table: 'list', grid: 'list', list: 'list',
  };

  function importConfig(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return {
        fatal: 'JSON 解析失败: ' + err.message,
        items: [], staged: null, version: null,
        summary: { total: 0, ok: 0, info: 0, warning: 0, error: 0 },
      };
    }

    const items = [];
    const staged = DEFAULTS.freshConfig();
    const seen = new Map(); // scope + '|' + binding -> item index

    const applyItem = (rawScope, commandId, rawBinding) => {
      const index = items.length;
      const item = {
        index, rawScope, scope: null, commandId: String(commandId || '').trim(),
        rawBinding: rawBinding == null ? '' : String(rawBinding),
        normalized: null, status: 'ok', reasons: [],
      };

      const mappedScope = LEGACY_SCOPES[String(rawScope || '').toLowerCase()];
      if (!mappedScope) {
        item.status = 'error';
        item.reasons.push('未知范围「' + rawScope + '」');
      }
      item.scope = mappedScope || null;

      const parsed = KB.parseBinding(item.rawBinding, KB.isMac());
      if (parsed.error) {
        item.status = 'error';
        item.reasons.push(parsed.error);
      } else {
        item.normalized = parsed.binding;
      }

      if (!DEFAULTS.COMMAND_MAP[item.commandId]) {
        item.status = 'error';
        item.reasons.push('未知命令「' + item.commandId + '」(内置清单中不存在)');
      }

      if (item.status === 'ok' && item.scope && item.normalized) {
        const cmd = DEFAULTS.COMMAND_MAP[item.commandId];
        if (item.scope !== cmd.home) {
          item.status = 'info';
          item.reasons.push('命令原属「' + DEFAULTS.SCOPE_MAP[cmd.home].name +
            '」, 将作为自定义位移到「' + DEFAULTS.SCOPE_MAP[item.scope].name + '」');
        }
        const dedupKey = item.scope + '|' + item.normalized;
        if (seen.has(dedupKey)) {
          item.status = 'warning';
          item.reasons.push('与第 ' + (seen.get(dedupKey) + 1) +
            ' 条在同一范围重复绑定, 导入后会形成冲突');
        } else {
          seen.set(dedupKey, index);
        }
        staged.scopes[item.scope].bindings[item.commandId] = item.normalized;
      }
      items.push(item);
    };

    const version = data.version;
    const collectMap = (scopeKey, map) => {
      for (const [commandId, binding] of Object.entries(map || {})) {
        applyItem(scopeKey, commandId, binding);
      }
    };

    if (data && typeof data === 'object' && data.scopes && typeof data.scopes === 'object') {
      // v2: 与本工具导出同构
      for (const [scopeKey, scopeObj] of Object.entries(data.scopes)) {
        collectMap(scopeKey, scopeObj && scopeObj.bindings);
      }
    } else if (Array.isArray(data.shortcuts)) {
      // v1: 数组写法
      for (const row of data.shortcuts) {
        applyItem(row.area || row.scope, row.command || row.commandId, row.key || row.binding);
      }
    } else if (data && typeof data === 'object') {
      // v1: 映射写法 { "richtext": { "bold": "ctrl-b" } }
      for (const [scopeKey, map] of Object.entries(data)) {
        if (map && typeof map === 'object') collectMap(scopeKey, map);
      }
    } else {
      return {
        fatal: '无法识别的配置结构: 需要 scopes 对象、shortcuts 数组或范围映射',
        items: [], staged: null, version,
        summary: { total: 0, ok: 0, info: 0, warning: 0, error: 0 },
      };
    }

    const summary = { total: items.length, ok: 0, info: 0, warning: 0, error: 0 };
    for (const it of items) summary[it.status]++;
    return {
      fatal: null, version, items,
      staged: summary.error === items.length ? null : staged,
      summary,
    };
  }

  return { importConfig, LEGACY_SCOPES };
});
