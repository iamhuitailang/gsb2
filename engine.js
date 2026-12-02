/*!
 * 卡扣核对台 · 领域引擎（纯逻辑，无 DOM 依赖）
 * 可在浏览器以经典脚本 <script src="engine.js"> 加载为 window.RackEngine，
 * 也可在 Node 中 require('../engine.js') 供测试使用。
 *
 * 领域模型：
 *  - 架体 rack 上有若干「空位 bay」，每个空位含两个相邻「槽口 socket」，
 *    槽口规定了所需口色(c)与口向(d: 'L'=← / 'R'=→)，以及两槽间距 spanMm。
 *  - 每片零件 part 有两个「口 port」（自然/正面方向下的左右顺序）、口距 spanMm、
 *    口色与口向，以及是否可翻面 flippable。
 *  - 翻面(orientation='flipped') 的抽象变换：左右两口互换落位，每个口的朝向反向，
 *    颜色随口走——对应实物翻面/镜像后卡扣方向反转的核对语义。
 *  - 一次「装到某空位」必须两口同时满足：颜色一致、方向一致、口距==槽距。
 *  - 全局排布是一个 CSP：每片零件选一个空位与朝向，空位与零件均一一占用，
 *    钉住(pinned)的装配是不可挪动的硬约束。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.RackEngine = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  /* ---------------- 词典 ---------------- */

  const PORT_COLORS = {
    red:    { key: 'red',    name: '朱红', hex: '#dc2626' },
    blue:   { key: 'blue',   name: '靛蓝', hex: '#2563eb' },
    green:  { key: 'green',  name: '松绿', hex: '#15803d' },
    yellow: { key: 'yellow', name: '明黄', hex: '#ca8a04' },
    purple: { key: 'purple', name: '紫萝', hex: '#7c3aed' },
    cyan:   { key: 'cyan',   name: '青碧', hex: '#0e7490' },
  };

  const DIRS = {
    L: { key: 'L', glyph: '←', name: '朝左' },
    R: { key: 'R', glyph: '→', name: '朝右' },
  };

  const ORIENTATIONS = {
    normal:  { key: 'normal',  name: '正面', short: '正推', desc: '眼前方向，正着推入' },
    flipped: { key: 'flipped', name: '翻面', short: '翻面', desc: '把零件翻面（镜像）后核对' },
  };

  const PX_PER_MM = 3; // 示意图比例：1mm = 3px

  const colorName = (c) => (PORT_COLORS[c] ? PORT_COLORS[c].name : c);
  const colorHex = (c) => (PORT_COLORS[c] ? PORT_COLORS[c].hex : '#78716c');
  const dirGlyph = (d) => (DIRS[d] ? DIRS[d].glyph : d);
  const dirName = (d) => (DIRS[d] ? DIRS[d].name : d);
  const revDir = (d) => (d === 'R' ? 'L' : 'R');
  const oriName = (o) => (ORIENTATIONS[o] ? ORIENTATIONS[o].name : o);

  function portText(p) {
    return `${colorName(p.c)}${dirGlyph(p.d)}`;
  }

  /* ---------------- 内置数据集 ---------------- */

  /**
   * 经典三件套（题目第 5 条的固定剧本）：
   *  甲：正面两口 = 朱红→ / 靛蓝←，口距 40，可翻面；
   *      正面正好配 1 号位(S1)；翻面后有效口对 = 靛蓝→ / 朱红←，正好配 2 号位(S2)。
   *  乙：口对 = 靛蓝→ / 朱红←，口距 40，不可翻面 —— 只能去 2 号位。
   *  丙：口对 = 朱红→ / 紫萝→，口距 52，不可翻面 —— 只能去 3 号位（宽槽）。
   *
   * 刻意保留的错配样本（供第 2 条逐口诊断）：
   *  - 甲·正面 → 3 号位：第一口(朱红→)与 3 号左槽完全一致（接住）；
   *    第二口落点比右槽短 12mm（口距40 vs 槽距52），且颜色(靛蓝/紫萝)、方向(←/→)都不符。
   *  - 丙·正面 → 1 号位：第一口(朱红→)接住；第二口超距 12mm，颜色/方向也不符。
   */
  const CLASSIC = {
    id: 'classic',
    name: '经典三件套',
    tagline: '三空位 · 三甲乙丙 · 题目内置剧本',
    pxPerMm: PX_PER_MM,
    bays: [
      {
        id: 'b1', label: '1', name: '1号空位', x: 120, spanMm: 40,
        sockets: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        spec: '左槽要「朱红→」，右槽要「靛蓝←」，槽距 40mm',
      },
      {
        id: 'b2', label: '2', name: '2号空位', x: 400, spanMm: 40,
        sockets: [ { c: 'blue', d: 'R' }, { c: 'red', d: 'L' } ],
        spec: '左槽要「靛蓝→」，右槽要「朱红←」，槽距 40mm（与1号互为翻面镜像）',
      },
      {
        id: 'b3', label: '3', name: '3号空位', x: 680, spanMm: 52,
        sockets: [ { c: 'red', d: 'R' }, { c: 'purple', d: 'R' } ],
        spec: '左槽要「朱红→」，右槽要「紫萝→」，槽距 52mm（宽距）',
      },
    ],
    parts: [
      {
        id: 'A', name: '甲', body: '#d97706', bodyDark: '#92400e',
        spanMm: 40, flippable: true,
        ports: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        blurb: '朱红→ / 靛蓝← 内扣口对；可翻面，翻面后口对变成 靛蓝→ / 朱红←',
      },
      {
        id: 'B', name: '乙', body: '#0f766e', bodyDark: '#134e4a',
        spanMm: 40, flippable: false,
        ports: [ { c: 'blue', d: 'R' }, { c: 'red', d: 'L' } ],
        blurb: '靛蓝→ / 朱红←；不可翻面，只能正着推到 2 号空位',
      },
      {
        id: 'C', name: '丙', body: '#7c3aed', bodyDark: '#5b21b6',
        spanMm: 52, flippable: false,
        ports: [ { c: 'red', d: 'R' }, { c: 'purple', d: 'R' } ],
        blurb: '朱红→ / 紫萝→ 同向宽口对，口距 52mm；不可翻面，只能去 3 号空位',
      },
    ],
    demos: [
      { partId: 'A', bayId: 'b3', orientation: 'normal',
        title: '甲 正面 → 3号：第一口接住，第二口短 12mm' },
      { partId: 'C', bayId: 'b1', orientation: 'normal',
        title: '丙 正面 → 1号：第一口接住，第二口超距 12mm' },
      { partId: 'A', bayId: 'b2', orientation: 'normal',
        title: '甲 正面 → 2号：两口颜色顺序不对，翻面试试' },
    ],
  };

  /**
   * 双解交换架（第 4 条多摆法 / 钉住不挪动 / 建议切换）：
   *  1、2 号空位槽口规格完全相同（长得差不多），丁、戊两片口对完全相同；
   *  己唯一去 3 号（48mm 绿/黄），庚唯一去 4 号（52mm 紫/青）。
   *  因而完整摆法恰有 2 种：丁戊在 1/2 互换。钉住丁@1 后只剩 丁1戊2 一种，
   *  建议切换时钉住的丁始终不动。
   */
  const SWAP = {
    id: 'swap',
    name: '双解交换架',
    tagline: '四空位 · 四零件 · 两种完整摆法',
    pxPerMm: PX_PER_MM,
    bays: [
      { id: 'm1', label: '1', name: '1号空位', x: 96, spanMm: 40,
        sockets: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        spec: '朱红→ / 靛蓝←，槽距 40mm（与2号同规格）' },
      { id: 'm2', label: '2', name: '2号空位', x: 330, spanMm: 40,
        sockets: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        spec: '朱红→ / 靛蓝←，槽距 40mm（与1号同规格）' },
      { id: 'm3', label: '3', name: '3号空位', x: 560, spanMm: 48,
        sockets: [ { c: 'green', d: 'R' }, { c: 'yellow', d: 'L' } ],
        spec: '松绿→ / 明黄←，槽距 48mm' },
      { id: 'm4', label: '4', name: '4号空位', x: 792, spanMm: 52,
        sockets: [ { c: 'purple', d: 'R' }, { c: 'cyan', d: 'L' } ],
        spec: '紫萝→ / 青碧←，槽距 52mm' },
    ],
    parts: [
      { id: 'D', name: '丁', body: '#0284c7', bodyDark: '#075985',
        spanMm: 40, flippable: true,
        ports: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        blurb: '与戊同款口对；可翻面（本架翻面无新增位）' },
      { id: 'E', name: '戊', body: '#e11d48', bodyDark: '#9f1239',
        spanMm: 40, flippable: false,
        ports: [ { c: 'red', d: 'R' }, { c: 'blue', d: 'L' } ],
        blurb: '与丁同款口对；不可翻面，1/2 号都能去' },
      { id: 'F', name: '己', body: '#15803d', bodyDark: '#14532d',
        spanMm: 48, flippable: false,
        ports: [ { c: 'green', d: 'R' }, { c: 'yellow', d: 'L' } ],
        blurb: '松绿→ / 明黄←，口距 48mm；只能去 3 号' },
      { id: 'G', name: '庚', body: '#7c3aed', bodyDark: '#5b21b6',
        spanMm: 52, flippable: false,
        ports: [ { c: 'purple', d: 'R' }, { c: 'cyan', d: 'L' } ],
        blurb: '紫萝→ / 青碧←，口距 52mm；只能去 4 号' },
    ],
    demos: [
      { partId: 'D', bayId: 'm1', orientation: 'normal', title: '丁 → 1号：可装（与戊互换的另一半）' },
      { partId: 'F', bayId: 'm3', orientation: 'normal', title: '己 → 3号：唯一去向' },
    ],
  };

  const DATASETS = { classic: CLASSIC, swap: SWAP };

  function getDataset(id) {
    return DATASETS[id] || CLASSIC;
  }
  function getPart(ds, partId) {
    return ds.parts.find((p) => p.id === partId) || null;
  }
  function getBay(ds, bayId) {
    return ds.bays.find((b) => b.id === bayId) || null;
  }

  /* ---------------- 方向变换与单候选核对 ---------------- */

  /**
   * 取某零件在指定朝向下，按「左槽→右槽」顺序对齐的有效口对。
   * normal：原顺序；flipped：左右互换且每口朝向反向。
   */
  function effectivePorts(part, orientation) {
    const ori = orientation || 'normal';
    if (ori === 'normal') return part.ports.map((p) => ({ c: p.c, d: p.d }));
    if (ori === 'flipped') {
      if (!part.flippable) return null;
      return [
        { c: part.ports[1].c, d: revDir(part.ports[1].d) },
        { c: part.ports[0].c, d: revDir(part.ports[0].d) },
      ];
    }
    return null;
  }

  /**
   * 核对一个候选 (part, bay, orientation)，返回逐口明细与结论。
   * 几何约定：第 0 口锚定左槽 x；第 1 口的理论落点 = 左槽 x + 零件口距*pxPerMm，
   * 右槽实际位置 = 左槽 x + 槽距*pxPerMm；间距差 deltaMm = 零件口距 - 槽距。
   */
  function evaluatePlacement(ds, partId, bayId, orientation) {
    const part = getPart(ds, partId);
    const bay = getBay(ds, bayId);
    const ori = orientation || 'normal';
    const base = {
      ok: false, partId, bayId, orientation: ori,
      partName: part ? part.name : partId,
      bayName: bay ? bay.name : bayId,
    };
    if (!part || !bay) return Object.assign(base, { errors: ['零件或空位不存在'] });

    if (ori === 'flipped' && !part.flippable) {
      return Object.assign(base, {
        orientationAllowed: false,
        errors: [`${part.name} 不可翻面，只能按正面核对`],
        portChecks: [],
        spacing: { partSpanMm: part.spanMm, baySpanMm: bay.spanMm, deltaMm: part.spanMm - bay.spanMm },
      });
    }

    const eff = effectivePorts(part, ori);
    const px = ds.pxPerMm || PX_PER_MM;
    const spacing = {
      partSpanMm: part.spanMm,
      baySpanMm: bay.spanMm,
      deltaMm: part.spanMm - bay.spanMm,
    };

    const portChecks = bay.sockets.map((sock, i) => {
      const pp = eff[i];
      const colorOk = pp.c === sock.c;
      const dirOk = pp.d === sock.d;
      const landingX = bay.x + i * part.spanMm * px;   // 零件第 i 口的理论落点
      const socketX = bay.x + i * bay.spanMm * px;     // 架上第 i 槽的实际位置
      return {
        index: i,
        slotRole: i === 0 ? '第一口 · 左槽' : '第二口 · 右槽',
        partPort: pp,
        socket: { c: sock.c, d: sock.d },
        colorOk, dirOk,
        specOk: colorOk && dirOk,
        landingX, socketX,
        deltaPx: landingX - socketX,
      };
    });

    const spacingOk = spacing.deltaMm === 0;
    const portsSpecOk = portChecks.every((c) => c.specOk);
    const ok = portsSpecOk && spacingOk;

    const ev = Object.assign(base, {
      orientationAllowed: true,
      effectivePorts: eff,
      portChecks,
      spacing,
      spacingOk,
      ok,
      firstCaught: portChecks[0] ? portChecks[0].specOk : false,
      secondAligned: portChecks[1] ? portChecks[1].specOk && spacingOk : false,
      issues: buildIssues(portChecks, spacing, part, bay, ori),
      narrative: buildNarrative({ part, bay, ori, portChecks, spacing, ok }),
    });
    return ev;
  }

  function buildIssues(checks, spacing, part, bay, ori) {
    const issues = [];
    if (ori === 'flipped') {
      // 翻面是合法变换，不记 issue
    }
    checks.forEach((c) => {
      const where = c.index === 0 ? '第一口' : '第二口';
      if (!c.colorOk) {
        issues.push({
          code: 'color', portIndex: c.index, level: 'error',
          text: `${where}颜色不符：零件口是「${portText(c.partPort)}」，${bay.name}对应槽要求「${portText(c.socket)}」`,
        });
      }
      if (!c.dirOk) {
        issues.push({
          code: 'direction', portIndex: c.index, level: 'error',
          text: `${where}方向相反：零件口向 ${dirGlyph(c.partPort.d)}（${dirName(c.partPort.d)}），槽口要求 ${dirGlyph(c.socket.d)}（${dirName(c.socket.d)}），差 180°`,
        });
      }
    });
    if (spacing.deltaMm !== 0) {
      const d = spacing.deltaMm;
      issues.push({
        code: 'spacing', portIndex: 1, level: 'error',
        text: `两口间距对不上：${part.name} 口距 ${spacing.partSpanMm}mm，${bay.name} 两槽间距 ${spacing.baySpanMm}mm，相差 ${Math.abs(d)}mm；` +
          (d > 0 ? '第二口理论落点偏右（超出第二槽）' : '第二口理论落点偏左（够不到第二槽）'),
      });
    }
    return issues;
  }

  function buildNarrative(ctx) {
    const { part, bay, ori, portChecks, spacing, ok } = ctx;
    const oriTxt = ori === 'flipped' ? '翻面后' : '正面';
    if (ok) {
      return [
        `✅ ${part.name} ${oriTxt}的两口与 ${bay.name} 两处槽位完全配对：口色、口向一致，口距 ${spacing.partSpanMm}mm ＝ 槽距 ${spacing.baySpanMm}mm。`,
        `可以${ori === 'flipped' ? '翻面后卡入' : '正着推入卡入'}。`,
      ];
    }
    const lines = [];
    const c0 = portChecks[0];
    const c1 = portChecks[1];
    if (c0 && c0.specOk) {
      lines.push(`第一处已接住：${part.name} 的${c0.index === 0 ? '左' : '第一'}口「${portText(c0.partPort)}」与 ${bay.name} 第一槽「${portText(c0.socket)}」颜色、方向都一致，定位成功。`);
    } else if (c0) {
      lines.push(`第一处就没接住：第一口「${portText(c0.partPort)}」对不上第一槽「${portText(c0.socket)}」（${[!c0.colorOk ? '颜色' : null, !c0.dirOk ? '方向' : null].filter(Boolean).join('与')}不符）。`);
    }
    if (c1 && (!c1.specOk || spacing.deltaMm !== 0)) {
      const diffs = [];
      if (spacing.deltaMm !== 0) diffs.push(`间距差 ${Math.abs(spacing.deltaMm)}mm`);
      if (!c1.colorOk) diffs.push(`口色 ${colorName(c1.partPort.c)}≠${colorName(c1.socket.c)}`);
      if (!c1.dirOk) diffs.push(`口向 ${dirGlyph(c1.partPort.d)}≠${dirGlyph(c1.socket.d)}`);
      lines.push(`第二处没对上：${diffs.join('；')}。`);
    }
    lines.push(`核对结论：${part.name} 以${oriTxt}无法同时落进 ${bay.name} 的相邻两槽。`);
    return lines;
  }

  /** 某零件在某空位上所有可用朝向的核对结果（仅 ok 的候选） */
  function fittingOrientations(ds, partId, bayId) {
    const part = getPart(ds, partId);
    const out = [];
    if (!part) return out;
    const oris = part.flippable ? ['normal', 'flipped'] : ['normal'];
    oris.forEach((o) => {
      const ev = evaluatePlacement(ds, partId, bayId, o);
      if (ev.ok) out.push({ orientation: o, evaluation: ev });
    });
    return out;
  }

  /**
   * 某零件在当前朝向下能装的空位；以及翻面后能装的空位（含新增标记）。
   * 返回 { normal: [{bayId, evaluation}], flipped: [...], flippedNewBayIds: [...] }
   */
  function candidateMap(ds, partId) {
    const normal = [];
    const flipped = [];
    ds.bays.forEach((bay) => {
      const en = evaluatePlacement(ds, partId, bay.id, 'normal');
      if (en.ok) normal.push({ bayId: bay.id, orientation: 'normal', evaluation: en });
      const part = getPart(ds, partId);
      if (part.flippable) {
        const ef = evaluatePlacement(ds, partId, bay.id, 'flipped');
        if (ef.ok) flipped.push({ bayId: bay.id, orientation: 'flipped', evaluation: ef });
      }
    });
    const normalBayIds = new Set(normal.map((c) => c.bayId));
    const flippedNewBayIds = flipped.map((c) => c.bayId).filter((id) => !normalBayIds.has(id));
    return { normal, flipped, flippedNewBayIds };
  }

  /** 零件的全部合法落位域（跨空位/朝向），供求解与解释使用 */
  function partDomain(ds, partId) {
    const out = [];
    ds.bays.forEach((bay) => {
      fittingOrientations(ds, partId, bay.id).forEach((f) => {
        out.push({ bayId: bay.id, orientation: f.orientation });
      });
    });
    return out;
  }

  /* ---------------- 全局排布求解（CSP 枚举） ---------------- */

  /**
   * 枚举满足硬约束的完整摆法。
   * @param {object} ds 数据集
   * @param {Object<string,{partId:string,orientation:string}>} fixed 固定的 空位->装配（钉住/当前已装/试装假设）
   * @param {object} opts { limit?:number }
   * @returns {{solutions: Array<Object>, truncated:boolean, fixedError:object|null}}
   *   solution 为 { [bayId]: {partId, orientation} }（每个空位一条，未用空位为 null）
   */
  function enumerateSolutions(ds, fixed, opts) {
    const limit = (opts && opts.limit) || 128;
    const fixedMap = {};
    const usedParts = new Set();
    let fixedError = null;

    Object.entries(fixed || {}).forEach(([bayId, f]) => {
      const bay = getBay(ds, bayId);
      if (!bay) { fixedError = { code: 'unknown-bay', bayId }; return; }
      if (!f || !getPart(ds, f.partId)) { fixedError = { code: 'unknown-part', bayId }; return; }
      const ev = evaluatePlacement(ds, f.partId, bayId, f.orientation || 'normal');
      if (!ev.ok) {
        fixedError = { code: 'fixed-invalid', bayId, partId: f.partId, orientation: f.orientation, issues: ev.issues };
        return;
      }
      if (fixedMap[bayId]) return;
      fixedMap[bayId] = { partId: f.partId, orientation: f.orientation || 'normal' };
      if (usedParts.has(f.partId)) {
        fixedError = { code: 'duplicate-part', partId: f.partId };
      }
      usedParts.add(f.partId);
    });
    if (fixedError) return { solutions: [], truncated: false, fixedError };

    const solutions = [];
    const assignments = {};
    Object.entries(fixedMap).forEach(([b, f]) => { assignments[b] = f; });

    const bayIds = ds.bays.map((b) => b.id);

    function valuesFor(bayId, used) {
      const vals = [];
      ds.parts.forEach((p) => {
        if (used.has(p.id)) return;
        const oris = p.flippable ? ['normal', 'flipped'] : ['normal'];
        oris.forEach((o) => {
          if (evaluatePlacement(ds, p.id, bayId, o).ok) {
            vals.push({ partId: p.id, orientation: o });
          }
        });
      });
      return vals;
    }

    function backtrack(remainingBays, used) {
      if (solutions.length >= limit) return;
      if (remainingBays.length === 0) {
        const snap = {};
        bayIds.forEach((b) => { snap[b] = assignments[b] ? { ...assignments[b] } : null; });
        solutions.push(snap);
        return;
      }
      // MRV：优先选可选值最少的空位
      let bestBay = null;
      let bestVals = null;
      for (const bid of remainingBays) {
        const vals = valuesFor(bid, used);
        if (!bestVals || vals.length < bestVals.length) {
          bestBay = bid;
          bestVals = vals;
          if (vals.length === 0) break;
        }
      }
      if (!bestVals || bestVals.length === 0) return; // 死路
      const nextRemaining = remainingBays.filter((id) => id !== bestBay);
      for (const v of bestVals) {
        assignments[bestBay] = v;
        used.add(v.partId);
        backtrack(nextRemaining, used);
        used.delete(v.partId);
        delete assignments[bestBay];
        if (solutions.length >= limit) return;
      }
    }

    const freeBays = bayIds.filter((id) => !(id in fixedMap));
    backtrack(freeBays, usedParts);
    return { solutions, truncated: solutions.length >= limit, fixedError: null };
  }

  /** 比较两个摆法（空位->零件/朝向）是否同构（忽略 pinned 元数据） */
  function solutionSignature(sol) {
    return Object.keys(sol || {}).sort().map((b) => {
      const a = sol[b];
      return `${b}:${a ? a.partId + '@' + (a.orientation || 'normal') : '-'}`;
    }).join('|');
  }

  function boardSignature(ds, assignments) {
    return ds.bays.map((b) => {
      const a = assignments ? assignments[b.id] : null;
      return `${b.id}:${a ? a.partId + '@' + (a.orientation || 'normal') : '-'}`;
    }).join('|');
  }

  function sameArrangement(ds, assignments, solution) {
    return ds.bays.every((b) => {
      const a = assignments && assignments[b.id];
      const s = solution ? solution[b.id] : null;
      const ap = a ? a.partId : null;
      const sp = s ? s.partId : null;
      const ao = a ? (a.orientation || 'normal') : null;
      const so = s ? (s.orientation || 'normal') : null;
      return ap === sp && ao === so;
    });
  }

  /* ---------------- 堵路解释 ---------------- */

  /**
   * 在给定硬约束下做死锁归因。
   * @param fixed {bayId:{partId,orientation}}
   * @param occupantKind 可选：(bayId)=>'trial'|'pin'|'placed' 说明占用来源
   * @returns {{feasible:boolean, solutions, strands:Array, lines:string[]}}
   */
  function explainConstraints(ds, fixed, occupantKind) {
    const res = enumerateSolutions(ds, fixed, { limit: 64 });
    if (res.fixedError) {
      return { feasible: false, solutions: [], strands: [], lines: [`约束本身不合法：${JSON.stringify(res.fixedError)}`] };
    }
    if (res.solutions.length > 0) {
      return { feasible: true, solutions: res.solutions, truncated: res.truncated, strands: [], lines: [] };
    }

    const occupiedBays = new Set(Object.keys(fixed || {}));
    const usedParts = new Set(Object.values(fixed || {}).map((f) => f.partId));
    const strands = [];
    const lines = [];

    ds.parts.forEach((p) => {
      if (usedParts.has(p.id)) return; // 已被硬约束固定的零件不再作为“待去处”
      const allDomain = partDomain(ds, p.id);
      const freeDomain = allDomain.filter((d) => !occupiedBays.has(d.bayId));
      if (freeDomain.length > 0) return; // 还有去处
      const blockers = allDomain.map((d) => {
        const f = fixed[d.bayId];
        const kind = occupantKind ? occupantKind(d.bayId) : (f ? 'fixed' : 'free');
        const ownerPart = f ? getPart(ds, f.partId) : null;
        return {
          bayId: d.bayId,
          bayName: getBay(ds, d.bayId).name,
          orientation: d.orientation,
          orientationName: oriName(d.orientation),
          occupantPartId: f ? f.partId : null,
          occupantName: ownerPart ? ownerPart.name : null,
          kind,
          pinned: kind === 'pin',
        };
      });
      strands.push({ partId: p.id, partName: p.name, flippable: p.flippable, domain: allDomain, blockers });
    });

    lines.push('现有硬约束下找不到能让每片零件都落位的完整摆法。');
    strands.forEach((st) => {
      const opts = st.domain.map((d) => `${getBay(ds, d.bayId).name}（${oriName(d.orientation)}）`).join('、');
      lines.push(`· ${st.partName} 的合法位置只有 ${opts}；`);
      st.blockers.forEach((bk) => {
        const src = bk.kind === 'pin'
          ? `已被手工钉住的「${bk.occupantName}」占用（钉住约束不可自动挪动）`
          : bk.kind === 'trial'
            ? `已被本次试装选择的「${bk.occupantName}」占用`
            : bk.kind === 'placed'
              ? `已被当前已装好的「${bk.occupantName}」占用`
              : '已被固定约束占用';
        lines.push(`  - ${bk.bayName}正是它的去向，而该位${src}。`);
      });
      if (st.blockers.length === 1 && st.blockers[0].pinned) {
        lines.push(`  → 挡住结果的手工限制：📌 ${st.blockers[0].occupantName} 被钉在 ${st.blockers[0].bayName}（${st.blockers[0].orientationName}装入）。`);
      }
      lines.push(`  → 因此「${st.partName}」在当前约束下没有任何空位可去（无处可装）。`);
    });

    return { feasible: false, solutions: [], strands, lines };
  }

  /**
   * 试装分析：把当前板上所有已装零件（含钉）与候选选择一起作为约束，
   * 判断候选是否会把其余零件的去路堵死。
   * @param assignments 状态中的 board：{bayId: null|{partId,orientation,pinned}}
   * @param candidate {partId,bayId,orientation}
   */
  function analyzeTrial(ds, assignments, candidate) {
    const fixed = {};
    const kindOf = {};
    Object.entries(assignments || {}).forEach(([bayId, a]) => {
      if (!a) return;
      // 若候选与某条已装记录是同一片零件，以候选为准并移除旧约束
      if (candidate && a.partId === candidate.partId && bayId !== candidate.bayId) return;
      fixed[bayId] = { partId: a.partId, orientation: a.orientation || 'normal' };
      kindOf[bayId] = a.pinned ? 'pin' : 'placed';
    });
    const candOri = candidate.orientation || 'normal';
    const existingAtTarget = assignments ? assignments[candidate.bayId] : null;
    const sameAsExisting = !!(existingAtTarget &&
      existingAtTarget.partId === candidate.partId &&
      (existingAtTarget.orientation || 'normal') === candOri);
    fixed[candidate.bayId] = { partId: candidate.partId, orientation: candOri };
    // 候选与板上同一条装配完全相同时（例如查看已钉零件的自检），保留其 pin/placed 来源
    kindOf[candidate.bayId] = sameAsExisting
      ? (existingAtTarget.pinned ? 'pin' : 'placed')
      : 'trial';

    const ev = evaluatePlacement(ds, candidate.partId, candidate.bayId, candOri);
    const report = explainConstraints(ds, fixed, (bayId) => kindOf[bayId] || 'fixed');

    // 为候选零件寻找一个“能走通”的替代落位（供 UI 一键改试）
    let feasibleAlternative = null;
    if (!report.feasible) {
      const map = candidateMap(ds, candidate.partId);
      const all = map.normal.concat(map.flipped);
      for (const c of all) {
        if (c.bayId === candidate.bayId && c.orientation === candOri) continue;
        const trial2 = analyzeTrial(ds, assignments, {
          partId: candidate.partId, bayId: c.bayId, orientation: c.orientation,
        });
        if (trial2.feasible) { feasibleAlternative = { bayId: c.bayId, orientation: c.orientation }; break; }
      }
    }

    // 可行时，给出剩余零件的一条完整去向链
    let chain = [];
    if (report.feasible && report.solutions.length) {
      const sol = report.solutions[0];
      chain = ds.bays.map((b) => {
        const a = sol[b.id];
        return a ? { bayId: b.id, bayName: b.name, partId: a.partId, partName: getPart(ds, a.partId).name, orientation: a.orientation } : null;
      }).filter(Boolean);
    }

    return {
      fit: ev,
      feasible: report.feasible,
      solutions: report.solutions,
      truncated: report.truncated,
      strands: report.strands,
      lines: report.lines,
      chain,
      feasibleAlternative,
    };
  }

  /**
   * 钉住可行性：只把 pinned 的装配作为硬约束（建议方案可以挪动未钉零件）。
   * 无解时做“逐钉松开”归因，指出到底是哪一条手工限制挡住了结果。
   */
  function analyzePins(ds, assignments) {
    const pins = ds.bays
      .map((b) => ({ bayId: b.id, a: assignments ? assignments[b.id] : null }))
      .filter((x) => x.a && x.a.pinned)
      .map((x) => ({ bayId: x.bayId, partId: x.a.partId, orientation: x.a.orientation || 'normal' }));

    const fixed = {};
    pins.forEach((p) => { fixed[p.bayId] = { partId: p.partId, orientation: p.orientation }; });
    const kindOf = Object.fromEntries(pins.map((p) => [p.bayId, 'pin']));
    const report = explainConstraints(ds, fixed, (bayId) => kindOf[bayId] || 'fixed');

    let culpritPins = [];
    if (!report.feasible && pins.length > 0) {
      // leave-one-pin-out：松开某条钉后若存在完整解，则该钉是关键手工限制
      pins.forEach((pin) => {
        const relaxed = {};
        pins.forEach((p) => { if (p.bayId !== pin.bayId) relaxed[p.bayId] = { partId: p.partId, orientation: p.orientation }; });
        const r = enumerateSolutions(ds, relaxed, { limit: 1 });
        if (r.solutions.length > 0) culpritPins.push(pin);
      });
      // 若逐条松开都不能解（多条钉共同致堵），把所有直接挡路的钉都列出
      if (culpritPins.length === 0) {
        report.strands.forEach((st) => st.blockers.forEach((bk) => {
          if (bk.kind === 'pin' && !culpritPins.some((p) => p.bayId === bk.bayId)) {
            culpritPins.push(pins.find((p) => p.bayId === bk.bayId));
          }
        }));
      }
    }

    return {
      pins,
      feasible: report.feasible,
      solutions: report.solutions,
      truncated: report.truncated,
      strands: report.strands,
      lines: report.lines,
      culpritPins,
    };
  }

  /** 核对当前板上每一处已装配对（UI 装入时已保证合法，这里用于导出与状态条） */
  function auditBoard(ds, assignments) {
    const rows = [];
    ds.bays.forEach((bay) => {
      const a = assignments ? assignments[bay.id] : null;
      if (!a) {
        rows.push({ bayId: bay.id, bayName: bay.name, empty: true });
        return;
      }
      const ev = evaluatePlacement(ds, a.partId, bay.id, a.orientation || 'normal');
      rows.push({
        bayId: bay.id, bayName: bay.name, empty: false,
        partId: a.partId, partName: ev.partName,
        orientation: a.orientation || 'normal', orientationName: oriName(a.orientation || 'normal'),
        pinned: !!a.pinned,
        evaluation: ev, ok: ev.ok,
      });
    });
    const filled = rows.filter((r) => !r.empty);
    const allFit = filled.every((r) => r.ok);
    const partUsed = new Set(filled.map((r) => r.partId));
    const complete = filled.length === ds.bays.length && partUsed.size === ds.parts.length && allFit;
    return { rows, filledCount: filled.length, totalBays: ds.bays.length, complete, allFit };
  }

  /* ---------------- 导出报告 ---------------- */

  function timestamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fileStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function buildMarkdownReport(ds, assignments, opts) {
    opts = opts || {};
    const audit = auditBoard(ds, assignments);
    const pin = analyzePins(ds, assignments);
    const L = [];
    L.push(`# 卡扣核对台 · 配对复核报告`);
    L.push('');
    L.push(`- 场景：**${ds.name}**（${ds.tagline}）`);
    L.push(`- 生成时间：${timestamp()}`);
    L.push(`- 当前进度：已装 ${audit.filledCount}/${audit.totalBays} 个空位；钉住 ${pin.pins.length} 处`);
    L.push(`- 当前摆法完整性：${audit.complete ? '✅ 完整（每一处配对均通过）' : '⬜ 未完成'}`);
    L.push(`- 钉住约束下可行摆法数：${pin.feasible ? pin.solutions.length : 0}${pin.truncated ? '（达到枚举上限）' : ''}`);
    L.push('');

    L.push('## 一、每一处配对的逐口复核');
    L.push('');
    audit.rows.forEach((row) => {
      L.push(`### ${row.bayName}${row.pinned ? ' ｜ 📌 手工钉住' : ''}`);
      if (row.empty) {
        L.push(`- 状态：**空位**，尚未装入零件。`);
        L.push(`- 槽位规格：${row.bayName ? getBay(ds, row.bayId).spec : ''}`);
        L.push('');
        return;
      }
      const ev = row.evaluation;
      const part = getPart(ds, row.partId);
      L.push(`- 装入零件：**${row.partName}**（${row.partId}）｜朝向：**${row.orientationName}**${row.pinned ? '｜📌 已钉住，建议方案不会挪动' : ''}`);
      L.push(`- 零件口距 ${ev.spacing.partSpanMm}mm ｜ 槽距 ${ev.spacing.baySpanMm}mm ｜ 间距差 ${ev.spacing.deltaMm > 0 ? '+' : ''}${ev.spacing.deltaMm}mm`);
      L.push('');
      L.push('| 口位 | 零件口（颜色/方向） | 槽口要求（颜色/方向） | 颜色 | 方向 | 落位 |');
      L.push('| --- | --- | --- | --- | --- | --- |');
      ev.portChecks.forEach((c) => {
        L.push(`| ${c.slotRole} | ${colorName(c.partPort.c)} ${dirGlyph(c.partPort.d)} | ${colorName(c.socket.c)} ${dirGlyph(c.socket.d)} | ${c.colorOk ? '✅' : '❌'} | ${c.dirOk ? '✅' : '❌'} | ${c.specOk && (c.index === 0 || ev.spacingOk) ? '✅ 对上' : '❌ 未对上'} |`);
      });
      L.push('');
      if (ev.ok) {
        L.push(`- 结论：✅ 两口同时落位，配对有效。`);
      } else {
        L.push(`- 结论：❌ 配对失败，具体差异：`);
        ev.issues.forEach((i) => L.push(`  - ${i.text}`));
      }
      L.push('');
    });

    L.push('## 二、手工钉住的限制与全局求解');
    L.push('');
    if (pin.pins.length === 0) {
      L.push('- 当前没有手工钉住的零件；所有已装/未装零件都可参与方案调整。');
    } else {
      L.push('| 钉住的空位 | 零件 | 朝向 | 说明 |');
      L.push('| --- | --- | --- | --- |');
      pin.pins.forEach((p) => {
        L.push(`| ${getBay(ds, p.bayId).name} | ${getPart(ds, p.partId).name} | ${oriName(p.orientation)} | 📌 硬约束，任何建议方案不得挪动 |`);
      });
    }
    L.push('');
    if (pin.feasible) {
      L.push('### 可行摆法枚举');
      pin.solutions.forEach((sol, i) => {
        const desc = ds.bays.map((b) => {
          const a = sol[b.id];
          return a ? `${b.name}=${getPart(ds, a.partId).name}(${oriName(a.orientation)})` : `${b.name}=空`;
        }).join('；');
        L.push(`- 方案 ${i + 1}：${desc}`);
      });
    } else {
      L.push('### ⚠️ 无法完成：手工限制冲突归因');
      pin.lines.forEach((t) => L.push(t.startsWith('·') || t.startsWith('  -') || t.startsWith('  →') ? t : `- ${t}`));
      if (pin.culpritPins.length) {
        L.push('');
        L.push('**挡住结果的手工限制（可在页面上取消对应钉住后重试）：**');
        pin.culpritPins.forEach((p) => {
          L.push(`- 📌 ${getPart(ds, p.partId).name} 钉在 ${getBay(ds, p.bayId).name}（${oriName(p.orientation)}）`);
        });
      }
    }
    L.push('');

    L.push('## 三、场景原始规格（复核依据）');
    L.push('');
    L.push('### 空位 / 槽口');
    ds.bays.forEach((b) => {
      L.push(`- ${b.name}（id=${b.id}，槽距 ${b.spanMm}mm）：${b.sockets.map((s, i) => `第${i + 1}槽 ${colorName(s.c)}${dirGlyph(s.d)}`).join('，')}。${b.spec}`);
    });
    L.push('');
    L.push('### 零件');
    ds.parts.forEach((p) => {
      L.push(`- ${p.name}（id=${p.id}，口距 ${p.spanMm}mm，${p.flippable ? '可翻面' : '不可翻面'}）：${p.ports.map((pt, i) => `第${i + 1}口 ${colorName(pt.c)}${dirGlyph(pt.d)}`).join('，')}。${p.blurb || ''}`);
    });
    L.push('');
    L.push('---');
    L.push('本报告由「卡扣核对台」依据当前页面状态自动导出，所有配对结论均由同一套核对引擎计算。');
    return L.join('\n');
  }

  function buildJsonReport(ds, assignments) {
    const audit = auditBoard(ds, assignments);
    const pin = analyzePins(ds, assignments);
    return {
      tool: 'snap-rack-checker',
      exportedAt: new Date().toISOString(),
      scenario: { id: ds.id, name: ds.name, tagline: ds.tagline },
      board: assignments,
      audit: {
        complete: audit.complete,
        filledCount: audit.filledCount,
        rows: audit.rows.map((r) => r.empty ? { bayId: r.bayId, bayName: r.bayName, empty: true } : {
          bayId: r.bayId, bayName: r.bayName, partId: r.partId, partName: r.partName,
          orientation: r.orientation, pinned: r.pinned, ok: r.ok,
          spacing: r.evaluation.spacing,
          ports: r.evaluation.portChecks.map((c) => ({
            slot: c.slotRole,
            partPort: c.partPort, socket: c.socket,
            colorOk: c.colorOk, dirOk: c.dirOk, aligned: c.specOk,
            landingX: c.landingX, socketX: c.socketX, deltaPx: c.deltaPx,
          })),
          issues: r.evaluation.issues,
        }),
      },
      pinConstraints: pin.pins,
      pinFeasible: pin.feasible,
      solutionCount: pin.solutions.length,
      solutions: pin.solutions,
      culpritPins: pin.culpritPins,
    };
  }

  return {
    // 词典
    PORT_COLORS, DIRS, ORIENTATIONS, PX_PER_MM,
    colorName, colorHex, dirGlyph, dirName, revDir, oriName, portText, timestamp, fileStamp,
    // 数据
    DATASETS, CLASSIC, SWAP, getDataset, getPart, getBay,
    // 核对
    effectivePorts, evaluatePlacement, fittingOrientations, candidateMap, partDomain,
    // 求解与解释
    enumerateSolutions, explainConstraints, analyzeTrial, analyzePins, auditBoard,
    solutionSignature, boardSignature, sameArrangement,
    // 导出
    buildMarkdownReport, buildJsonReport,
  };
});
