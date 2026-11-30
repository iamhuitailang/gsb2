// 文档状态与纯业务函数：展签模型、参考线/例外解析、批量调整、模板应用。
// 所有函数不触碰 DOM，可被 node:test 直接验证。

import {
  ELEMENT_KEYS,
  defaultTemplateGuideLocal,
  defaultTemplates,
  defaultTextStyles,
  sharedGuideDefs,
} from './templates.js';
import { effectiveLocalRect, overflowAgainst, translateRect } from './geometry.js';

let seq = 0;
export function uid(prefix = 'id') {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export function createDocument() {
  return {
    version: 1,
    sheet: { w: 420, h: 297 }, // A3 横版，mm
    templates: defaultTemplates(),
    textStyles: defaultTextStyles(),
    guideDefs: sharedGuideDefs(),
    templateGuideLocal: defaultTemplateGuideLocal(),
    labels: [],
    selection: [],
  };
}

export function getTemplate(doc, templateId) {
  return doc.templates.find((t) => t.id === templateId);
}

/**
 * 某条参考线在某展签上的局部坐标（mm，相对展签左上角）。
 * 优先级：展签手调 override > 模板编辑 override > 模板默认局部坐标。
 */
export function labelGuideLocal(doc, label, guideId) {
  const perLabel = label.guideOverrides?.[guideId];
  if (typeof perLabel === 'number') return perLabel;
  const tplOverride = label.templateOverrides?.guides?.[guideId];
  if (typeof tplOverride === 'number') return tplOverride;
  return doc.templateGuideLocal[label.templateId][guideId];
}

/** 参考线在画板上的世界坐标 */
export function labelGuideWorld(doc, label, guideId) {
  const local = labelGuideLocal(doc, label, guideId);
  const def = doc.guideDefs.find((g) => g.id === guideId);
  return def.orient === 'v' ? label.x + local : label.y + local;
}

/** 展签世界矩形 */
export function labelWorldRect(label) {
  return { x: label.x, y: label.y, w: label.w, h: label.h };
}

/**
 * 文字元素的实际局部矩形：模板锚点 + 元素级手调例外。
 */
export function elementLocalRect(doc, label, key) {
  const tpl = getTemplate(doc, label.templateId);
  const el = tpl.elements[key];
  const vx = labelGuideLocal(doc, label, el.vGuide);
  const hy = labelGuideLocal(doc, label, el.hGuide);
  const exc = label.elementExceptions?.[key];
  return effectiveLocalRect(el, vx, hy, exc);
}

export function elementWorldRect(doc, label, key) {
  const r = elementLocalRect(doc, label, key);
  return translateRect(r, label.x, label.y);
}

export function elementText(doc, label, key) {
  const tpl = getTemplate(doc, label.templateId);
  return label.textOverrides?.[key] ?? tpl.defaultText[key];
}

/** 元素是否超出展签边界（返回 overflow 描述或 null） */
export function elementOverflow(doc, label, key) {
  const r = elementLocalRect(doc, label, key);
  const bounds = { x: 0, y: 0, w: label.w, h: label.h };
  return overflowAgainst(bounds, r);
}

/** 展签是否超出画板 */
export function labelSheetOverflow(doc, label) {
  return overflowAgainst({ x: 0, y: 0, ...doc.sheet }, labelWorldRect(label));
}

export function createLabel(doc, templateId, x, y) {
  const tpl = getTemplate(doc, templateId);
  return {
    id: uid('lbl'),
    templateId,
    x,
    y,
    w: tpl.w,
    h: tpl.h,
    locked: false,
    /** guideId -> 局部坐标：直接拖动参考线产生的逐展签例外 */
    guideOverrides: {},
    /** key -> {dx,dy}：单独拖动某文字元素产生的例外 */
    elementExceptions: {},
    /** key -> string：单独编辑文字产生的例外 */
    textOverrides: {},
    /** 模板编辑被应用时，本展签选择保留旧位置而记录的模板级快照 */
    templateOverrides: { guides: {} },
  };
}

// ---------------------------------------------------------------------------
// 选择与批量参考线调整（需求 2）
// ---------------------------------------------------------------------------

export function selectLabels(doc, ids, additive = false) {
  const next = new Set(additive ? doc.selection : []);
  for (const id of ids) next.add(id);
  doc.selection = [...next];
}

/**
 * 计算批量拖动一条参考线的「跟随计划」（不修改状态）。
 * 锁住的展签不跟随；带该参考线手调 override 的展签也不跟随（例外保留）。
 * @returns {{followers:string[], locked:string[], excepted:string[], orient:string}}
 */
export function planGuideDrag(doc, guideId, labelIds) {
  const def = doc.guideDefs.find((g) => g.id === guideId);
  const followers = [];
  const locked = [];
  const excepted = [];
  for (const id of labelIds) {
    const label = doc.labels.find((l) => l.id === id);
    if (!label) continue;
    if (label.locked) {
      locked.push(id);
      continue;
    }
    if (typeof label.guideOverrides[guideId] === 'number' ||
        typeof label.templateOverrides.guides[guideId] === 'number') {
      excepted.push(id);
      continue;
    }
    followers.push(id);
  }
  return { followers, locked, excepted, orient: def.orient };
}

/**
 * 应用批量参考线位移：为每个跟随展签写入 guideOverrides（局部坐标）。
 * deltaWorld 为世界坐标位移；因参考线局部坐标 = 世界坐标 - 展签原点，
 * 同一世界位移在局部坐标上也是同一个 delta。
 */
export function applyGuideDrag(doc, guideId, followerIds, deltaWorld) {
  for (const id of followerIds) {
    const label = doc.labels.find((l) => l.id === id);
    const base = labelGuideLocal(doc, label, guideId);
    label.guideOverrides[guideId] = base + deltaWorld;
  }
}

// ---------------------------------------------------------------------------
// 模板编辑与预览（需求 3）
// ---------------------------------------------------------------------------

/**
 * 计算模板参考线改动会覆盖哪些展签位置（预览，不改状态）。
 * 对每个使用该模板、未锁定、且没有该 guide 手调 override 的展签，
 * 计算其参考线世界坐标的新旧值。
 * @returns {Array<{labelId:string, from:number, to:number, willOverride:boolean}>}
 */
export function previewTemplateGuideChange(doc, templateId, guideId, newLocal) {
  const def = doc.guideDefs.find((g) => g.id === guideId);
  const out = [];
  for (const label of doc.labels) {
    if (label.templateId !== templateId) continue;
    const hasManual = typeof label.guideOverrides[guideId] === 'number';
    const from = labelGuideWorld(doc, label, guideId);
    const to = def.orient === 'v'
      ? label.x + newLocal
      : label.y + newLocal;
    out.push({
      labelId: label.id,
      from,
      to,
      locked: label.locked,
      willOverride: !label.locked && !hasManual,
      keptException: hasManual,
    });
  }
  return out;
}

/**
 * 应用模板参考线改动。
 * @param {string[]} keepExceptionIds 选择保留旧位置的展签：把旧局部坐标记进 templateOverrides
 */
export function commitTemplateGuideChange(doc, templateId, guideId, newLocal, keepExceptionIds = []) {
  const keep = new Set(keepExceptionIds);
  for (const label of doc.labels) {
    if (label.templateId !== templateId) continue;
    const oldLocal = labelGuideLocal(doc, label, guideId);
    if (keep.has(label.id)) {
      // 保留当前实际位置：把旧值固化为模板级例外（手调 guideOverrides 不动）
      label.templateOverrides.guides[guideId] = oldLocal;
    } else if (!label.locked && typeof label.guideOverrides[guideId] !== 'number') {
      // 普通展签：清掉可能存在的模板级旧 override，跟随新模板位置
      delete label.templateOverrides.guides[guideId];
    }
    // 锁定展签、有 guideOverrides 的展签：天然不跟随，无需处理
  }
  doc.templateGuideLocal[templateId][guideId] = newLocal;
}

/** 模板文字样式是共享的，直接改 doc.textStyles（预览即实时） */
export function updateTextStyle(doc, key, patch) {
  Object.assign(doc.textStyles[key], patch);
}

/** 模板默认文字修改：只影响没有 textOverride 的展签 */
export function updateTemplateDefaultText(doc, templateId, key, text) {
  const tpl = getTemplate(doc, templateId);
  tpl.defaultText[key] = text;
}

/** 单独编辑某展签文字 -> 文字例外 */
export function setLabelText(doc, label, key, text) {
  const tpl = getTemplate(doc, label.templateId);
  if (text === tpl.defaultText[key]) {
    delete label.textOverrides[key];
  } else {
    label.textOverrides[key] = text;
  }
}

/** 单独拖动某文字元素 -> 元素级例外（锁定展签拒绝） */
export function moveElementException(doc, label, key, dxWorld, dyWorld) {
  if (label.locked) return false;
  const cur = label.elementExceptions[key] ?? { dx: 0, dy: 0 };
  label.elementExceptions[key] = { dx: cur.dx + dxWorld, dy: cur.dy + dyWorld };
  return true;
}

/** 移动整张展签（锁定拒绝） */
export function moveLabel(doc, label, dxWorld, dyWorld) {
  if (label.locked) return false;
  label.x += dxWorld;
  label.y += dyWorld;
  return true;
}

// ---------------------------------------------------------------------------
// 逐项恢复模板位置（需求 3）
// ---------------------------------------------------------------------------

/** 该展签上所有可恢复的例外项 */
export function listExceptions(doc, label) {
  const items = [];
  for (const guideId of Object.keys(label.guideOverrides)) {
    items.push({ kind: 'guide', id: guideId, label: guideLabel(doc, guideId) });
  }
  for (const key of ELEMENT_KEYS) {
    if (label.elementExceptions[key]) items.push({ kind: 'element', id: key, label: elementLabel(key) });
    if (typeof label.textOverrides[key] === 'string') items.push({ kind: 'text', id: key, label: elementLabel(key) });
  }
  for (const guideId of Object.keys(label.templateOverrides.guides)) {
    items.push({ kind: 'templateGuide', id: guideId, label: `${guideLabel(doc, guideId)}（模板改动例外）` });
  }
  return items;
}

/** 恢复单项例外到模板位置/内容 */
export function restoreException(doc, label, kind, id) {
  if (kind === 'guide') delete label.guideOverrides[id];
  else if (kind === 'templateGuide') delete label.templateOverrides.guides[id];
  else if (kind === 'element') delete label.elementExceptions[id];
  else if (kind === 'text') delete label.textOverrides[id];
}

/** 恢复该展签全部例外 */
export function restoreAllExceptions(doc, label) {
  label.guideOverrides = {};
  label.elementExceptions = {};
  label.textOverrides = {};
  label.templateOverrides = { guides: {} };
}

export function guideLabel(doc, guideId) {
  return doc.guideDefs.find((g) => g.id === guideId)?.label ?? guideId;
}

export function elementLabel(key) {
  return { number: '编号', title: '标题', desc: '说明' }[key] ?? key;
}

export function toggleLock(label) {
  label.locked = !label.locked;
  return label.locked;
}
