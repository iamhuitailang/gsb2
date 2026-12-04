/**
 * 竖式渲染：严格按纸面「厂」字除号与列对齐绘制。
 *
 * 网格列依次为：gutter(除数) | 竖线 | 数字列 0..last（每个逻辑位一列、严格连续）。
 * 小数点不占网格列，而是绝对定位叠加在整数区最后一位与小数区第一位之间，
 * 因此演算行的余数、移下数字、乘积、余数始终逐列连续对齐，不会被小数点挤开。
 * 原题数字（含原有尾零）与“添的 0”用不同配色，循环节、除尽后补零另有标记。
 */
import type { DivisionModel, DivisionStep } from '../engine/division';
import { formatQuotient } from '../engine/division';

export interface RenderOptions {
  revealedCount: number;
  appendLimit: number;
  highlightStep: number | null;
}

const CELL = 34; // 单个逻辑数字列宽
const VBAR = 4; // 竖线列宽

export function renderLongDivision(
  host: HTMLElement,
  model: DivisionModel,
  opts: RenderOptions,
): void {
  host.innerHTML = '';
  const n = model.aDigits.length;
  const lastLogical = Math.max(n - 1, opts.revealedCount - 1, opts.appendLimit);
  const hasFraction = lastLogical >= n;
  const digitColCount = lastLogical + 1;

  // 相对定位舞台：网格正常布局，浮动小数点绝对叠加其上而不占列
  const stage = el('div', 'ld-stage');
  host.appendChild(stage);

  const grid = el('div', 'ld-grid');
  // 列模板：gutter、竖线、再连续放 digitColCount 个等宽数字列
  grid.style.gridTemplateColumns = [
    'auto',
    `${VBAR}px`,
    ...Array.from({ length: digitColCount }, () => `${CELL}px`),
  ].join(' ');

  // 逻辑数字列 -> 网格列号（1 基）：列 1=gutter，列 2=竖线，数字从列 3 起，恒等连续
  const gc = (logical: number): number => 3 + logical;
  const vbarCol = 2;
  const firstDigitCol = 3;
  const lastGridCol = gc(lastLogical);
  let row = 1;
  // ---- 第 1 行：商 ----
  const quotientRow = row++;
  for (let k = 0; k < opts.revealedCount; k++) {
    const step = model.steps[k];
    const cell = el('div', 'ld-cell quotient-cell');
    if (step.leadingZero) cell.classList.add('leading-zero');
    if (step.inCycle) cell.classList.add('in-cycle');
    if (step.cycleRepeat) cell.classList.add('cycle-repeat');
    if (step.afterTermination) cell.classList.add('after-term');
    if (opts.highlightStep === k) cell.classList.add('current');
    cell.textContent = String(step.quotientDigit);
    place(grid, cell, gc(k), quotientRow);
  }

  // ---- 第 2 行：除号横线（厂 的横），横跨所有数字列 ----
  const barRow = row++;
  const bar = el('div', 'ld-hbar');
  placeSpan(grid, bar, firstDigitCol, barRow, lastGridCol - firstDigitCol + 1);

  // ---- 第 3 行：除数 | 竖线 | 被除数 ----
  const dividendRow = row++;
  const gutter = el('div', 'ld-gutter');
  gutter.textContent = String(model.divisor);
  place(grid, gutter, 1, dividendRow);
  for (let k = 0; k <= lastLogical; k++) {
    const cell = el('div', 'ld-cell');
    if (k < n) {
      cell.classList.add('digit-original');
      cell.textContent = model.aDigits[k];
      cell.title = '原题数字（含原题本来就有的 0 / 尾零）';
    } else {
      cell.classList.add('digit-appended', 'ld-placeholder');
      cell.textContent = '0';
      cell.title = '添的 0：原题到这里已经没有数字';
    }
    place(grid, cell, gc(k), dividendRow);
  }

  // ---- 各步演算，每步 3 行 ----
  for (let k = 0; k < opts.revealedCount; k++) {
    renderStep(grid, model.steps[k], gc, row);
    row += 3;
  }

  // 竖线（厂 的竖）：从横线行延伸到最后一行，独占竖线列
  const vbar = el('div', 'ld-vbar');
  vbar.style.gridColumn = String(vbarCol);
  vbar.style.gridRow = `${barRow} / span ${row - barRow}`;
  grid.appendChild(vbar);

  // 小数点：不占网格列，绝对定位到整数/小数分界处（商与被除数两行各一个）。
  // 用渲染后真实单元格的位置定位，确保水平落在两格缝隙、垂直与数字居中对齐。
  stage.appendChild(grid);
  if (hasFraction) {
    const stageBox = stage.getBoundingClientRect();
    // 取整数区最后一位（逻辑列 n-1）在商、被除数两行的单元格作为定位锚点
    const anchorCol = gc(n - 1);
    const placeDot = (gridRow: number, faint: boolean) => {
      const anchor = grid.querySelector<HTMLElement>(
        `.ld-cell[data-row="${gridRow}"][data-col="${anchorCol}"]`,
      );
      if (!anchor) return;
      const box = anchor.getBoundingClientRect();
      const dot = el('div', `ld-float-dot${faint ? ' faint' : ''}`);
      dot.textContent = '.';
      dot.style.left = `${box.right - stageBox.left - 6}px`;
      dot.style.top = `${box.top - stageBox.top}px`;
      stage.appendChild(dot);
    };
    placeDot(quotientRow, false);
    placeDot(dividendRow, true);
  }

  const caption = el('div', 'ld-caption');
  caption.textContent = `当前商：${formatQuotient(model, opts.revealedCount - 1).signedText}${model.sign === -1 ? '（负数，竖式按绝对值演算）' : ''}`;
  host.appendChild(caption);
}

