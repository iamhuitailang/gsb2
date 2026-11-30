// SVG 渲染器：把文档状态画到画布上。纯渲染，不含交互状态机。
import {
  elementOverflow,
  elementText,
  elementWorldRect,
  labelGuideWorld,
  labelSheetOverflow,
  labelWorldRect,
} from './state.js';
import { V } from './templates.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(name, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const c of children) node.appendChild(c);
  return node;
}

export class Renderer {
  constructor(doc, layers) {
    this.doc = doc;
    this.layers = layers; // {labelLayer, guideLayer, overlayLayer, sheetBg, sheetGrid}
  }

  render(interactions = {}) {
    this.renderSheet();
    this.renderLabels(interactions);
    this.renderGuides(interactions);
    this.renderOverlay(interactions);
  }

  renderSheet() {
    const { sheet } = this.doc;
    this.layers.sheetBg.setAttribute('x', 0);
    this.layers.sheetBg.setAttribute('y', 0);
    this.layers.sheetBg.setAttribute('width', sheet.w);
    this.layers.sheetBg.setAttribute('height', sheet.h);
    const grid = this.layers.sheetGrid;
    grid.setAttribute('x', 0);
    grid.setAttribute('y', 0);
    grid.setAttribute('width', sheet.w);
    grid.setAttribute('height', sheet.h);
  }

  renderLabels(interactions) {
    const layer = this.layers.labelLayer;
    layer.replaceChildren();
    const selected = new Set(this.doc.selection);
    const dragPlan = interactions.dragPlan; // {guideId, followers:Set, locked:Set, excepted:Set}

    for (const label of this.doc.labels) {
      const card = el('g', { 'data-label-id': label.id, class: 'label-group' });
      const rect = labelWorldRect(label);
      const sheetOver = labelSheetOverflow(this.doc, label);
      const cardClasses = ['label-card'];
      if (selected.has(label.id)) cardClasses.push('selected');
      if (label.locked) cardClasses.push('locked');
      if (sheetOver) cardClasses.push('overflow');
      card.appendChild(el('rect', { x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: cardClasses.join(' ') }));
      if (sheetOver) {
        card.appendChild(el('rect', {
          x: rect.x, y: rect.y, width: rect.w, height: rect.h, class: 'label-outline-overflow',
        }));
      }

      // 参考线（本展签局部 -> 世界）
      for (const def of this.doc.guideDefs) {
        const world = labelGuideWorld(this.doc, label, def.id);
        const cls = ['guide-line'];
        if (dragPlan && dragPlan.guideId === def.id) {
          if (dragPlan.locked.has(label.id)) cls.push('locked-guide');
          else if (dragPlan.excepted.has(label.id)) cls.push('excepted-guide');
          else if (dragPlan.followers.has(label.id)) cls.push('follower');
        }
        if (def.orient === V) {
          card.appendChild(el('line', { x1: world, y1: rect.y, x2: world, y2: rect.y + rect.h, class: cls.join(' ') }));
          // 加粗透明命中线
          card.appendChild(el('line', {
            x1: world, y1: rect.y, x2: world, y2: rect.y + rect.h,
            class: 'guide-line hit', 'data-guide-id': def.id, 'data-label-id': label.id,
          }));
        } else {
          card.appendChild(el('line', { x1: rect.x, y1: world, x2: rect.x + rect.w, y2: world, class: cls.join(' ') }));
          card.appendChild(el('line', {
            x1: rect.x, y1: world, x2: rect.x + rect.w, y2: world,
            class: 'guide-line hit', 'data-guide-id': def.id, 'data-label-id': label.id,
          }));
        }
      }

      // 文字元素
      for (const key of ['number', 'title', 'desc']) {
        const wr = elementWorldRect(this.doc, label, key);
        const overflow = elementOverflow(this.doc, label, key);
        if (overflow) {
          card.appendChild(el('rect', { x: wr.x, y: wr.y, width: wr.w, height: wr.h, class: 'text-overflow-hatch' }));
        }
        const baseStyle = this.doc.textStyles[key];
        // 共用样式为单一数据源；小模板按元素高度自适应收缩，避免文字压线
        const scale = Math.min(1, wr.h / (baseStyle.fontSize * 1.5));
        const style = { ...baseStyle, fontSize: +(baseStyle.fontSize * scale).toFixed(2) };
        const text = elementText(this.doc, label, key);
        if (key === 'desc') {
          // 说明文字用多行自动换行，框内排版不溢出到相邻展签
          const fo = el('foreignObject', { x: wr.x, y: wr.y, width: wr.w, height: wr.h, class: 'label-fo' });
          const div = document.createElement('div');
          div.className = 'label-desc';
          div.style.fontFamily = style.fontFamily;
          div.style.fontSize = `${style.fontSize}px`;
          div.style.fontWeight = style.fontWeight;
          div.style.color = style.color;
          div.style.lineHeight = '1.3';
          div.style.overflow = 'hidden';
          div.style.wordBreak = 'break-word';
          div.textContent = text;
          fo.appendChild(div);
          card.appendChild(fo);
        } else {
          const textNode = el('text', {
            x: wr.x,
            y: wr.y + style.fontSize * 0.95,
            class: 'label-text',
            'data-element-key': key,
            'data-label-id': label.id,
            'font-family': style.fontFamily,
            'font-size': style.fontSize,
            'font-weight': style.fontWeight,
            fill: style.color,
          });
          textNode.textContent = text;
          fitSvgText(textNode, text, wr.w);
          card.appendChild(textNode);
        }
      }

      // 锁定角标
      if (label.locked) {
        card.appendChild(el('rect', { x: rect.x + rect.w - 9, y: rect.y + 1.5, width: 7.5, height: 5, rx: 1, class: 'lock-badge' }));
        const t = el('text', { x: rect.x + rect.w - 8.2, y: rect.y + 5.3, class: 'lock-badge-text' });
        t.textContent = '锁';
        card.appendChild(t);
      }
      // 手调例外圆点
      const hasException = Object.keys(label.guideOverrides).length
        || Object.keys(label.elementExceptions).length
        || Object.keys(label.textOverrides).length
        || Object.keys(label.templateOverrides.guides).length;
      if (hasException) {
        card.appendChild(el('circle', { cx: rect.x + 3, cy: rect.y + 3, r: 1.6, class: 'exception-dot' }));
      }

      layer.appendChild(card);
    }
  }

