/**
 * 逐步核对面板：
 * - 来源数字（移下数字、用上的余数、对齐列）只读展示，永远不被抹掉；
 * - 学生填 商位 / 乘积 / 余数 三项，即时判定；
 * - stale 依赖项醒目但保留内容；首个错误可一键定位。
 */
import type { SessionState } from '../engine/session';
import { getCheck, getEntry } from '../engine/session';
import type { DivisionStep } from '../engine/division';
import { el, clear } from './dom';
import type { FieldKey } from './app';

export interface PanelHandlers {
  onEdit: (stepIndex: number, field: FieldKey, value: string) => void;
  onNext: () => void;
  onUndo: () => void;
  onLocate: () => void;
  onAppendZeros: () => void;
}

export function renderStepPanel(
  host: HTMLElement,
  state: SessionState,
  handlers: PanelHandlers,
): void {
  clear(host);
  const { model } = state;

  host.appendChild(renderBanner(state));

  const nav = el('div', 'step-nav');
  const undoBtn = el('button') as HTMLButtonElement;
  undoBtn.textContent = '← 退回一步';
  undoBtn.disabled = state.revealedCount <= 1;
  undoBtn.onclick = handlers.onUndo;
  nav.appendChild(undoBtn);

  const nextBtn = el('button', 'primary') as HTMLButtonElement;
  nextBtn.textContent = '下一步 →';
  nextBtn.disabled = !canGoNext(state);
  nextBtn.onclick = handlers.onNext;
  nav.appendChild(nextBtn);

  const locateBtn = el('button') as HTMLButtonElement;
  locateBtn.textContent = '定位误差从哪步开始';
  locateBtn.onclick = handlers.onLocate;
  nav.appendChild(locateBtn);

  // 除尽后才出现“继续添零”
  const currentLast = model.steps[state.revealedCount - 1];
  if (
    model.terminatedAtStep !== null &&
    state.revealedCount > model.terminatedAtStep &&
    state.appendLimit < model.steps.length - 1
  ) {
    const appendBtn = el('button') as HTMLButtonElement;
    appendBtn.textContent = '除尽了，继续添 0 对照';
    appendBtn.onclick = handlers.onAppendZeros;
    nav.appendChild(appendBtn);
  }
  host.appendChild(nav);

  const list = el('div');
  for (let i = 0; i < state.revealedCount; i++) {
    const step = model.steps[i];
    list.appendChild(renderStepCard(step, state, i === state.revealedCount - 1, handlers));
  }
  host.appendChild(list);

  if (currentLast?.afterTermination) {
    const note = el('p', 'muted small');
    note.textContent =
      '当前处于“除尽后继续添零”：这些移下的 0 都是添的，商的后续位全为 0，和除尽时停住的写法是同一个商。';
    host.appendChild(note);
  }
}

function canGoNext(state: SessionState): boolean {
  if (state.revealedCount >= state.model.steps.length) return false;
  const next = state.model.steps[state.revealedCount];
  if (next.afterTermination && next.column > state.appendLimit) return false;
  return true;
}

function renderBanner(state: SessionState): HTMLElement {
  const { model } = state;
  if (state.firstError) {
    const b = el('div', 'status-banner error');
    const f = state.firstError;
    const fieldName = f.field === 'quotient' ? '商位' : f.field === 'product' ? '乘积' : '余数';
    b.textContent = `误差首次出现在第 ${f.step.index + 1} 步（${fieldName}）：${f.check[f.field].message}`;
    return b;
  }
  if (model.cycle) {
    const b = el('div', 'status-banner cycle');
    b.textContent = `发现循环：从${model.cycle.startLabel}开始，循环节「${model.cycle.digits}」（${model.cycle.length} 位）不断重复。`;
    return b;
  }
  if (model.terminatedAtStep !== null && state.revealedCount > model.terminatedAtStep) {
    const b = el('div', 'status-banner terminated');
    b.textContent = '已经除尽（余数为 0）。可以停住，也可以继续添 0 对照两种写法。';
    return b;
  }
  const b = el('div', 'status-banner info');
  b.textContent = `第 ${state.revealedCount} 步：先看来源数字，再填写这一步的商位、乘积和余数。`;
  return b;
}

