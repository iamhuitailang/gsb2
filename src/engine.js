/**
 * 素材可用性评估引擎
 *
 * 纯函数、无 DOM 依赖：浏览器通过 <script> 挂到 window.AssetEngine，
 * Node 下通过 module.exports 引入（见 test/engine.test.cjs）。
 *
 * 核心概念：
 * - material 素材自身限制：地区 / 语言 / 生效起止日期
 * - rule 规则：deny 拦截或 allow 放行；可按地区、语言、版面版本、版面、日期限定
 * - ref 版面引用：某个版面槽位对素材的一次引用
 * - swaps 草稿替换：refId -> 新 materialId，只存在于草稿，不改动原始版面
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AssetEngine = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DAY_MS = 86400000;
  /** 距到期日小于等于该天数时给出 warning 级预警 */
  const EXPIRING_WINDOW_DAYS = 7;

  const STATUS_ORDER = { ok: 0, warning: 1, blocked: 2 };

  function daysBetween(fromIso, toIso) {
    const a = new Date(fromIso + 'T00:00:00Z').getTime();
    const b = new Date(toIso + 'T00:00:00Z').getTime();
    return Math.round((b - a) / DAY_MS);
  }

  /**
   * 判断一条规则是否适用于给定素材与上下文。
   * 规则上为 null/空数组的维度视为通配（不限制）。
   * ctx: { region, language, date, version, layoutId }
   */
  function ruleMatches(rule, materialId, ctx) {
    if (rule.materialId && rule.materialId !== materialId) return false;
    if (rule.regions && rule.regions.length && !rule.regions.includes(ctx.region)) return false;
    if (rule.languages && rule.languages.length && !rule.languages.includes(ctx.language)) return false;
    if (rule.versions && rule.versions.length && !rule.versions.includes(ctx.version)) return false;
    if (rule.layoutIds && rule.layoutIds.length && !rule.layoutIds.includes(ctx.layoutId)) return false;
    if (rule.dateStart && (!ctx.date || ctx.date < rule.dateStart)) return false;
    if (rule.dateEnd && (!ctx.date || ctx.date > rule.dateEnd)) return false;
    return true;
  }

  /**
   * 素材自身限制检查（不含规则）。
   * 返回 reason 数组：severity 为 blocked / warning。
   */
  function materialViolations(material, ctx) {
    const out = [];
    if (ctx.date) {
      if (material.dateStart && ctx.date < material.dateStart) {
        out.push({
          code: 'not-yet-valid',
          source: 'material',
          severity: 'blocked',
          message: `素材尚未生效（生效日 ${material.dateStart}）`,
        });
      }
      if (material.dateEnd && ctx.date > material.dateEnd) {
        out.push({
          code: 'expired',
          source: 'material',
          severity: 'blocked',
          message: `素材已到期（到期日 ${material.dateEnd}）`,
        });
      } else if (material.dateEnd && ctx.date <= material.dateEnd) {
        const left = daysBetween(ctx.date, material.dateEnd);
        if (left <= EXPIRING_WINDOW_DAYS) {
          out.push({
            code: 'expiring',
            source: 'material',
            severity: 'warning',
            message: `素材将于 ${left} 天后到期（${material.dateEnd}）`,
          });
        }
      }
    }
    if (material.regions && material.regions.length && !material.regions.includes(ctx.region)) {
      out.push({
        code: 'region-blocked',
        source: 'material',
        severity: 'blocked',
        message: `素材仅限地区 ${material.regions.join(' / ')}，当前为 ${ctx.region}`,
      });
    }
    if (material.languages && material.languages.length && !material.languages.includes(ctx.language)) {
      out.push({
        code: 'language-blocked',
        source: 'material',
        severity: 'blocked',
        message: `素材仅限语言 ${material.languages.join(' / ')}，当前为 ${ctx.language}`,
      });
    }
    return out;
  }

  function worseStatus(a, b) {
    return STATUS_ORDER[a] >= STATUS_ORDER[b] ? a : b;
  }

  /**
   * 评估一次引用在给定上下文下是否可用。
   * @returns {{status:string, reasons:Array, suppressed:Array, allowRules:Array, denyRules:Array}}
   *
   * 优先级：命中的 allow 规则对该素材放行，压制素材自身限制与 deny 拦截，
   * 被压制的问题保留在 suppressed 中可追溯；未放行时所有问题正常生效。
   */
  function evaluateReference(material, rules, ctx) {
    const own = materialViolations(material, ctx);
    const matched = (rules || []).filter((r) => ruleMatches(r, material.id, ctx));
    const denyRules = matched.filter((r) => r.type === 'deny');
    const allowRules = matched.filter((r) => r.type === 'allow');

    const reasons = own.slice();
    for (const deny of denyRules) {
      reasons.push({
        code: 'rule-denied',
        source: 'rule',
        severity: 'blocked',
        ruleId: deny.id,
        message: deny.reason || `被规则 ${deny.id} 拦截`,
      });
    }

    const suppressed = [];
    if (allowRules.length) {
      for (const reason of reasons) {
        suppressed.push(Object.assign({}, reason, { byRuleIds: allowRules.map((r) => r.id) }));
      }
      reasons.length = 0;
      for (const allow of allowRules) {
        reasons.push({
          code: 'overridden',
          source: 'rule',
          severity: 'info',
          ruleId: allow.id,
          message: `放行规则 ${allow.id}：${allow.reason || '允许使用'}`,
        });
      }
    }

    let status = 'ok';
    for (const r of reasons) {
      if (r.severity === 'blocked') status = 'blocked';
      else if (r.severity === 'warning' && status !== 'blocked') status = 'warning';
    }
    return { status, reasons, suppressed, allowRules, denyRules, materialId: material.id };
  }

  /** 草稿替换映射下，某次引用实际指向的素材 id */
  function effectiveMaterialId(ref, swaps) {
    return (swaps && Object.prototype.hasOwnProperty.call(swaps, ref.id))
      ? swaps[ref.id]
      : ref.materialId;
  }

  function buildLayoutContext(layout, ctx) {
    return {
      region: ctx.region,
      language: ctx.language,
      date: ctx.date,
      version: layout.version,
      layoutId: layout.id,
    };
  }

  /**
   * 评估整个版面：返回每个槽位的有效素材与评估结果。
   */
  function evaluateLayout(layout, materials, rules, ctx, swaps) {
    const layoutCtx = buildLayoutContext(layout, ctx);
    const slots = layout.refs.map((ref) => {
      const materialId = effectiveMaterialId(ref, swaps);
      const material = materials[materialId];
      return {
        ref,
        slotId: ref.slotId,
        materialId,
        material,
        missing: !material,
        eval: material ? evaluateReference(material, rules, layoutCtx) : {
          status: 'blocked',
          reasons: [{ code: 'missing', source: 'material', severity: 'blocked', message: '素材不存在' }],
          suppressed: [],
          allowRules: [],
          denyRules: [],
          materialId,
        },
      };
    });
    let status = 'ok';
    for (const s of slots) status = worseStatus(status, s.eval.status);
    return { layoutId: layout.id, status, slots };
  }

  /** 定位某素材在所有版面中的每一次引用 */
  function findReferences(layouts, materialId) {
    const hits = [];
    for (const layout of layouts) {
      for (const ref of layout.refs) {
        if (ref.materialId === materialId) {
          hits.push({
            layoutId: layout.id,
            layoutName: layout.name,
            version: layout.version,
            locked: !!layout.locked,
            refId: ref.id,
            slotId: ref.slotId,
            slotName: ref.slotName,
            materialId,
          });
        }
      }
    }
    return hits;
  }

  /**
   * 在草稿中替换素材。
   * scope='single' 仅改选中引用；scope='version-all' 改本版面内
   * 与选中引用“原始素材”相同的全部引用（按原始引用分组，避免已替换槽位
   * 把原本指向新素材的其他槽位误卷入）。
   * 新素材等于原始素材时视为撤销替换。已锁定版面直接抛错（UI 拦截，引擎同样兜底）。
   * @returns 新的 swaps 对象（不修改入参）
   */
  function applySwap(layout, swaps, refId, newMaterialId, scope) {
    if (layout.locked) {
      throw new Error(`版面 ${layout.name} 已确认锁定，不能修改引用`);
    }
    const target = layout.refs.find((r) => r.id === refId);
    if (!target) throw new Error(`引用 ${refId} 不存在于版面 ${layout.name}`);

    const next = Object.assign({}, swaps || {});
    // 锚定选中引用的原始素材：整组始终围绕“版面原本引用同一素材”的槽位
    const groupOriginId = target.materialId;

    const targets = scope === 'version-all'
      ? layout.refs.filter((r) => r.materialId === groupOriginId)
      : [target];

    for (const ref of targets) {
      if (ref.materialId === newMaterialId) delete next[ref.id];
      else next[ref.id] = newMaterialId;
    }
    return next;
  }

  /**
   * 并排比较原版与草稿。
   * 每个槽位给出 origEval / draftEval 以及异常来源标签：
   * - material 素材本身限制
   * - rule     区域/合规规则（deny 生效或 allow 放行）
   * - ref      版面引用发生变化
   */
  function compareLayout(layout, materials, rules, ctx, swaps) {
    const layoutCtx = buildLayoutContext(layout, ctx);
    const rows = layout.refs.map((ref) => {
      const origId = ref.materialId;
      const draftId = effectiveMaterialId(ref, swaps);
      const changed = origId !== draftId;
      const origEval = evaluateReference(materials[origId], rules, layoutCtx);
      const draftMaterial = materials[draftId];
      const draftEval = draftMaterial
        ? evaluateReference(draftMaterial, rules, layoutCtx)
        : { status: 'blocked', reasons: [{ code: 'missing', source: 'material', severity: 'blocked', message: '素材不存在' }], suppressed: [], allowRules: [], denyRules: [], materialId: draftId };

      const tags = [];
      const materialActive = draftEval.reasons.some((r) => r.source === 'material');
      const materialResolved = !materialActive && (
        origEval.reasons.some((r) => r.source === 'material') ||
        draftEval.suppressed.some((r) => r.source === 'material')
      );
      if (materialActive || materialResolved) {
        tags.push({ key: 'material', label: '素材本身限制', state: materialActive ? 'active' : 'resolved' });
      }
      const ruleDenied = draftEval.reasons.some((r) => r.code === 'rule-denied');
      const ruleAllowed = draftEval.reasons.some((r) => r.code === 'overridden');
      const ruleResolved = !ruleDenied && origEval.reasons.some((r) => r.code === 'rule-denied');
      if (ruleDenied || ruleResolved) {
        tags.push({ key: 'rule', label: '区域规则', state: ruleDenied ? 'active' : 'resolved' });
      }
      if (ruleAllowed) tags.push({ key: 'rule-allow', label: '规则放行', state: 'info' });
      if (changed) tags.push({ key: 'ref', label: '版面引用变更', state: 'info' });

      return {
        ref,
        slotId: ref.slotId,
        slotName: ref.slotName,
        origMaterialId: origId,
        draftMaterialId: draftId,
        changed,
        origEval,
        draftEval,
        tags,
      };
    });

    const origStatus = rows.reduce((s, r) => worseStatus(s, r.origEval.status), 'ok');
    const draftStatus = rows.reduce((s, r) => worseStatus(s, r.draftEval.status), 'ok');
    return { layoutId: layout.id, locked: !!layout.locked, origStatus, draftStatus, rows };
  }

  /** 汇总所有版面在当前上下文（含草稿）下的状态计数 */
  function summarize(layouts, materials, rules, ctx, swapsByLayout) {
    const totals = { ok: 0, warning: 0, blocked: 0, refs: 0, layouts: 0 };
    for (const layout of layouts) {
      const result = evaluateLayout(layout, materials, rules, ctx, swapsByLayout[layout.id] || {});
      totals.layouts += 1;
      for (const slot of result.slots) {
        totals.refs += 1;
        totals[slot.eval.status] = (totals[slot.eval.status] || 0) + 1;
      }
    }
    return totals;
  }

  /** 构建可导出的检查报告（纯数据，可 JSON.stringify） */
  function buildReport(layouts, materials, rules, ctx, swapsByLayout) {
    return {
      generatedAt: new Date().toISOString(),
      context: {
        region: ctx.region,
        language: ctx.language,
        date: ctx.date,
      },
      layouts: layouts.map((layout) => {
        const swaps = swapsByLayout[layout.id] || {};
        const result = evaluateLayout(layout, materials, rules, ctx, swaps);
        return {
          layoutId: layout.id,
          layoutName: layout.name,
          version: layout.version,
          layoutLanguage: layout.language,
          locked: !!layout.locked,
          status: result.status,
          swapCount: Object.keys(swaps).length,
          slots: result.slots.map((slot) => ({
            slotId: slot.slotId,
            slotName: slot.ref.slotName,
            refId: slot.ref.id,
            materialId: slot.materialId,
            materialName: slot.material ? slot.material.name : '(缺失)',
            status: slot.eval.status,
            reasons: slot.eval.reasons.map((r) => ({
              code: r.code,
              source: r.source,
              severity: r.severity,
              message: r.message,
              ruleId: r.ruleId || null,
            })),
            suppressed: slot.eval.suppressed.map((r) => ({
              code: r.code,
              source: r.source,
              message: r.message,
              byRuleIds: r.byRuleIds,
            })),
          })),
        };
      }),
    };
  }

  function toCSV(report) {
    const header = ['版面', '版本', '锁定', '槽位', '引用ID', '素材ID', '素材名称', '状态', '问题说明'];
    const lines = [header.join(',')];
    const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    for (const layout of report.layouts) {
      for (const slot of layout.slots) {
        lines.push([
          layout.layoutName,
          layout.version,
          layout.locked ? '是' : '否',
          slot.slotName,
          slot.refId,
          slot.materialId,
          slot.materialName,
          slot.status,
          slot.reasons.map((r) => r.message).join('；'),
        ].map(esc).join(','));
      }
    }
    return '﻿' + lines.join('\n');
  }

  return {
    EXPIRING_WINDOW_DAYS,
    ruleMatches,
    materialViolations,
    evaluateReference,
    evaluateLayout,
    findReferences,
    applySwap,
    compareLayout,
    summarize,
    buildReport,
    toCSV,
    effectiveMaterialId,
  };
});
