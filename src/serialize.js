// 导出 / 导入 / 往返校验。导出为自描述 JSON：模板、样式、参考线、展签
// （含锁定与全部例外）、以及导出时刻每个元素的世界坐标快照，
// 重新导入后用同一套解析逻辑重算坐标并逐项比对（需求 5）。

import { createDocument, elementWorldRect, elementText, labelWorldRect } from './state.js';

const SCHEMA = 'label-layout-editor/1';

export function exportDocument(doc) {
  const labels = doc.labels.map((label) => {
    const positionSnapshot = {
      labelRect: labelWorldRect(label),
      elements: Object.fromEntries(
        Object.keys(doc.templates.find((t) => t.id === label.templateId).elements).map((key) => [
          key,
          {
            rect: elementWorldRect(doc, label, key),
            text: elementText(doc, label, key),
          },
        ]),
      ),
    };
    return {
      id: label.id,
      templateId: label.templateId,
      x: label.x,
      y: label.y,
      w: label.w,
      h: label.h,
      locked: label.locked,
      guideOverrides: structuredClone(label.guideOverrides),
      elementExceptions: structuredClone(label.elementExceptions),
      textOverrides: structuredClone(label.textOverrides),
      templateOverrides: structuredClone(label.templateOverrides),
      positionSnapshot,
    };
  });
  return {
    schema: SCHEMA,
    exportedAt: new Date().toISOString(),
    sheet: structuredClone(doc.sheet),
    textStyles: structuredClone(doc.textStyles),
    guideDefs: structuredClone(doc.guideDefs),
    templates: structuredClone(doc.templates),
    templateGuideLocal: structuredClone(doc.templateGuideLocal),
    labels,
  };
}

/** 深校验 + 重建文档；不合法时抛错，错误信息说明具体字段。 */
export function importDocument(payload) {
  if (!payload || payload.schema !== SCHEMA) {
    throw new Error(`不支持的文件格式：schema 应为 ${SCHEMA}`);
  }
  if (!Array.isArray(payload.labels) || !Array.isArray(payload.templates)) {
    throw new Error('文件缺少 labels 或 templates 数组');
  }
  const doc = createDocument();
  doc.sheet = { w: num(payload.sheet?.w), h: num(payload.sheet?.h) };
  doc.textStyles = payload.textStyles;
  doc.guideDefs = payload.guideDefs;
  doc.templates = payload.templates;
  // 模板编辑后的参考线局部坐标随文档一起导入，覆盖出厂默认
  if (payload.templateGuideLocal) {
    doc.templateGuideLocal = structuredClone(payload.templateGuideLocal);
  }
  doc.labels = payload.labels.map((l) => ({
    id: String(l.id),
    templateId: requireTemplate(doc, l.templateId),
    x: num(l.x),
    y: num(l.y),
    w: num(l.w),
    h: num(l.h),
    locked: Boolean(l.locked),
    guideOverrides: l.guideOverrides ?? {},
    elementExceptions: l.elementExceptions ?? {},
    textOverrides: l.textOverrides ?? {},
    templateOverrides: l.templateOverrides ?? { guides: {} },
  }));
  return doc;
}

/**
 * 往返校验：对比导出前位置快照与重新导入后重算的实际位置。
 * @returns {{ok:boolean, checks:number, failures:Array, perLabel:Array}}
 */
export function verifyRoundTrip(exported) {
  const reimported = importDocument(exported);
  const failures = [];
  const perLabel = [];
  let checks = 0;
  const eps = 1e-6;

  for (const expLabel of exported.labels) {
    const label = reimported.labels.find((l) => l.id === expLabel.id);
    const detail = { labelId: expLabel.id, locked: expLabel.locked, diffs: [] };
    if (!label) {
      failures.push(`展签 ${expLabel.id} 导入后丢失`);
      continue;
    }

    // 1) 展签矩形
    checks += 1;
    const rect = labelWorldRect(label);
    if (!rectClose(rect, expLabel.positionSnapshot.labelRect, eps)) {
      detail.diffs.push({ kind: 'labelRect', expected: expLabel.positionSnapshot.labelRect, actual: rect });
    }

    // 2) 每个文字元素的矩形（对齐关系）与文字内容
    for (const [key, snap] of Object.entries(expLabel.positionSnapshot.elements)) {
      checks += 2;
      const actualRect = elementWorldRect(reimported, label, key);
      if (!rectClose(actualRect, snap.rect, eps)) {
        detail.diffs.push({ kind: 'elementRect', key, expected: snap.rect, actual: actualRect });
      }
      const actualText = elementText(reimported, label, key);
      if (actualText !== snap.text) {
        detail.diffs.push({ kind: 'text', key, expected: snap.text, actual: actualText });
      }
    }

    // 3) 锁定状态保留
    checks += 1;
    if (label.locked !== expLabel.locked) {
      detail.diffs.push({ kind: 'locked', expected: expLabel.locked, actual: label.locked });
    }

    if (detail.diffs.length) failures.push(...detail.diffs.map((d) => `${expLabel.id}/${d.kind}${d.key ? ':' + d.key : ''}`));
    perLabel.push(detail);
  }
  return { ok: failures.length === 0, checks, failures, perLabel };
}

function rectClose(a, b, eps) {
  return ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= eps);
}

function num(v) {
  if (typeof v !== 'number' || Number.isNaN(v)) throw new Error(`数值字段非法: ${v}`);
  return v;
}

function requireTemplate(doc, id) {
  if (!doc.templates.some((t) => t.id === id)) throw new Error(`引用了不存在的模板: ${id}`);
  return id;
}