function renderStepCard(
  step: DivisionStep,
  state: SessionState,
  isCurrent: boolean,
  handlers: PanelHandlers,
): HTMLElement {
  const check = getCheck(state, step);
  const entry = getEntry(state, step.index);
  const card = el('div', 'step-card');
  if (isCurrent) card.classList.add('current');
  if (check.stale) card.classList.add('stale');

  const title = el('div', 'step-title');
  title.append(`第 ${step.index + 1} 步`);
  if (step.inCycle) {
    title.appendChild(tag('cycle', step.cycleRepeat ? `循环重复（第 ${Math.floor((step.index - (state.model.cycle?.startStep ?? 0)) / (state.model.cycle?.length ?? 1) + 1)} 轮）` : '循环节内'));
  }
  if (step.afterTermination) title.appendChild(tag('terminated', '除尽后补零'));
  if (check.stale) title.appendChild(tag('stale', '上游被改过 · 需重新核对'));
  card.appendChild(title);

  // 只读来源区
  const src = el('div', 'source-box');
  src.appendChild(sourceLine('移下来的数字', `${step.digit}（${step.digitSource === 'appended' ? '添的 0' : '原题数字'}）`, step.digitSource === 'appended' ? 'appended' : 'original'));
  src.appendChild(sourceLine('用上的余数', String(step.remainderBefore)));
  src.appendChild(sourceLine('组成的待除数', String(step.working)));
  src.appendChild(sourceLine('对齐列', `第 ${step.column + 1} 列（${step.part === 'integer' ? '商的整数区' : '商的小数区'}）`));
  card.appendChild(src);

  // 三项作答
  const grid = el('div', 'answer-grid');
  grid.appendChild(answerField(step, 'quotientDigit', '商位', entry.quotientDigit, check.quotient.status, check.quotient.message, handlers));
  grid.appendChild(answerField(step, 'product', '乘积', entry.product, check.product.status, check.product.message, handlers));
  grid.appendChild(answerField(step, 'remainder', '减后余数', entry.remainder, check.remainder.status, check.remainder.message, handlers));
  card.appendChild(grid);

  if (check.touched) {
    const fb = el('div', 'step-feedback');
    if (check.stale) {
      fb.className = 'step-feedback stale';
      fb.textContent = '这一步依赖的较早答案被修改过，原有填写保留在原处，请重新核对。';
    } else if (check.allCorrect) {
      fb.className = 'step-feedback good';
      fb.textContent = '本步三项全部正确。';
    } else {
      fb.className = 'step-feedback bad';
      fb.textContent = '本步还有错误，红色字段给出了正确值与原因。';
    }
    card.appendChild(fb);
  }

  return card;
}

function sourceLine(label: string, value: string, tagKind?: 'appended' | 'original'): HTMLElement {
  const line = el('div', 'src-line');
  const l = el('span');
  l.textContent = label;
  const v = el('code');
  v.textContent = value;
  line.append(l, v);
  if (tagKind) v.appendChild(Object.assign(document.createElement('span'), { className: `tag ${tagKind}`, textContent: tagKind === 'appended' ? '添' : '原' }));
  return line;
}

function answerField(
  step: DivisionStep,
  field: FieldKey,
  label: string,
  value: string,
  status: string,
  message: string,
  handlers: PanelHandlers,
): HTMLElement {
  const wrap = el('div', `answer-field ${status === 'empty' ? '' : status}`);
  const lab = el('label');
  lab.textContent = label;
  const input = document.createElement('input');
  input.inputMode = 'numeric';
  input.value = value;
  input.placeholder = '?';
  input.setAttribute('aria-label', `第 ${step.index + 1} 步${label}`);
  input.oninput = () => handlers.onEdit(step.index, field, input.value);
  const msg = el('div', `field-message ${status === 'empty' ? '' : status}`);
  msg.textContent = status === 'correct' ? '✓ ' + message : message;
  wrap.append(lab, input, msg);
  return wrap;
}

function tag(kind: string, text: string): HTMLElement {
  const t = el('span', `tag ${kind}`);
  t.textContent = text;
  return t;
}
