import type { Store } from '../domain/store';
import type { MarkVerdict, SideId } from '../domain/types';
import type { Candidate } from '../domain/seam';
import { SIDE_IDS } from '../domain/types';

type AppState = ReturnType<Store['getState']>;

const SIDE_NAME: Record<SideId, string> = { N: '上边', E: '右边', S: '下边', W: '左边' };
const VERDICT_LABEL: Record<MarkVerdict, string> = {
  aligned: '记号对齐',
  contradiction: '间距矛盾',
  unknown: '未知（缺口/未覆盖）',
};
const VERDICT_COLOR: Record<MarkVerdict, string> = {
  aligned: '#16a34a',
  contradiction: '#dc2626',
  unknown: '#ca8a04',
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function edgeSummary(side: SideId, length: number, marks: number[], gaps: { from: number; to: number }[]): string {
  const gapText = gaps.length ? `，缺口 ${gaps.map((g) => `[${g.from},${g.to})`).join(' ')}` : '';
  return `${SIDE_NAME[side]} 长${length}格，记号@${marks.length ? marks.join(',') : '无'}${gapText}`;
}

export function renderPanel(root: HTMLElement, state: AppState, store: Store): void {
  root.innerHTML = '';

  // ---- 顶部操作 ----
  const toolbar = h('div', 'toolbar');
  const presetBtn = h('button', 'primary', '载入固定样例（三段·末端差两格）');
  presetBtn.addEventListener('click', () => store.loadPreset());
  const resetBtn = h('button', undefined, '重置全部');
  resetBtn.addEventListener('click', () => store.reset());
  toolbar.append(presetBtn, resetBtn);
  root.appendChild(toolbar);

  if (state.notice) {
    const notice = h('div', 'notice');
    notice.textContent = state.notice;
    root.appendChild(notice);
  }

  // ---- 残片清单与边数据 ----
  const fragSec = h('section', 'panel-section');
  fragSec.appendChild(h('h2', undefined, '残片与待接边（记号位置从边头量起，黑点即边头）'));
  for (const f of state.fragments) {
    const card = h('div', 'frag-card' + (state.selectedId === f.spec.id ? ' selected' : ''));
    const head = h('div', 'frag-head', `${f.spec.label}（${f.spec.id}） ${f.spec.width}×${f.spec.height}格，转向 ${f.pose.rotation * 90}°`);
    card.appendChild(head);
    const edgeList = h('ul', 'edge-list');
    for (const side of SIDE_IDS) {
      const e = f.spec.edges[side];
      const li = h('li');
      li.textContent = edgeSummary(side, e.length, e.marks, e.gaps);
      edgeList.appendChild(li);
    }
    card.appendChild(edgeList);
    const btnRow = h('div', 'btn-row');
    const rotL = h('button', undefined, '↺ 左转90°');
    rotL.addEventListener('click', () => store.rotate(f.spec.id, -1));
    const rotR = h('button', undefined, '右转90° ↻');
    rotR.addEventListener('click', () => store.rotate(f.spec.id, 1));
    btnRow.append(rotL, rotR);
    card.appendChild(btnRow);
    fragSec.appendChild(card);
  }
  root.appendChild(fragSec);

  // ---- 试接区 ----
  const trialSec = h('section', 'panel-section');
  trialSec.appendChild(h('h2', undefined, '试接核对'));
  trialSec.appendChild(h('p', 'hint', '在画布上依次点击两片残片的边即可试接；也可以用下面的下拉框选边。拖动残片靠近会实时重算。'));
  renderTrialControls(trialSec, state, store);
  root.appendChild(trialSec);

  // ---- 已确认接缝 ----
  const seamSec = h('section', 'panel-section');
  seamSec.appendChild(h('h2', undefined, `已确认接缝（${state.seams.length}）`));
  if (state.seams.length === 0) {
    seamSec.appendChild(h('p', 'hint', '尚无确认接缝。'));
  } else {
    for (const seam of state.seams) {
      const a = state.fragments.find((f) => f.spec.id === seam.fragmentA)!;
      const b = state.fragments.find((f) => f.spec.id === seam.fragmentB)!;
      const row = h('div', 'seam-row');
      const info = h('div');
      info.innerHTML = `<strong>${a.spec.label}·${SIDE_NAME[seam.sideA]}</strong> ↔ <strong>${b.spec.label}·${SIDE_NAME[seam.sideB]}</strong><br>
        <span class="hint">错位 offset=${seam.offset}格 · ${seam.alignedCount} 对记号对齐</span>`;
      const del = h('button', 'danger', '拆除');
      del.addEventListener('click', () => store.removeSeam(seam.id));
      row.append(info, del);
      seamSec.appendChild(row);
    }
  }
  root.appendChild(seamSec);

  // ---- 图例 ----
  const legend = h('section', 'panel-section legend');
  legend.appendChild(h('h2', undefined, '图例'));
  for (const v of ['aligned', 'contradiction', 'unknown'] as MarkVerdict[]) {
    const row = h('div', 'legend-row');
    const dot = h('span', 'legend-dot');
    dot.style.borderColor = VERDICT_COLOR[v];
    dot.textContent = v === 'aligned' ? '✓' : v === 'contradiction' ? '✗' : '?';
    dot.style.color = VERDICT_COLOR[v];
    row.append(dot, h('span', undefined, VERDICT_LABEL[v]));
    legend.appendChild(row);
  }
  const orange = h('div', 'legend-row');
  const dash = h('span', 'legend-dash');
  orange.append(dash, h('span', undefined, '橙色虚线：该边没有被另一片覆盖的部分（未覆盖格数）'));
  legend.appendChild(orange);
  root.appendChild(legend);
}

function sideOptions(fragments: AppState['fragments'], selectedFrag: string | null, selectedSide: SideId | null): HTMLSelectElement {
  const sel = h('select');
  sel.appendChild(new Option('— 选择一条边 —', ''));
  for (const f of fragments) {
    for (const side of SIDE_IDS) {
      const opt = new Option(`${f.spec.label} · ${SIDE_NAME[side]}`, `${f.spec.id}:${side}`);
      sel.appendChild(opt);
    }
  }
  if (selectedFrag && selectedSide) sel.value = `${selectedFrag}:${selectedSide}`;
  return sel;
}

function renderTrialControls(container: HTMLElement, state: AppState, store: Store): void {
  const t = state.trial;
  const pickerRow = h('div', 'picker-row');
  const selA = sideOptions(state.fragments, t?.aId ?? null, t?.sideA ?? null);
  const selB = sideOptions(state.fragments, t?.bId ?? null, t?.sideB ?? null);
  const goBtn = h('button', 'primary', '开始试接');
  const closeBtn = h('button', undefined, '结束试接');
  pickerRow.append(selA, h('span', undefined, '↔'), selB, goBtn, closeBtn);
  container.appendChild(pickerRow);

  function readPair(): [string, SideId, string, SideId] | null {
    const [aId, sa] = selA.value.split(':');
    const [bId, sb] = selB.value.split(':');
    if (!aId || !bId || aId === bId) return null;
    return [aId, sa as SideId, bId, sb as SideId];
  }

  goBtn.addEventListener('click', () => {
    const pair = readPair();
    if (!pair) {
      store.setNotice('请选择两片不同残片上的各一条边');
      return;
    }
    store.startTrial(pair[0], pair[2], pair[1], pair[3]);
  });
  closeBtn.addEventListener('click', () => store.clearTrial());

  if (!t) return;

  const fa = state.fragments.find((f) => f.spec.id === t.aId)!;
  const fb = state.fragments.find((f) => f.spec.id === t.bId)!;

  if (t.sameGroup) {
    const warn = h('div', 'warn-box');
    warn.innerHTML = `<strong>回接检查：</strong>${fa.spec.label} 与 ${fb.spec.label} 已经是同一整体。`;
    container.appendChild(warn);
    if (t.path) {
      const path = h('div', 'path-box');
      path.innerHTML = `已有接缝路径：${t.path.fragments
        .map((id) => state.fragments.find((f) => f.spec.id === id)!.spec.label)
        .join(' → ')}（共 ${t.path.seams.length} 条已确认接缝）`;
      container.appendChild(path);
    }
    if (!t.rotationMatches) {
      container.appendChild(h('div', 'warn-box', '当前两边没有面对面（朝向不一致），先把残片转向再靠近。'));
    }
  }

  // ---- 当前摆位核对摘要 ----
  const a = t.analysis;
  const summary = h('div', 'summary-box');
  const viable = t.rotationMatches && a.viable && a.hasAlignment;
  summary.classList.add(viable ? 'ok' : 'bad');
  summary.innerHTML = `
    <div><strong>当前摆位</strong>（边头错位 offset=${t.actualOffset} 格${t.rotationMatches ? '' : '，边未面对面'}）</div>
    <div class="stat-row">
      <span style="color:${VERDICT_COLOR.aligned}">✓ 对齐 ${a.alignedCount}</span>
      <span style="color:${VERDICT_COLOR.contradiction}">✗ 矛盾 ${a.contradictionCount}</span>
      <span style="color:${VERDICT_COLOR.unknown}">? 未知 ${a.unknownCount}</span>
      <span style="color:#f97316">未覆盖 A ${a.uncoveredA}格 / B ${a.uncoveredB}格</span>
    </div>`;
  container.appendChild(summary);

  // 逐点明细
  const detail = h('details', 'detail-box');
  detail.appendChild(h('summary', undefined, '接缝逐点明细'));
  const table = h('table');
  table.innerHTML = '<thead><tr><th>接缝坐标</th><th>A 边</th><th>B 边</th><th>判定</th></tr></thead>';
  const tbody = h('tbody');
  for (const p of a.points) {
    const tr = h('tr');
    tr.innerHTML = `<td>${p.s}</td><td>${p.aMark ? '有记号' : p.gap ? '缺口' : '空白'}</td><td>${
      p.bMark ? '有记号' : p.gap ? '缺口' : '空白'
    }</td><td style="color:${VERDICT_COLOR[p.verdict]};font-weight:700">${VERDICT_LABEL[p.verdict]}</td>`;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  detail.appendChild(table);
  container.appendChild(detail);

  // 同组回接：末端差
  if (t.sameGroup && t.rotationMatches) {
    const viableCands = t.candidates.filter((c) => c.viable && c.hasAlignment);
    const residual = h('div', 'warn-box');
    if (viableCands.length === 0) {
      residual.textContent = `当前边头错开 ${t.actualOffset} 格，且不存在无矛盾摆法——这条回接缝无法合拢。`;
    } else {
      const nearest = [...viableCands].sort(
        (x, y) => Math.abs(x.offset - t.actualOffset) - Math.abs(y.offset - t.actualOffset),
      )[0];
      const delta = Math.abs(nearest.offset - t.actualOffset);
      residual.textContent = `末端差 ${delta} 格（当前 offset=${t.actualOffset}，最近的无矛盾摆法 offset=${nearest.offset}）。`;
    }
    container.appendChild(residual);
  }

  // ---- 候选摆法 ----
  const candSec = h('div');
  candSec.appendChild(h('h3', undefined, `候选摆法（${t.candidates.length} 种错位，重复记号会产生多个可接位置）`));
  const viableList = t.candidates.filter((c) => c.viable);
  const badList = t.candidates.filter((c) => !c.viable);
  const renderCand = (c: Candidate): HTMLElement => {
    const row = h('div', 'cand-row' + (c.offset === t.actualOffset && t.rotationMatches ? ' current' : ''));
    const tag = c.hasAlignment ? '可接' : '无对齐';
    row.innerHTML = `<span class="cand-tag ${c.hasAlignment ? 'tag-ok' : 'tag-warn'}">${tag}</span>
      offset=${c.offset}格 · ✓${c.alignedCount} ?${c.unknownCount} · 未覆盖 A${c.uncoveredA}/B${c.uncoveredB}`;
    const use = h('button', undefined, t.sameGroup ? '查看摆位' : '采用并贴合');
    use.addEventListener('click', () => store.applyCandidate(c));
    row.appendChild(use);
    return row;
  };
  viableList.forEach((c) => candSec.appendChild(renderCand(c)));
  if (badList.length) {
    const fold = h('details');
    fold.appendChild(h('summary', undefined, `有间距矛盾的摆法（${badList.length} 种，点开查看）`));
    badList.forEach((c) => fold.appendChild(renderCand(c)));
    candSec.appendChild(fold);
  }
  container.appendChild(candSec);

  // ---- 确认按钮 ----
  const confirmRow = h('div', 'btn-row');
  const confirmBtn = h('button', 'primary big', '✓ 确认这条接缝，接成整体');
  confirmBtn.addEventListener('click', () => store.confirmSeam());
  confirmRow.appendChild(confirmBtn);
  container.appendChild(confirmRow);
}