function renderStep(
  grid: HTMLElement,
  step: DivisionStep,
  gc: (logical: number) => number,
  startRow: number,
): void {
  const k = step.column;

  // 行 1：上一步余数（末位到 k-1）+ 移下来的数字（在 k），拼成待除数
  const workingRow = startRow;
  if (step.remainderBefore > 0n) {
    placeNumber(grid, step.remainderBefore, k - 1, workingRow, ['ld-carried'], gc);
  }
  const bring = el('div', 'ld-cell');
  bring.classList.add(step.digitSource === 'appended' ? 'digit-appended' : 'digit-original');
  if (step.inCycle) bring.classList.add('in-cycle');
  if (step.cycleRepeat) bring.classList.add('cycle-repeat');
  if (step.afterTermination) bring.classList.add('after-term');
  bring.textContent = String(step.digit);
  bring.title =
    step.digitSource === 'appended'
      ? '添的 0：原题没有这一位，是演算时补的'
      : '原题移下来的数字（包括原题本来就有的 0）';
  place(grid, bring, gc(k), workingRow);

  // 行 2：乘积，末位对齐到 k；其下画一条横跨整组数字的连续减法横线
  const productRow = startRow + 1;
  const productText = String(step.product);
  placeNumber(grid, step.product, k, productRow, ['ld-product'], gc);
  const prodStart = k - productText.length + 1;
  const subLine = el('div', 'ld-subline');
  placeSpan(grid, subLine, gc(prodStart), productRow, productText.length);

  // 行 3：减后余数，末位对齐到 k
  const remainderRow = startRow + 2;
  placeNumber(
    grid,
    step.remainderAfter,
    k,
    remainderRow,
    step.remainderAfter === 0n ? ['ld-remainder', 'is-zero'] : ['ld-remainder'],
    gc,
  );
}

/** 把一个非负整数逐位放进网格，末位对齐到 endLogical 列 */
function placeNumber(
  grid: HTMLElement,
  value: bigint,
  endLogical: number,
  row: number,
  classes: string[],
  gc: (logical: number) => number,
): void {
  const text = String(value);
  const startLogical = endLogical - text.length + 1;
  for (let i = 0; i < text.length; i++) {
    const cell = el('div', `ld-cell ${classes.join(' ')}`);
    cell.textContent = text[i];
    place(grid, cell, gc(startLogical + i), row);
  }
}

function el(tag: string, className?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function place(grid: HTMLElement, node: HTMLElement, col: number, row: number): void {
  node.style.gridColumn = String(col);
  node.style.gridRow = String(row);
  node.dataset.col = String(col);
  node.dataset.row = String(row);
  grid.appendChild(node);
}

function placeSpan(grid: HTMLElement, node: HTMLElement, col: number, row: number, span: number): void {
  node.style.gridColumn = `${col} / span ${span}`;
  node.style.gridRow = String(row);
  grid.appendChild(node);
}
