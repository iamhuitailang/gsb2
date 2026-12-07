// 表格视图、冲突明细、两次快照对齐比较。表格是所有悬停数值的可达兜底。

import type { CompareRow, LayoutResult, Piece, Snapshot } from '../demo/types.js';
import { clear, dom, fmt } from './dom.js';

export function renderPieceTable(container: HTMLElement, pieces: Piece[]): void {
  clear(container);
  const table = dom('table', 'data');
  const thead = dom('thead');
  const headRow = dom('tr');
  for (const h of ['片段', '旧编号', '段内起点 u', '段内终点 u', '材料区间', '原长', '现长', '应变', '事件履历']) {
    const th = dom('th', h === '原长' || h === '现长' ? 'num' : undefined, h);
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = dom('tbody');
  for (const p of pieces) {
    const tr = dom('tr');
    const idCell = dom('td');
    const pill = dom('span', 'pill', p.pieceId);
    pill.style.background = `var(--series-${p.colorSlot})`;
    idCell.append(pill);
    tr.append(idCell);
    tr.append(
      cell(p.segmentLabel),
      cell(fmt(p.segU0, 2), true),
      cell(fmt(p.segU1, 2), true),
      cell(`${fmt(p.u0, 2)} → ${fmt(p.u1, 2)}`, true),
      cell(fmt(p.originalLength), true),
      cell(fmt(p.length), true),
      cell(`${fmt(p.strain * 100, 2)}%`, true),
      cell(p.events.length ? p.events.join(' → ') : '—'),
    );
    tbody.append(tr);
  }
  table.append(tbody);
  container.append(table);
}

function cell(text: string, numeric = false): HTMLElement {
  return dom('td', numeric ? 'num' : undefined, text);
}

export function renderConflictPanel(
  container: HTMLElement,
  layout: LayoutResult,
  pieces: Piece[],
): void {
  clear(container);
  if (layout.conflicts.length === 0) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const conflict = layout.conflicts[0];
  container.classList.toggle('slack', conflict.kind === 'slack');

  const title = dom('p', 'conflict-title');
  title.append(dom('span', 'dot'));
  title.append(
    document.createTextNode(
      conflict.kind === 'overflow'
        ? `长度要求冲突：两夹点间要求 ${fmt(conflict.required)}，间距只有 ${fmt(conflict.available)}，放不下 ${fmt(conflict.gap)}`
        : `约束留空：两夹点间要求 ${fmt(conflict.required)}，间距 ${fmt(conflict.available)}，剩 ${fmt(-conflict.gap)} 没有材料可填`,
    ),
  );
  container.append(title);

  // 逐截明细
  const detail = dom('table', 'conflict-table');
  const head = dom('tr');
  for (const h of ['夹点间各截', '材料区间 u', '原始长度', '要求实际长度', '当前应变']) {
    head.append(dom('th', h.includes('长度') || h.includes('应变') ? 'num' : undefined, h));
  }
  detail.append(head);
  const middle = pieces.filter((p) => p.u1 > conflict.u0 + 1e-9 && p.u0 < conflict.u1 - 1e-9);
  for (const p of middle) {
    const tr = dom('tr');
    tr.append(
      dom('td', undefined, `${p.pieceId}（${p.segmentLabel}）`),
      dom('td', 'num', `${fmt(p.u0, 1)} → ${fmt(p.u1, 1)}`),
      dom('td', 'num', fmt(p.originalLength)),
      dom('td', 'num', fmt(p.length)),
      dom('td', 'num', `${fmt(p.strain * 100, 1)}%`),
    );
    detail.append(tr);
  }
  const sumRow = dom('tr');
  sumRow.append(
    dom('td', undefined, '合计'),
    dom('td'),
    dom('td', 'num', fmt(middle.reduce((s, p) => s + p.originalLength, 0))),
    dom('td', 'num', fmt(conflict.required)),
    dom('td'),
  );
  detail.append(sumRow);
  const gapRow = dom('tr');
  gapRow.append(
    dom('td', undefined, conflict.kind === 'overflow' ? '超出间距' : '空余间距'),
    dom('td'),
    dom('td'),
    dom('td', 'num', fmt(Math.abs(conflict.gap))),
    dom('td'),
  );
  detail.append(gapRow);
  container.append(detail);
}

export function renderCompare(
  card: HTMLElement,
  view: HTMLElement,
  summary: HTMLElement,
  a: Snapshot | null,
  b: Snapshot | null,
  rows: CompareRow[] | null,
): void {
  if (!a || !b || !rows) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  clear(summary);
  clear(view);

  const metrics = dom('div', 'compare-metrics');
  metrics.append(
    metricTile(`快照 A：${a.name}`, `总长 ${fmt(a.totalLength)}`, `事件 ${a.eventOrder.join('→') || '无'}`),
    metricTile(`快照 B：${b.name}`, `总长 ${fmt(b.totalLength)}`, `事件 ${b.eventOrder.join('→') || '无'}`),
    metricTile(
      '总长差 B − A',
      fmt(b.totalLength - a.totalLength),
      `原长同为 ${fmt(a.totalOriginal)}`,
    ),
  );
  summary.append(metrics);

  // 对齐条：同一材料坐标区间，上下两条按相同比例尺画 A/B 现长
  const maxLen = Math.max(...rows.map((r) => Math.max(r.lengthA, r.lengthB)));
  const wrap = dom('div');
  const headRow = dom('div', 'compare-bar-row');
  headRow.append(dom('span', 'compare-name', '材料区间 u'), dom('span', 'muted', 'A 现长'), dom('span', 'muted', 'B 现长'));
  wrap.append(headRow);

  const table = dom('table', 'data');
  table.style.marginTop = '12px';
  const trh = dom('tr');
  for (const h of ['材料区间', '身份', 'A 现长', 'B 现长', 'B−A']) {
    trh.append(dom('th', h.includes('现长') || h.includes('B−A') ? 'num' : undefined, h));
  }
  table.append(trh);

  for (const r of rows) {
    const barRow = dom('div', 'compare-bar-row');
    barRow.append(dom('span', 'compare-name', `${fmt(r.u0, 1)}–${fmt(r.u1, 1)}`));
    barRow.append(compareTrack(r.lengthA, maxLen, r.identityA, a.name, r.slotA));
    barRow.append(compareTrack(r.lengthB, maxLen, r.identityB, b.name, r.slotB));
    wrap.append(barRow);

    const tr = dom('tr');
    tr.append(
      dom('td', undefined, `${fmt(r.u0, 2)} → ${fmt(r.u1, 2)}`),
      dom('td', undefined, r.identityA === r.identityB ? r.identityA : `${r.identityA}/${r.identityB}`),
      dom('td', 'num', fmt(r.lengthA)),
      dom('td', 'num', fmt(r.lengthB)),
      dom('td', 'num', fmt(r.delta)),
    );
    tr.querySelector('td:last-child')!.classList.add(r.delta >= 0 ? 'delta-pos' : 'delta-neg');
    table.append(tr);
  }
  view.append(wrap, table);
}

function metricTile(label: string, value: string, sub: string): HTMLElement {
  const tile = dom('div', 'stat-tile');
  tile.append(dom('div', 'stat-label', label), dom('div', 'stat-value', value), dom('div', 'stat-sub', sub));
  return tile;
}

function compareTrack(len: number, maxLen: number, identity: string, snapName: string, slot: number): HTMLElement {
  const track = dom('div', 'compare-track');
  track.title = `${snapName}：${identity} 现长 ${fmt(len)}`;
  const fill = dom('div', 'compare-fill');
  fill.style.width = `${Math.max(2, (len / maxLen) * 100)}%`;
  fill.style.background = `var(--series-${slot})`;
  track.append(fill);
  const label = dom('span', 'muted', fmt(len));
  label.style.position = 'absolute';
  label.style.right = '6px';
  label.style.top = '1px';
  label.style.color = 'var(--text-secondary)';
  track.append(label);
  return track;
}