  renderGuides() {
    // 参考线已按展签渲染；该层保留给跨展签的吸附标记等
    this.layers.guideLayer.replaceChildren();
  }

  renderOverlay(interactions) {
    const layer = this.layers.overlayLayer;
    layer.replaceChildren();

    // 吸附标记
    if (interactions.snapMarker) {
      const { orient, pos, bounds } = interactions.snapMarker;
      if (orient === V) {
        layer.appendChild(el('line', { x1: pos, y1: bounds.y, x2: pos, y2: bounds.y + bounds.h, class: 'guide-line snapped' }));
      } else {
        layer.appendChild(el('line', { x1: bounds.x, y1: pos, x2: bounds.x + bounds.w, y2: pos, class: 'guide-line snapped' }));
      }
    }

    // 模板编辑预览：每个受影响展签一条幽灵参考线
    if (interactions.templatePreview) {
      for (const p of interactions.templatePreview) {
        const label = this.doc.labels.find((l) => l.id === p.labelId);
        if (!label) continue;
        const rect = labelWorldRect(label);
        const cls = ['preview-ghost'];
        if (p.locked) cls.push('locked-ghost');
        else if (p.keptException || p.keep) cls.push('keep');
        if (p.orient === V) {
          layer.appendChild(el('line', { x1: p.to, y1: rect.y, x2: p.to, y2: rect.y + rect.h, class: cls.join(' ') }));
        } else {
          layer.appendChild(el('line', { x1: rect.x, y1: p.to, x2: rect.x + rect.w, y2: p.to, class: cls.join(' ') }));
        }
      }
    }
  }
}

/**
 * 用 SVG getComputedTextLength 测量后截断：超宽时逐字缩短并加省略号，
 * 再用 textLength 锁定到元素宽度，保证不与相邻文字重叠。
 */
function fitSvgText(textNode, fullText, maxWidth) {
  textNode.textContent = fullText;
  const measure = () => textNode.getComputedTextLength?.() ?? 0;
  if (measure() <= maxWidth) return;
  let lo = 0;
  let hi = fullText.length;
  // 二分找最长可容纳的截断长度
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    textNode.textContent = `${fullText.slice(0, mid)}…`;
    if (measure() <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  textNode.textContent = lo > 0 ? `${fullText.slice(0, lo)}…` : '…';
  textNode.setAttribute('textLength', Math.min(maxWidth, measure()));
  textNode.setAttribute('lengthAdjust', 'spacingAndGlyphs');
}
