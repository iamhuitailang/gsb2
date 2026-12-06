/*
 * LabSheet 核心引擎:单位量纲、公式解析、引用图、循环检测、求值、历史快照、序列化
 * 不依赖 DOM,可在浏览器与 Node 中运行(测试用)。
 */
(function (global) {
  'use strict';

  /* ---------------- 工具 ---------------- */

  function uid() {
    return 'r' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function dimsEqual(a, b) {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of keys) {
      if ((a[k] || 0) !== (b[k] || 0)) return false;
    }
    return true;
  }

  function fmtNum(v) {
    if (!isFinite(v)) return '—';
    if (v === 0) return '0';
    const abs = Math.abs(v);
    let s;
    if (abs >= 1e9 || abs < 1e-4) {
      s = v.toExponential(5).replace(/\.?0+e/, 'e');
    } else {
      s = String(parseFloat(v.toPrecision(8)));
    }
    return s;
  }

  /* ---------------- 单位系统 ----------------
   * 单位 = { dims: {量纲: 幂次}, scale: 相对 SI  coherent 单位的比例, label: 规范显示文本 }
   */

  const DIM_LABELS = {
    mass: '质量', length: '长度', time: '时间', amount: '物质的量',
    temp: '温度', current: '电流', light: '发光强度',
  };

  // 原子单位 → 量纲与 SI 比例
  const ATOMIC_UNITS = {
    kg: { dims: { mass: 1 }, scale: 1 },
    g: { dims: { mass: 1 }, scale: 1e-3 },
    mg: { dims: { mass: 1 }, scale: 1e-6 },
    ug: { dims: { mass: 1 }, scale: 1e-9 },
    t: { dims: { mass: 1 }, scale: 1e3 },
    m: { dims: { length: 1 }, scale: 1 },
    cm: { dims: { length: 1 }, scale: 1e-2 },
    mm: { dims: { length: 1 }, scale: 1e-3 },
    km: { dims: { length: 1 }, scale: 1e3 },
    s: { dims: { time: 1 }, scale: 1 },
    min: { dims: { time: 1 }, scale: 60 },
    h: { dims: { time: 1 }, scale: 3600 },
    mol: { dims: { amount: 1 }, scale: 1 },
    mmol: { dims: { amount: 1 }, scale: 1e-3 },
    umol: { dims: { amount: 1 }, scale: 1e-6 },
    L: { dims: { length: 3 }, scale: 1e-3 },
    mL: { dims: { length: 3 }, scale: 1e-6 },
    uL: { dims: { length: 3 }, scale: 1e-9 },
    Pa: { dims: { mass: 1, length: -1, time: -2 }, scale: 1 },
    kPa: { dims: { mass: 1, length: -1, time: -2 }, scale: 1e3 },
    MPa: { dims: { mass: 1, length: -1, time: -2 }, scale: 1e6 },
    bar: { dims: { mass: 1, length: -1, time: -2 }, scale: 1e5 },
    K: { dims: { temp: 1 }, scale: 1 },
    '%': { dims: {}, scale: 0.01 },
  };

  const FUNCTIONS = ['sqrt', 'ln', 'log', 'exp'];

  function normalizeUnitText(text) {
    return String(text || '')
      .trim()
      .replace(/µ|μ/g, 'u')
      .replace(/·/g, '*')
      .replace(/³/g, '^3').replace(/²/g, '^2').replace(/¹/g, '^1')
      .replace(/／/g, '/')
      // cm3 / m3 / dm3 这类写法
      .replace(/([A-Za-z]+)(\d+)(?=$|\*|\/)/g, '$1^$2');
  }

  function parseAtom(token) {
    const m = /^([A-Za-z%]+)(?:\^(-?\d+))?$/.exec(token);
    if (!m) return { error: '无法识别的单位片段 “' + token + '”' };
    const base = ATOMIC_UNITS[m[1]];
    if (!base) return { error: '未知单位 “' + m[1] + '”' };
    const exp = m[2] !== undefined ? parseInt(m[2], 10) : 1;
    return { label: m[1], exp, dims: base.dims, scale: base.scale };
  }

  function parseProduct(str) {
    const dims = {};
    let scale = 1;
    const atoms = [];
    const net = {};
    if (!str) return { dims, scale, atoms, net };
    for (const token of str.split('*').filter(Boolean)) {
      const r = parseAtom(token);
      if (r.error) return r;
      atoms.push({ label: r.label, exp: r.exp });
      net[r.label] = (net[r.label] || 0) + r.exp;
      scale *= Math.pow(r.scale, r.exp);
      for (const k of Object.keys(r.dims)) {
        dims[k] = (dims[k] || 0) + r.dims[k] * r.exp;
        if (dims[k] === 0) delete dims[k];
      }
    }
    return { dims, scale, atoms, net };
  }

  // 由净幂次表生成规范标签,如 {g:1,mL:-1} -> g/mL
  function labelFromNet(net) {
    const pos = [], neg = [];
    for (const label of Object.keys(net).sort()) {
      const e = net[label];
      if (e > 0) pos.push(e === 1 ? label : label + '^' + e);
      else if (e < 0) neg.push(e === -1 ? label : label + '^' + Math.abs(e));
    }
    if (pos.length && neg.length) return pos.join('·') + '/' + neg.join('·');
    if (pos.length) return pos.join('·');
    if (neg.length) return '1/' + neg.join('·');
    return '';
  }

  // 解析单位文本,如 g/mL、kg·m/s^2、mol/L、%
  function parseUnit(text) {
    const norm = normalizeUnitText(text);
    if (norm === '' || norm === '1') {
      return { ok: true, unit: { dims: {}, scale: 1, net: {}, label: '' } };
    }
    const parts = norm.split('/');
    const num = parseProduct(parts[0]);
    if (num.error) return { ok: false, error: num.error };
    const dims = { ...num.dims };
    let scale = num.scale;
    const net = { ...num.net };

    for (let i = 1; i < parts.length; i++) {
      const den = parseProduct(parts[i]);
      if (den.error) return { ok: false, error: den.error };
      for (const label of Object.keys(den.net)) {
        net[label] = (net[label] || 0) - den.net[label];
        if (net[label] === 0) delete net[label];
      }
      scale /= den.scale;
      for (const k of Object.keys(den.dims)) {
        dims[k] = (dims[k] || 0) - den.dims[k];
        if (dims[k] === 0) delete dims[k];
      }
    }
    return { ok: true, unit: { dims, scale, net, label: labelFromNet(net) } };
  }

  // 两个单位相乘(sign=1)或相除(sign=-1),基于净幂次表合并
  function combineUnits(a, b, sign) {
    const net = {};
    for (const label of Object.keys(a.net || {})) net[label] = (net[label] || 0) + a.net[label];
    for (const label of Object.keys(b.net || {})) {
      net[label] = (net[label] || 0) + b.net[label] * sign;
      if (net[label] === 0) delete net[label];
    }
    const dims = { ...a.dims };
    for (const k of Object.keys(b.dims)) {
      dims[k] = (dims[k] || 0) + b.dims[k] * sign;
      if (dims[k] === 0) delete dims[k];
    }
    return {
      dims,
      net,
      label: labelFromNet(net),
      scale: sign === 1 ? a.scale * b.scale : a.scale / b.scale,
    };
  }

  // 把 mL^2/L 这类可合并的同原子幂次化简;并把常见体积/面积组合归一到单一原子单位
  function canonicalizeUnit(unit) {
    if (!unit.net) return unit;
    const net = {};
    for (const k of Object.keys(unit.net)) net[k] = unit.net[k];

    // 1) 同原子单位幂次已在 net 中合并,这里处理“不同原子但同一量纲”的组合
    //    例如 mL^2/L(mL 与 L 都是 length^3):净量纲 length^3,归一到 mL
    const dimEntries = Object.entries(unit.dims).filter(([, p]) => p);
    let canonicalAtom = null;
    if (dimEntries.length === 1) {
      const [dim, power] = dimEntries[0];
      const table = { length: { 1: 'm', 2: 'cm^2', 3: 'mL' }, mass: { 1: 'g' }, time: { 1: 's' }, amount: { 1: 'mol' } };
      canonicalAtom = table[dim] && table[dim][power];
    }
    if (canonicalAtom) {
      const atomName = canonicalAtom.replace('^2', '');
      const exp = canonicalAtom.indexOf('^2') >= 0 ? 2 : 1;
      return {
        dims: unit.dims,
        net: { [atomName]: exp },
        scale: Math.pow(ATOMIC_UNITS[atomName].scale, exp),
        label: canonicalAtom,
      };
    }
    return { ...unit, net, label: labelFromNet(net) };
  }

  function dimsText(dims) {
    const keys = Object.keys(dims).filter((k) => dims[k]);
    if (!keys.length) return '无量纲';
    return keys.map((k) => (DIM_LABELS[k] || k) + (dims[k] === 1 ? '' : '^' + dims[k])).join('·');
  }

  // 量纲相同才允许换算;返回 value 在新单位下的数值
  function convertValue(value, fromUnit, toUnit) {
    if (!dimsEqual(fromUnit.dims, toUnit.dims)) {
      return { ok: false, error: '量纲不同:' + dimsText(fromUnit.dims) + ' ↔ ' + dimsText(toUnit.dims) };
    }
    return { ok: true, value: (value * fromUnit.scale) / toUnit.scale };
  }

  /* ---------------- 公式词法 / 语法 ---------------- */

  function tokenize(formula) {
    const tokens = [];
    const re = /\s*([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|[A-Za-z_][A-Za-z0-9_]*|[+\-*/()^])/g;
    let last = 0;
    let m;
    while ((m = re.exec(formula)) !== null) {
      if (m.index > last && formula.slice(last, m.index).trim() !== '') {
        return { error: { message: '无法识别的字符 “' + formula.slice(last, m.index).trim() + '”', start: last, end: m.index } };
      }
      const text = m[1];
      const start = m.index + (m[0].length - text.length);
      let type;
      if (/^[0-9]/.test(text)) type = 'num';
      else if ('+-*/()^'.indexOf(text) >= 0) type = 'op';
      else if (FUNCTIONS.indexOf(text) >= 0) type = 'func';
      else type = 'ref';
      tokens.push({ type, text, start, end: start + text.length });
      last = re.lastIndex;
    }
    if (formula.slice(last).trim() !== '') {
      return { error: { message: '公式末尾存在无法识别的内容', start: last, end: formula.length } };
    }
    return { tokens };
  }

  function parse(tokens) {
    let i = 0;
    const peek = () => tokens[i];
    const next = () => tokens[i++];

    function fail(tok, message) {
      const e = new Error(message);
      e.start = tok ? tok.start : 0;
      e.end = tok ? tok.end : 0;
      throw e;
    }

    function parseExpr() {
      let left = parseTerm();
      while (peek() && peek().type === 'op' && (peek().text === '+' || peek().text === '-')) {
        const op = next();
        const right = parseTerm();
        left = { kind: 'bin', op: op.text, left, right, start: left.start, end: right.end };
      }
      return left;
    }
    function parseTerm() {
      let left = parseFactor();
      while (peek() && peek().type === 'op' && (peek().text === '*' || peek().text === '/')) {
        const op = next();
        const right = parseFactor();
        left = { kind: 'bin', op: op.text, left, right, start: left.start, end: right.end };
      }
      return left;
    }
    function parseFactor() {
      const base = parseUnary();
      if (peek() && peek().type === 'op' && peek().text === '^') {
        const op = next();
        const exp = parseFactor(); // 右结合
        return { kind: 'bin', op: '^', left: base, right: exp, start: base.start, end: exp.end };
      }
      return base;
    }
    function parseUnary() {
      if (peek() && peek().type === 'op' && peek().text === '-') {
        const op = next();
        const arg = parseUnary();
        return { kind: 'unary', op: '-', arg, start: op.start, end: arg.end };
      }
      return parsePrimary();
    }
    function parsePrimary() {
      const tok = peek();
      if (!tok) fail(null, '公式不完整,缺少操作数');
      if (tok.type === 'num') {
        next();
        return { kind: 'num', value: parseFloat(tok.text), start: tok.start, end: tok.end };
      }
      if (tok.type === 'func') {
        next();
        const lp = next();
        if (!lp || lp.text !== '(') fail(lp || tok, '函数后缺少括号 “(”');
        const arg = parseExpr();
        const rp = next();
        if (!rp || rp.text !== ')') fail(rp || null, '缺少右括号 “)”');
        return { kind: 'func', name: tok.text, arg, start: tok.start, end: rp.end };
      }
      if (tok.type === 'ref') {
        next();
        return { kind: 'ref', code: tok.text, start: tok.start, end: tok.end };
      }
      if (tok.text === '(') {
        next();
        const inner = parseExpr();
        const rp = next();
        if (!rp || rp.text !== ')') fail(rp || null, '缺少右括号 “)”');
        return { kind: 'paren', arg: inner, start: tok.start, end: rp ? rp.end : tok.end };
      }
      fail(tok, '此处应为数值、引用或括号');
    }

    const ast = parseExpr();
    if (i < tokens.length) fail(tokens[i], '运算符 “' + tokens[i].text + '” 后缺少内容');
    return ast;
  }

  function parseFormula(formula) {
    const t = tokenize(formula);
    if (t.error) return { error: t.error };
    if (!t.tokens.length) return { error: { message: '公式为空', start: 0, end: 0 } };
    try {
      return { ast: parse(t.tokens) };
    } catch (e) {
      return { error: { message: e.message, start: e.start, end: e.end } };
    }
  }

  function collectRefs(ast) {
    const codes = [];
    (function walk(n) {
      if (!n) return;
      if (n.kind === 'ref') codes.push(n.code);
      if (n.left) walk(n.left);
      if (n.right) walk(n.right);
      if (n.arg) walk(n.arg);
    })(ast);
    return codes;
  }

  /* ---------------- 求值(带量纲推导) ---------------- */

  function evalError(node, message) {
    const e = new Error(message);
    e.start = node.start;
    e.end = node.end;
    return e;
  }

  const DIMLESS = { dims: {}, scale: 1, net: {}, label: '' };

  function scaleUnit(unit, factor, suffix) {
    const net = {};
    for (const label of Object.keys(unit.net || {})) net[label] = unit.net[label] * factor;
    const dims = {};
    for (const k of Object.keys(unit.dims)) dims[k] = unit.dims[k] * factor;
    return { dims, net, scale: Math.pow(unit.scale, factor), label: labelFromNet(net) || (unit.label ? '(' + unit.label + ')' + suffix : '') };
  }

  function evalAst(ast, ctx) {
    switch (ast.kind) {
      case 'num':
        return { value: ast.value, unit: { ...DIMLESS } };
      case 'ref': {
        const rowId = ctx.refToId(ast.code);
        if (!rowId) {
          throw evalError(ast, '引用 ' + ast.code + ' 找不到:该行已被删除或不存在');
        }
        const r = ctx.resultOf(rowId);
        if (r.error) {
          throw evalError(ast, ast.code + ' 存在错误:' + r.error.message);
        }
        return { value: r.value, unit: { ...r.unit } };
      }
      case 'unary': {
        const v = evalAst(ast.arg, ctx);
        return { value: -v.value, unit: v.unit };
      }
      case 'paren':
        return evalAst(ast.arg, ctx);
      case 'func': {
        const v = evalAst(ast.arg, ctx);
        if (ast.name === 'sqrt') {
          for (const k of Object.keys(v.unit.dims)) {
            if (v.unit.dims[k] % 2 !== 0) {
              throw evalError(ast, 'sqrt 要求量纲幂次为偶数,当前为 ' + dimsText(v.unit.dims));
            }
          }
          return { value: Math.sqrt(v.value), unit: scaleUnit(v.unit, 0.5, '^0.5') };
        }
        if (ast.name === 'exp') {
          if (!dimsEqual(v.unit.dims, {})) throw evalError(ast, 'exp 的参数必须无量纲,当前为 ' + dimsText(v.unit.dims));
          return { value: Math.exp(v.value), unit: { ...DIMLESS } };
        }
        // log / ln
        if (!dimsEqual(v.unit.dims, {})) throw evalError(ast, ast.name + ' 的参数必须无量纲,当前为 ' + dimsText(v.unit.dims));
        return { value: ast.name === 'ln' ? Math.log(v.value) : Math.log10(v.value), unit: { ...DIMLESS } };
      }
      case 'bin': {
        if (ast.op === '^') {
          const base = evalAst(ast.left, ctx);
          const exp = evalAst(ast.right, ctx);
          if (!dimsEqual(exp.unit.dims, {})) throw evalError(ast, '指数必须是无量纲数,当前为 ' + dimsText(exp.unit.dims));
          const n = exp.value;
          if (!Number.isInteger(n)) throw evalError(ast, '指数必须是整数,当前为 ' + fmtNum(n));
          return {
            value: Math.pow(base.value, n),
            unit: scaleUnit(base.unit, n, '^' + n),
          };
        }
        const a = evalAst(ast.left, ctx);
        const b = evalAst(ast.right, ctx);
        if (ast.op === '+' || ast.op === '-') {
          if (!dimsEqual(a.unit.dims, b.unit.dims)) {
            throw evalError(ast, '加减两侧量纲不同:' + dimsText(a.unit.dims) + ' 与 ' + dimsText(b.unit.dims));
          }
          const bInA = (b.value * b.unit.scale) / a.unit.scale;
          return { value: ast.op === '+' ? a.value + bInA : a.value - bInA, unit: { ...a.unit } };
        }
        if (ast.op === '*' || ast.op === '/') {
          const sign = ast.op === '*' ? 1 : -1;
          return {
            value: ast.op === '*' ? a.value * b.value : a.value / b.value,
            unit: combineUnits(a.unit, b.unit, sign),
          };
        }
        throw evalError(ast, '未知运算符 ' + ast.op);
      }
      default:
        throw evalError(ast, '未知语法节点');
    }
  }

  /* ---------------- 引用图 / 循环 / 全量计算 ---------------- */

  function buildRefMap(rows) {
    const map = {};
    for (const row of rows) map[row.code] = row.id;
    return map;
  }

  // refMap 可选:code -> id;不传时仅基于行内直接引用做检测
  function detectCycles(rows, refMap) {
    const byId = {};
    rows.forEach((r) => (byId[r.id] = r));
    const state = {}; // 0 未访问 1 在栈中 2 完成
    const stack = [];
    const cycles = [];
    const inCycle = new Set();

    function dfs(row) {
      state[row.id] = 1;
      stack.push(row);
      const p = parseFormula(row.formula);
      const refs = p.ast ? collectRefs(p.ast) : [];
      const seen = new Set();
      for (const code of refs) {
        if (seen.has(code)) continue;
        seen.add(code);
        const targetId = refMap ? refMap[code] : null;
        if (!targetId || !byId[targetId]) continue;
        if (state[targetId] === 1) {
          const idx = stack.findIndex((x) => x.id === targetId);
          const path = stack.slice(idx).map((x) => x.code).concat(byId[targetId].code);
          cycles.push(path);
          for (const x of stack.slice(idx)) inCycle.add(x.id);
        } else if (!state[targetId]) {
          dfs(byId[targetId]);
        }
      }
      stack.pop();
      state[row.id] = 2;
    }

    for (const row of rows) {
      if (!state[row.id]) dfs(row);
    }
    return { cycles, inCycle };
  }

  // 全量计算:results[id][group] = { ok, value, unit, error? , span?}
  function computeAll(model) {
    const rows = model.rows;
    const refMap = buildRefMap(rows);
    const byId = {};
    rows.forEach((r) => (byId[r.id] = r));
    const { cycles, inCycle } = detectCycles(rows, refMap);

    const results = {};
    for (const row of rows) results[row.id] = {};

    function cyclePathFor(id) {
      for (const path of cycles) {
        // path 形如 [C4,C5,C4],找到包含该 id 对应 code 的环
        const row = byId[id];
        if (path.slice(0, -1).indexOf(row.code) >= 0) return path;
      }
      return null;
    }

    function evalRow(row, group, visiting) {
      if (results[row.id][group]) return results[row.id][group];
      if (inCycle.has(row.id)) {
        const path = cyclePathFor(row.id);
        const res = { ok: false, error: { message: '循环引用:' + path.join(' → '), kind: 'cycle', path } };
        results[row.id][group] = res;
        return res;
      }
      visiting = visiting || new Set();
      visiting.add(row.id);

      // 基础量:直接读该组数据
      if (row.type === 'base') {
        const g = row.groups[group] || {};
        if (g.value === '' || g.value === undefined || g.value === null || isNaN(Number(g.value))) {
          const res = { ok: false, error: { message: '数值无法识别或为空', kind: 'bad-value' } };
          results[row.id][group] = res;
          return res;
        }
        const up = parseUnit(g.unit || '');
        if (!up.ok) {
          results[row.id][group] = { ok: false, error: { message: up.error, kind: 'bad-unit' } };
          return results[row.id][group];
        }
        results[row.id][group] = { ok: true, value: Number(g.value), unit: up.unit };
        return results[row.id][group];
      }

      // 计算行
      const p = parseFormula(row.formula);
      if (p.error) {
        results[row.id][group] = { ok: false, error: { message: p.error.message, kind: 'parse', span: [p.error.start, p.error.end] } };
        return results[row.id][group];
      }
      const ctx = {
        refToId: (code) => refMap[code] || null,
        resultOf: (id) => {
          if (visiting.has(id) && inCycle.has(id)) {
            return { error: { message: '循环引用' } };
          }
          return evalRow(byId[id], group, visiting);
        },
      };
      try {
        const r = evalAst(p.ast, ctx);
        if (!isFinite(r.value)) {
          results[row.id][group] = { ok: false, error: { message: '计算结果不是有限数值(可能除以了 0)', kind: 'nonfinite' } };
        } else {
          const canon = canonicalizeUnit(r.unit);
          const value = canon.scale === r.unit.scale ? r.value : (r.value * r.unit.scale) / canon.scale;
          results[row.id][group] = { ok: true, value, unit: canon, ast: p.ast };
        }
      } catch (e) {
        results[row.id][group] = {
          ok: false,
          error: { message: e.message, kind: 'eval', span: e.start !== undefined ? [e.start, e.end] : null },
        };
      }
      return results[row.id][group];
    }

    for (const group of model.groups) {
      for (const row of rows) evalRow(row, group, new Set());
    }

    // 直接依赖 / 反向依赖
    const deps = {}, dependents = {};
    rows.forEach((r) => { deps[r.id] = []; dependents[r.id] = []; });
    rows.forEach((r) => {
      const p = parseFormula(r.formula);
      if (!p.ast) return;
      for (const code of new Set(collectRefs(p.ast))) {
        const targetId = refMap[code];
        if (targetId && deps[r.id].indexOf(targetId) < 0) {
          deps[r.id].push(targetId);
          dependents[targetId].push(r.id);
        }
      }
    });

    return { results, cycles, inCycle, deps, dependents, refMap };
  }

  // 传递闭包:某行变化影响的所有下游(含自身)
  function impactClosure(ids, dependents) {
    const out = new Set();
    const queue = [...ids];
    while (queue.length) {
      const id = queue.shift();
      if (out.has(id)) continue;
      out.add(id);
      for (const d of dependents[id] || []) if (!out.has(d)) queue.push(d);
    }
    return out;
  }

  // 上游引用路径(用于引用关系面板)
  function upstreamPaths(rowId, deps, byId) {
    const paths = [];
    (function dfs(id, trail) {
      const ups = deps[id] || [];
      if (!ups.length) { paths.push(trail); return; }
      for (const u of ups) dfs(u, trail.concat(byId[u] ? byId[u].code : u));
    })(rowId, [byId[rowId].code]);
    return paths;
  }

  /* ---------------- 历史快照 ---------------- */

  function History(initialModel, cap) {
    this.past = [];
    this.future = [];
    this.cap = cap || 100;
    this.pending = null;
  }
  // 聚焦输入框时先存"编辑前"快照;未实际改动则在 finishEdit 时丢弃。
  // 若上一次编辑尚未闭合(焦点直接转移),先把它落账,避免快照被嵌套覆盖。
  History.prototype.beginEdit = function (model, label) {
    if (this.pending) {
      if (this.pending.dirty) {
        this.past.push(this.pending);
        if (this.past.length > this.cap) this.past.shift();
        this.future = [];
      }
      this.pending = null;
    }
    this.pending = { snapshot: deepClone(model), label, dirty: false };
  };
  History.prototype.markDirty = function () {
    if (this.pending) this.pending.dirty = true;
  };
  History.prototype.finishEdit = function () {
    if (!this.pending) return;
    if (this.pending.dirty) {
      this.past.push(this.pending);
      if (this.past.length > this.cap) this.past.shift();
      this.future = [];
    }
    this.pending = null;
  };
  History.prototype.commit = function (model, label) {
    this.pending = null;
    this.past.push({ snapshot: deepClone(model), label });
    if (this.past.length > this.cap) this.past.shift();
    this.future = [];
  };
  History.prototype.undo = function (currentModel) {
    this.pending = null;
    if (!this.past.length) return null;
    this.future.push({ snapshot: deepClone(currentModel), label: '重做' });
    const item = this.past.pop();
    return { model: item.snapshot, label: item.label };
  };
  History.prototype.redo = function (currentModel) {
    this.pending = null;
    if (!this.future.length) return null;
    this.past.push({ snapshot: deepClone(currentModel), label: '撤销' });
    const item = this.future.pop();
    return { model: item.snapshot, label: item.label };
  };

  /* ---------------- 模型 / 序列化 ---------------- */

  function nextCode(rows) {
    const used = new Set(rows.map((r) => /^C(\d+)$/.test(r.code) ? parseInt(r.code.slice(1), 10) : 0));
    let n = 1;
    while (used.has(n)) n++;
    return 'C' + n;
  }

  function makeRow(type, name, formula, a, b) {
    return {
      id: uid(),
      code: '', // 由 model 创建时分配
      name,
      type, // 'base' | 'computed'
      formula,
      groups: { A: { value: a ? a[0] : '', unit: a ? a[1] : '' }, B: { value: b ? b[0] : '', unit: b ? b[1] : '' } },
    };
  }

  function validateModel(data) {
    const problems = [];
    if (!data || typeof data !== 'object') return { ok: false, problems: ['文件内容不是 JSON 对象'] };
    if (!Array.isArray(data.rows)) return { ok: false, problems: ['缺少 rows 数组'] };
    const codes = new Set();
    data.rows.forEach((r, idx) => {
      const where = '第 ' + (idx + 1) + ' 行';
      if (!r.id) problems.push(where + ':缺少 id,已自动补全');
      if (!r.code) problems.push(where + ':缺少代号,已自动补全');
      else if (codes.has(r.code)) problems.push(where + ':代号 ' + r.code + ' 重复,已重新分配');
      codes.add(r.code);
      if (r.type !== 'base' && r.type !== 'computed') problems.push(where + ':类型非法,按计算行处理');
      if (typeof r.formula !== 'string') problems.push(where + ':公式缺失');
      ['A', 'B'].forEach((g) => {
        if (!r.groups || !r.groups[g]) problems.push(where + ':缺少 ' + g + ' 组数据,已补空');
      });
    });
    return { ok: true, problems };
  }

  function repairModel(data) {
    const model = {
      groups: Array.isArray(data.groups) && data.groups.length ? data.groups : ['A', 'B'],
      groupNames: data.groupNames || { A: '样品组 A', B: '样品组 B' },
      rows: [],
    };
    const usedCodes = new Set();
    data.rows.forEach((r) => {
      let code = r.code;
      if (!code || usedCodes.has(code)) code = nextCode(model.rows.map((x) => ({ code: x.code })));
      usedCodes.add(code);
      const row = {
        id: r.id || uid(),
        code,
        name: String(r.name || ''),
        type: r.type === 'base' ? 'base' : 'computed',
        formula: String(r.formula || ''),
        groups: {
          A: { value: r.groups && r.groups.A ? r.groups.A.value : '', unit: r.groups && r.groups.A ? r.groups.A.unit || '' : '' },
          B: { value: r.groups && r.groups.B ? r.groups.B.value : '', unit: r.groups && r.groups.B ? r.groups.B.unit || '' : '' },
        },
      };
      model.rows.push(row);
    });
    return model;
  }

  function serialize(model) {
    return JSON.stringify({
      app: 'lab-sheet',
      version: 1,
      savedAt: new Date().toISOString(),
      model,
    }, null, 2);
  }

  /* ---------------- 示例数据(克/毫克混用) ---------------- */

  function sampleModel() {
    const defs = [
      ['base', '称样量 m', '0', ['12.5', 'g'], ['2500', 'mg']],
      ['base', '定容体积 V', '0', ['250', 'mL'], ['0.5', 'L']],
      ['computed', '质量浓度 ρ', 'C1/C2', null, null],
      ['base', '移取体积 V1', '0', ['10', 'mL'], ['5', 'mL']],
      ['base', '稀释定容体积 V2', '0', ['100', 'mL'], ['50', 'mL']],
      ['computed', '稀释倍数 D', 'C5/C4', null, null],
      ['computed', '稀释后浓度 ρ2', 'C3*C4/C5', null, null],
      ['base', '目标配制体积 V3', '0', ['500', 'mL'], ['200', 'mL']],
      ['base', '目标浓度 c*', '0', ['2', 'g/L'], ['4', 'mg/mL']],
      ['computed', '需取原液体积 V0', 'C9*C8/C3', null, null],
    ];
    const rows = defs.map((d) => makeRow(d[0], d[1], d[2], d[3], d[4]));
    rows.forEach((r, i) => (r.code = 'C' + (i + 1)));
    return { groups: ['A', 'B'], groupNames: { A: '样品组 A(克单位为主)', B: '样品组 B(毫克单位为主)' }, rows };
  }

  const api = {
    uid, deepClone, dimsEqual, fmtNum, dimsText,
    parseUnit, convertValue, normalizeUnitText,
    tokenize, parseFormula, collectRefs, evalAst,
    detectCycles, computeAll, impactClosure, upstreamPaths, buildRefMap,
    History, nextCode, makeRow, sampleModel,
    serialize, validateModel, repairModel, FUNCTIONS, ATOMIC_UNITS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LabCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
