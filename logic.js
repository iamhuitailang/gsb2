/* 核心逻辑：规则校验、条件求值、可见性/暂存、类型迁移、导出。
 * 浏览器（app.js）与 Node（test.js）共用，不依赖 DOM。 */
const Logic = (() => {
  const TYPES = ['text', 'number', 'select', 'boolean', 'date'];
  const TYPE_LABEL = { text: '文本', number: '数字', select: '单选', boolean: '是/否', date: '日期' };
  const OPS = [
    ['eq', '等于'], ['neq', '不等于'], ['gt', '>'], ['gte', '≥'],
    ['lt', '<'], ['lte', '≤'], ['contains', '包含'], ['truthy', '为真(已填/是)'],
  ];

  const clone = (o) => JSON.parse(JSON.stringify(o));

  /* ---------- 规则校验：循环引用、引用不存在的字段/条件，均给出具体位置 ---------- */
  function validateForm(form) {
    const errors = [];
    const fields = form.fields || [];
    const conds = form.conditions || [];

    const fieldKeys = new Set();
    fields.forEach((f, i) => {
      const where = `字段 ${i + 1}「${f.label || f.key || '?'}」`;
      if (!f.key) errors.push(`${where}: 缺少字段标识 key`);
      else if (fieldKeys.has(f.key)) errors.push(`${where}: 字段标识「${f.key}」重复`);
      fieldKeys.add(f.key);
      if (!TYPES.includes(f.type)) errors.push(`${where}: 未知字段类型「${f.type}」`);
      if (f.type === 'select' && (!Array.isArray(f.options) || f.options.length === 0)) {
        errors.push(`${where}: 单选类型缺少选项`);
      }
    });

    const condIds = new Set();
    conds.forEach((c) => {
      if (!c.id) errors.push(`条件「${c.name || '?'}」: 缺少条件 id`);
      else if (condIds.has(c.id)) errors.push(`条件「${c.name || c.id}」: 条件 id「${c.id}」重复`);
      condIds.add(c.id);
    });

    conds.forEach((c) => {
      const cname = `条件「${c.name || c.id}」`;
      (c.clauses || []).forEach((cl, idx) => {
        const pos = `${cname} 第 ${idx + 1} 条`;
        if (cl.kind === 'field') {
          if (!fieldKeys.has(cl.field)) errors.push(`${pos}: 引用了不存在的字段「${cl.field}」`);
        } else if (cl.kind === 'condition') {
          if (!condIds.has(cl.ref)) errors.push(`${pos}: 引用了不存在的条件「${cl.ref}」`);
        } else {
          errors.push(`${pos}: 未知子句类型「${cl.kind}」`);
        }
      });
    });

    fields.forEach((f) => {
      const where = `字段「${f.label || f.key}」`;
      if (f.visibleWhen && !condIds.has(f.visibleWhen)) {
        errors.push(`${where}: 可见性引用了不存在的条件「${f.visibleWhen}」`);
      }
      if (f.requiredMode === 'condition' && f.requiredWhen && !condIds.has(f.requiredWhen)) {
        errors.push(`${where}: 必填条件引用了不存在的条件「${f.requiredWhen}」`);
      }
    });

    // 条件引用环检测（DFS，报出完整环路路径）
    const refMap = {};
    conds.forEach((c) => {
      refMap[c.id] = (c.clauses || []).filter((cl) => cl.kind === 'condition').map((cl) => cl.ref);
    });
    const nameOf = (id) => {
      const c = conds.find((x) => x.id === id);
      return c ? (c.name || c.id) : id;
    };
    const color = {}; // 1=访问中 2=完成
    const dfs = (u, path) => {
      color[u] = 1;
      path.push(u);
      for (const v of refMap[u] || []) {
        if (!(v in refMap)) continue; // 不存在的引用已在上面报告
        if (color[v] === 1) {
          const cyc = path.slice(path.indexOf(v)).concat(v).map(nameOf).join(' → ');
          errors.push(`条件循环引用: ${cyc}`);
        } else if (!color[v]) {
          dfs(v, path);
        }
      }
      path.pop();
      color[u] = 2;
    };
    conds.forEach((c) => { if (!color[c.id]) dfs(c.id, []); });

    return errors;
  }

  /* ---------- 条件求值：同时满足(all) / 任一满足(any) / 引用另一条件结果 ---------- */
  function compare(op, a, b) {
    switch (op) {
      case 'eq': return a === b || String(a) === String(b);
      case 'neq': return !(a === b || String(a) === String(b));
      case 'gt': return Number(a) > Number(b);
      case 'gte': return Number(a) >= Number(b);
      case 'lt': return Number(a) < Number(b);
      case 'lte': return Number(a) <= Number(b);
      case 'contains': return String(a ?? '').includes(String(b ?? ''));
      case 'truthy': return !!a && a !== 'false';
      default: return false;
    }
  }

  function evalConditions(form, values) {
    const memo = {};
    const visiting = new Set();
    const evalCond = (id) => {
      if (id in memo) return memo[id];
      if (visiting.has(id)) return false; // 环兜底（校验阶段已报出具体位置）
      const c = (form.conditions || []).find((x) => x.id === id);
      if (!c) return false;
      visiting.add(id);
      const results = (c.clauses || []).map((cl) => {
        if (cl.kind === 'field') return compare(cl.op, values[cl.field], cl.value);
        if (cl.kind === 'condition') return evalCond(cl.ref);
        return false;
      });
      visiting.delete(id);
      const r = c.combinator === 'any' ? results.some(Boolean) : results.every(Boolean);
      memo[id] = r;
      return r;
    };
    (form.conditions || []).forEach((c) => evalCond(c.id));
    return memo; // { 条件id: true/false }
  }

  function fieldStates(form, values) {
    const conds = evalConditions(form, values);
    const states = {};
    (form.fields || []).forEach((f) => {
      const visible = f.visibleWhen ? !!conds[f.visibleWhen] : true;
      const required = f.requiredMode === 'always' ? true
        : f.requiredMode === 'condition' ? (visible && !!conds[f.requiredWhen])
        : false;
      states[f.key] = { visible, required };
    });
    return { states, conds };
  }

  /* ---------- 可见性协调：隐藏的字段值移入暂存，恢复可见时自动回填 ---------- */
  function reconcile(form, draft) {
    const moved = [];
    for (let round = 0; round < 50; round++) {
      const { states } = fieldStates(form, draft.values);
      let changed = false;
      for (const f of form.fields || []) {
        const st = states[f.key];
        if (!st) continue;
        if (!st.visible && Object.prototype.hasOwnProperty.call(draft.values, f.key)) {
          draft.stash[f.key] = draft.values[f.key];
          delete draft.values[f.key];
          moved.push({ key: f.key, action: 'stashed' });
          changed = true;
        } else if (st.visible && Object.prototype.hasOwnProperty.call(draft.stash, f.key)) {
          draft.values[f.key] = draft.stash[f.key];
          delete draft.stash[f.key];
          moved.push({ key: f.key, action: 'restored' });
          changed = true;
        }
      }
      if (!changed) break; // 收敛（级联隐藏/恢复会多轮处理）
    }
    return moved;
  }

  /* ---------- 类型迁移：可沿用的值保留，不可沿用的标记待确认 ---------- */
  function convertValue(value, fromField, toField) {
    if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
    const to = toField.type;
    if (fromField.type === to && to !== 'select') return { ok: true, value };
    switch (to) {
      case 'text':
        return { ok: true, value: String(value) };
      case 'number': {
        const n = typeof value === 'number' ? value : Number(String(value).trim());
        return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: `「${value}」不是数字` };
      }
      case 'boolean': {
        if (typeof value === 'boolean') return { ok: true, value };
        const s = String(value).trim();
        if (['true', '是', '1'].includes(s)) return { ok: true, value: true };
        if (['false', '否', '0'].includes(s)) return { ok: true, value: false };
        return { ok: false, reason: `「${value}」无法转为是/否` };
      }
      case 'select': {
        const s = String(value);
        return (toField.options || []).includes(s)
          ? { ok: true, value: s }
          : { ok: false, reason: `「${value}」不在新选项 [${(toField.options || []).join(', ')}] 中` };
      }
      case 'date': {
        const s = String(value);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? { ok: true, value: s } : { ok: false, reason: `「${value}」不是 YYYY-MM-DD 日期` };
      }
      default:
        return { ok: false, reason: `未知类型「${to}」` };
    }
  }

  // 保存规则时调用：对比旧规则与新规则，迁移草稿中受影响的值
  function migrateDraft(oldForm, newForm, draft) {
    if (!draft.invalid) draft.invalid = [];
    const invalid = [];
    const oldMap = {};
    (oldForm && oldForm.fields || []).forEach((f) => { oldMap[f.key] = f; });
    const newKeys = new Set((newForm.fields || []).map((f) => f.key));

    (newForm.fields || []).forEach((f) => {
      const of = oldMap[f.key];
      if (!of) return; // 新增字段无旧值
      const typeChanged = of.type !== f.type
        || (f.type === 'select' && JSON.stringify(of.options || []) !== JSON.stringify(f.options || []));
      if (!typeChanged) return;
      for (const bucket of ['values', 'stash']) {
        if (Object.prototype.hasOwnProperty.call(draft[bucket], f.key)) {
          const r = convertValue(draft[bucket][f.key], of, f);
          if (r.ok) {
            if (r.value === undefined) delete draft[bucket][f.key];
            else draft[bucket][f.key] = r.value;
          } else {
            invalid.push({
              key: f.key, label: f.label || f.key, value: draft[bucket][f.key],
              fromType: of.type, toType: f.type, reason: r.reason,
            });
            delete draft[bucket][f.key];
          }
        }
      }
    });

    // 已删除字段的遗留值
    if (oldForm && oldForm.fields) {
      for (const bucket of ['values', 'stash']) {
        Object.keys(draft[bucket]).forEach((k) => {
          if (!newKeys.has(k)) {
            invalid.push({
              key: k, label: (oldMap[k] && oldMap[k].label) || k, value: draft[bucket][k],
              fromType: (oldMap[k] || {}).type || '?', toType: null, reason: '字段已在新规则中删除',
            });
            delete draft[bucket][k];
          }
        });
      }
    }

    draft.invalid.push(...invalid);
    return invalid;
  }

  /* ---------- 导出：只包含当前有效（可见）字段 ---------- */
  function exportAnswers(form, draft) {
    const { states } = fieldStates(form, draft.values);
    const answers = {};
    const missingRequired = [];
    (form.fields || []).forEach((f) => {
      const st = states[f.key];
      if (!st || !st.visible) return;
      const v = draft.values[f.key];
      if (v !== undefined && v !== '') answers[f.key] = v;
      if (st.required && (v === undefined || v === '')) missingRequired.push(f.label || f.key);
    });
    return { answers, missingRequired };
  }

  return {
    TYPES, TYPE_LABEL, OPS, clone,
    validateForm, compare, evalConditions, fieldStates,
    reconcile, convertValue, migrateDraft, exportAnswers,
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Logic;
