/**
 * 应用装配：题目表单（位数限制写在界面）、样例、竖式 + 逐步核对双栏联动。
 * 状态全部来自纯逻辑引擎（src/engine），这里只负责事件与渲染。
 */
import { LIMITS, SAMPLES, createPractice, type SessionState } from '../engine';
import {
  allowMoreZeros,
  locateError,
  revealNext,
  setEntry,
  undo,
} from '../engine/session';
import { renderLongDivision } from './longDivision';
import { renderStepPanel } from './stepPanel';
import { el } from './dom';

export type FieldKey = 'quotientDigit' | 'product' | 'remainder';

export function createApp(root: HTMLElement): void {
  let state: SessionState | null = null;

  const header = el('div', 'app-header');
  const h1 = el('h1');
  h1.textContent = '小数竖式除法 · 逐步核对练习';
  const sub = el('p');
  sub.textContent =
    '区分“原题移下来的数字（含原有的 0）”与“演算时添的 0”，逐位核对商位、乘积、余数，并标出循环与误差起点。全程精确运算，不使用浏览器浮点数。';
  header.append(h1, sub);
  root.appendChild(header);

  // ---- 题目面板 ----
  const problemPanel = el('div', 'panel');
  problemPanel.appendChild(buildFormPanel());
  root.appendChild(problemPanel);

  // ---- 工作区 ----
  const workspace = el('div', 'workspace');
  const ldPanel = el('div', 'panel');
  const ldTitle = el('h2');
  ldTitle.textContent = '竖式演算';
  const ldHost = el('div', 'long-division');
  ldPanel.append(ldTitle, ldHost);

  const stepPanel = el('div', 'panel');
  const stepTitle = el('h2');
  stepTitle.textContent = '逐步核对';
  const stepHost = el('div');
  stepPanel.append(stepTitle, stepHost);

  workspace.append(ldPanel, stepPanel);
  root.appendChild(workspace);

  function buildFormPanel(): HTMLElement {
    const wrap = el('div');
    const title = el('h2');
    title.textContent = '出题';
    wrap.appendChild(title);

    const limits = el('div', 'limits-note');
    limits.innerHTML =
      `位数限制：整数部分最多 <b>${LIMITS.maxIntegerDigits}</b> 位、` +
      `小数部分最多 <b>${LIMITS.maxFractionDigits}</b> 位、` +
      `去小数点后总位数最多 <b>${LIMITS.maxTotalDigits}</b> 位。` +
      '支持整数、小数与负数；原题书写的尾零（如 1.20、0.30）会原样保留。';
    wrap.appendChild(limits);

    const form = el('form', 'problem-form');
    const dividendField = inputField('被除数', 'dividend', '例如 1 或 1.20');
    const divisorField = inputField('除数', 'divisor', '例如 28 或 0.30');
    form.append(dividendField.wrap, divisorField.wrap);

    const submit = document.createElement('button');
    submit.className = 'primary';
    submit.type = 'submit';
    submit.textContent = '开始练习';
    form.appendChild(submit);

    const errorBox = el('div', 'form-error');
    errorBox.style.display = 'none';
    wrap.append(form, errorBox);

    form.onsubmit = (ev) => {
      ev.preventDefault();
      startPractice(
        (dividendField.input as HTMLInputElement).value,
        (divisorField.input as HTMLInputElement).value,
        errorBox,
      );
    };

    const samplesWrap = el('div', 'samples');
    for (const sample of SAMPLES) {
      const btn = el('button', 'sample-btn') as HTMLButtonElement;
      const t = el('span', 'sample-title');
      t.textContent = sample.title;
      const h = el('span', 'sample-hint');
      h.textContent = sample.hint;
      btn.append(t, h);
      btn.onclick = () => {
        (dividendField.input as HTMLInputElement).value = sample.dividend;
        (divisorField.input as HTMLInputElement).value = sample.divisor;
        startPractice(sample.dividend, sample.divisor, errorBox);
      };
      samplesWrap.appendChild(btn);
    }
    wrap.appendChild(samplesWrap);
    return wrap;
  }

  function inputField(label: string, name: string, placeholder: string) {
    const wrap = el('div', 'field');
    const lab = el('label');
    lab.textContent = label;
    lab.setAttribute('for', name);
    const input = document.createElement('input');
    input.id = name;
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    wrap.append(lab, input);
    return { wrap, input };
  }

  function startPractice(dividend: string, divisor: string, errorBox: HTMLElement): void {
    try {
      state = createPractice({ dividend, divisor });
      errorBox.style.display = 'none';
      errorBox.textContent = '';
      renderAll();
    } catch (err) {
      errorBox.style.display = 'block';
      errorBox.textContent = err instanceof Error ? err.message : '题目无效';
    }
  }

  function renderAll(): void {
    if (!state) return;
    renderProblemMeta(ldPanel, state);
    renderLongDivision(ldHost, state.model, {
      revealedCount: state.revealedCount,
      appendLimit: state.appendLimit,
      highlightStep: state.revealedCount - 1,
    });
    renderStepPanel(stepHost, state, {
      onEdit: (index, field, value) => {
        if (!state) return;
        state = setEntry(state, index, { [field]: value });
        renderAll();
      },
      onNext: () => {
        if (!state) return;
        state = revealNext(state);
        renderAll();
      },
      onUndo: () => {
        if (!state) return;
        state = undo(state);
        renderAll();
      },
      onLocate: () => {
        if (!state) return;
        state = locateError(state);
        renderAll();
      },
      onAppendZeros: () => {
        if (!state) return;
        state = allowMoreZeros(state);
        renderAll();
      },
    });
  }

  // 默认载入第一个样例，打开页面即可核对循环前几位
  try {
    state = createPractice({ dividend: SAMPLES[0].dividend, divisor: SAMPLES[0].divisor });
    renderAll();
  } catch {
    // 样例是内置合法数据，失败时保持空工作区
  }
}

/** 在竖式面板顶部补充题面元信息与图例 */
function renderProblemMeta(panel: HTMLElement, state: SessionState): void {
  const existing = panel.querySelector('.problem-meta-wrap');
  if (existing) existing.remove();

  const wrap = el('div', 'problem-meta-wrap');
  const meta = el('div', 'problem-meta');
  meta.appendChild(metaItem('原题', `${state.problem.dividendRaw} ÷ ${state.problem.divisorRaw}`));
  meta.appendChild(metaItem('同步移动小数点后', state.problem.integerProblemText));
  meta.appendChild(metaItem('商的符号', state.problem.sign === -1 ? '负数（竖式按绝对值演算）' : '正数'));
  wrap.appendChild(meta);

  const legend = el('div', 'legend');
  legend.appendChild(legendTag('original', '原题数字（含原有 0 / 尾零）'));
  legend.appendChild(legendTag('appended', '添的 0（原题没有）'));
  legend.appendChild(legendTag('cycle', '循环节'));
  legend.appendChild(legendTag('terminated', '除尽后补零'));
  legend.appendChild(legendTag('stale', '依赖项待重核'));
  wrap.appendChild(legend);

  const title = panel.querySelector('h2');
  panel.insertBefore(wrap, title?.nextSibling ?? panel.firstChild);
}

function metaItem(label: string, value: string): HTMLElement {
  const item = el('div', 'meta-item');
  const l = el('span', 'meta-label');
  l.textContent = label;
  const v = el('code');
  v.textContent = value;
  item.append(l, v);
  return item;
}

function legendTag(kind: string, text: string): HTMLElement {
  const t = el('span', `tag ${kind}`);
  t.textContent = text;
  return t;
}
