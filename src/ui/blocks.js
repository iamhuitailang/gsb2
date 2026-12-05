/**
 * blocks.js — 内容块的 DOM 渲染与 SVG 图框。
 * renderBlock 同时供「屏幕预览」「隐藏测量宿主」「打印窗口」复用，
 * 保证三处排版完全一致（完整性检查因此可信）。
 */

function svgCycle() {
  return `
  <svg viewBox="0 0 420 200" role="img" aria-label="水循环示意图">
    <defs>
      <marker id="arrowC" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
        <path d="M0,0 L6,3 L0,6 Z" fill="#2f6fed"></path>
      </marker>
    </defs>
    <rect x="0" y="150" width="420" height="50" fill="#cfe3ff"></rect>
    <path d="M0 150 Q60 138 120 150 T240 150 T360 150 T420 150 V200 H0 Z" fill="#9cc6f5"></path>
    <circle cx="350" cy="46" r="24" fill="#ffc94d"></circle>
    <g fill="#eef2f8" stroke="#b8c4d6">
      <ellipse cx="120" cy="58" rx="42" ry="16"></ellipse>
      <ellipse cx="155" cy="50" rx="34" ry="14"></ellipse>
      <ellipse cx="92" cy="50" rx="28" ry="12"></ellipse>
    </g>
    <path d="M300 150 C290 110 250 92 220 80" fill="none" stroke="#2f6fed" stroke-width="2.5" marker-end="url(#arrowC)"></path>
    <text x="252" y="118" font-size="12" fill="#2f6fed">蒸发</text>
    <path d="M160 66 C100 92 70 120 58 148" fill="none" stroke="#5b8def" stroke-width="2.5" marker-end="url(#arrowC)"></path>
    <text x="78" y="112" font-size="12" fill="#5b8def">输送 / 凝结</text>
    <line x1="120" y1="76" x2="112" y2="118" stroke="#3d7bd9" stroke-width="2" marker-end="url(#arrowC)"></line>
    <text x="126" y="104" font-size="12" fill="#3d7bd9">降水</text>
    <path d="M60 152 C140 168 220 166 300 152" fill="none" stroke="#1a7f4e" stroke-width="2.5" marker-end="url(#arrowC)"></path>
    <text x="150" y="182" font-size="12" fill="#1a7f4e">地表径流汇入海洋</text>
  </svg>`;
}

function svgDelta() {
  return `
  <svg viewBox="0 0 420 200" role="img" aria-label="三角洲示意图">
    <rect x="0" y="0" width="420" height="200" fill="#f4f8fd"></rect>
    <path d="M30 20 L70 20 L150 100 L120 100 Z" fill="#c9d8ea"></path>
    <text x="52" y="60" font-size="12" fill="#5b6675">陆地</text>
    <path d="M50 30 L132 96" stroke="#7fa8d8" stroke-width="10" fill="none"></path>
    <path d="M132 96 C180 104 200 86 246 96 C290 106 320 92 360 100 L390 120 L390 200 L120 200 L150 100 Z" fill="#dcebf8" stroke="#9cc6f5"></path>
    <path d="M140 100 C190 112 220 104 260 112" stroke="#7fa8d8" stroke-width="5" fill="none"></path>
    <path d="M140 100 C186 90 214 82 250 78 C300 72 336 80 380 86" stroke="#7fa8d8" stroke-width="4" fill="none"></path>
    <path d="M150 130 C210 138 280 134 360 140" stroke="#7fa8d8" stroke-width="4" fill="none"></path>
    <rect x="250" y="150" width="420" height="50" fill="#cfe3ff" transform="scale(1 1)"></rect>
    <rect x="120" y="160" width="270" height="40" fill="#cfe3ff"></rect>
    <text x="250" y="186" font-size="12" fill="#2f6fed">海洋</text>
    <text x="200" y="140" font-size="12" fill="#5b6675">分汊河道与沉积体</text>
  </svg>`;
}

const SVG_BY_KEY = { cycle: svgCycle, delta: svgDelta };

export function renderBlockInner(block) {
  const host = document.createElement('div');
  host.className = 'block-inner';
  switch (block.type) {
    case 'heading':
      host.innerHTML = `<h${block.level}>${escapeHtml(block.text)}</h${block.level}>`;
      break;
    case 'paragraph':
      host.innerHTML = `<p>${escapeHtml(block.text)}</p>`;
      break;
    case 'figure':
      host.innerHTML = `
        <div class="fig-frame">
          ${SVG_BY_KEY[block.svg] ? SVG_BY_KEY[block.svg]() : ''}
          <div class="fig-caption"><strong>${escapeHtml(block.label)}</strong>　${escapeHtml(block.caption)}</div>
        </div>`;
      break;
    case 'quiz': {
      const options = block.options
        .map((opt) => `<div class="quiz-option">${escapeHtml(opt)}</div>`)
        .join('');
      const answer = block.answer
        ? `<div class="quiz-answer">参考答案：${escapeHtml(block.answer)}</div>`
        : '';
      host.innerHTML = `
        <div class="quiz-stem">${escapeHtml(block.stem)}</div>
        ${options}
        ${answer}`;
      break;
    }
    default:
      host.textContent = block.text || '';
  }
  return host;
}

export function blockDisplayTitle(block) {
  switch (block.type) {
    case 'heading': return block.text;
    case 'paragraph': return `段落「${block.text.slice(0, 10)}…」`;
    case 'figure': return `${block.label} ${block.caption}`;
    case 'quiz': return block.stem;
    default: return block.id;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
