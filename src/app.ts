import { layout } from './engine.js';
import type { LayoutResult, PlacedBlock } from './engine.js';
import { charsPerLine, columnWidthMm, lineHeightUnits } from './measure.js';
import type { Block, LessonDoc, PageSetup, SpaceBlock } from './model.js';
import { DEMO_DOC, PAPER_WIDTHS, SAMPLE_DOC, defaultSetup } from './sample.js';

const PX_PER_MM = 2.2;

type DocKey = 'demo' | 'sample';

interface State {
  docKey: DocKey;
  doc: LessonDoc;
  setup: PageSetup;
  paperIdx: 0 | 1;
  selectedId: string | null;
  printCheck: boolean;
}

const state: State = {
  docKey: 'demo',
  doc: structuredClone(DEMO_DOC),
  setup: defaultSetup(PAPER_WIDTHS[0].paperWidthMm),
  paperIdx: 0,
  selectedId: null,
  printCheck: false,
};

let lastLayout: LayoutResult | null = null;

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element ${sel}`);
  return el;
};

const fmt = (x: number): string => (Number.isInteger(x) ? String(x) : x.toFixed(1));

// ---------------- 工具栏 ----------------

function buildToolbar(): void {
  const c = $('#controls');
  c.innerHTML = '';

  const docSel = document.createElement('select');
  docSel.innerHTML = `
    <option value="demo">示范教案（虚构）</option>
    <option value="sample">100格小样（核算用）</option>`;
  docSel.value = state.docKey;
  docSel.onchange = () => {
    state.docKey = docSel.value as DocKey;
    state.doc = structuredClone(state.docKey === 'demo' ? DEMO_DOC : SAMPLE_DOC);
    state.selectedId = null;
    if (state.docKey === 'sample') state.setup.columns = 1;
    buildToolbar();
    syncToolbar();
    refresh();
  };
  c.append(label('文档', docSel));

  const font = document.createElement('input');
  font.type = 'range';
  font.min = '9';
  font.max = '18';
  font.step = '0.5';
  font.value = String(state.setup.fontSizePt);
  font.oninput = () => {
    state.setup.fontSizePt = Number(font.value);
    syncToolbar();
    refresh();
  };
  c.append(label('字级', font));

  const margin = document.createElement('input');
  margin.type = 'range';
  margin.min = '8';
  margin.max = '32';
  margin.step = '1';
  margin.value = String(state.setup.marginMm);
  margin.oninput = () => {
    state.setup.marginMm = Number(margin.value);
    syncToolbar();
    refresh();
  };
  c.append(label('页边距(改行宽)', margin));

  const cols = document.createElement('select');
  cols.innerHTML = `<option value="1">单栏</option><option value="2">双栏</option>`;
  cols.value = String(state.setup.columns);
  cols.onchange = () => {
    state.setup.columns = Number(cols.value) as 1 | 2;
    refresh();
  };
  c.append(label('排练纸', cols));

  const paper = document.createElement('select');
  PAPER_WIDTHS.forEach((p, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = p.name;
    paper.append(o);
  });
  paper.value = String(state.paperIdx);
  paper.onchange = () => {
    state.paperIdx = Number(paper.value) as 0 | 1;
    state.setup.paperWidthMm = PAPER_WIDTHS[state.paperIdx].paperWidthMm;
    syncToolbar();
    refresh();
  };
  c.append(label('纸宽', paper));

  const readout = document.createElement('span');
  readout.className = 'readout';
  readout.id = 'readout';
  c.append(readout);

  const pc = document.createElement('input');
  pc.type = 'checkbox';
  pc.id = 'printCheck';
  pc.onchange = () => {
    state.printCheck = pc.checked;
    refresh();
  };
  c.append(label('打印核对（两种纸宽并列）', pc));

  const printBtn = document.createElement('button');
  printBtn.textContent = '打印';
  printBtn.onclick = () => window.print();
  c.append(printBtn);
}

function label(text: string, el: HTMLElement): HTMLLabelElement {
  const l = document.createElement('label');
  l.append(text, el);
  return l;
}

function syncToolbar(): void {
  const s = state.setup;
  const colMm = columnWidthMm(s);
  $('#readout').textContent =
    `字级 ${s.fontSizePt}pt · 行宽 ${colMm.toFixed(0)}mm ≈ 每行 ${charsPerLine(s)} 字 · ` +
    `行高 ${lineHeightUnits(s).toFixed(1)} 格 · 栏高 ${s.columnHeightUnits} 格`;
}

// ---------------- 纸面渲染 ----------------

function blockText(b: Block): string {
  switch (b.kind) {
    case 'para':
    case 'hint':
    case 'caption':
      return b.text;
    case 'legend':
      return `图例：${b.items.join('　')}`;
    default:
      return '';
  }
}

function renderSheet(
  container: HTMLElement,
  doc: LessonDoc,
  setup: PageSetup,
  heading: string,
  interactive: boolean,
): LayoutResult {
  const res = layout(doc, setup);
  const unitPx = setup.mmPerUnit * PX_PER_MM;
  const colW = columnWidthMm(setup) * PX_PER_MM;
  const gap = setup.columnGapMm * PX_PER_MM;
  const margin = setup.marginMm * PX_PER_MM;
  const colH = setup.columnHeightUnits * unitPx;

  const head = document.createElement('div');
  head.className = 'sheet-head';
  head.textContent = heading;
  const sub = document.createElement('span');
  sub.className = 'sub';
  sub.textContent = `字级 ${setup.fontSizePt}pt · 行宽 ${columnWidthMm(setup).toFixed(0)}mm · ${setup.columns === 1 ? '单栏' : '双栏'}`;
  head.append(sub);
  container.append(head);

  const nPages = Math.max(1, Math.ceil(res.columns.length / setup.columns));
  const pages = document.createElement('div');
  pages.className = 'pages';

  const conflictIds = new Set(res.conflicts.flatMap((c) => c.blockIds));
  const contFrom = new Map(res.continuations.map((c) => [c.fromId, c]));
  const contTo = new Map(res.continuations.map((c) => [c.toId, c]));

  for (let p = 0; p < nPages; p++) {
    const page = document.createElement('div');
    page.className = 'page';
    page.style.width = `${setup.paperWidthMm * PX_PER_MM}px`;
    page.style.height = `${colH + margin * 2}px`;

    for (let ci = 0; ci < setup.columns; ci++) {
      const colIdx = p * setup.columns + ci;
      if (colIdx >= res.columns.length) break;
      const colEl = document.createElement('div');
      colEl.className = 'column';
      colEl.style.setProperty('--unit', `${unitPx}px`);
      colEl.style.left = `${margin + ci * (colW + gap)}px`;
      colEl.style.top = `${margin}px`;
      colEl.style.width = `${colW}px`;
      colEl.style.height = `${colH}px`;

      for (const pl of res.placed.filter((x) => x.column === colIdx)) {
        colEl.append(renderBlock(pl, setup, conflictIds, contFrom, contTo, interactive));
      }
      page.append(colEl);
    }
    pages.append(page);
  }
  container.append(pages);
  return res;
}

function renderBlock(
  pl: PlacedBlock,
  setup: PageSetup,
  conflictIds: Set<string>,
  contFrom: Map<string, { toColumn: number; toId: string }>,
  contTo: Map<string, { fromColumn: number; fromId: string }>,
  interactive: boolean,
): HTMLElement {
  const b = pl.block;
  const el = document.createElement('div');
  const unitPx = setup.mmPerUnit * PX_PER_MM;
  el.className = `blk blk-${b.kind}`;
  el.id = `blk-${b.id}`;
  el.style.top = `${pl.y * unitPx}px`;
  el.style.height = `${pl.height * unitPx}px`;
  el.dataset.bid = b.id;

  if (b.kind === 'space') {
    const saved = b.ideal - pl.height;
    el.classList.add(b.origin);
    el.innerHTML =
      `<span class="tag">${b.origin === 'manual' ? '手工留白' : '自动调整'}</span>` +
      `<span class="nums">${b.label} · 分得 ${fmt(pl.height)} 格` +
      (Math.abs(saved) > 0.049 ? `（${saved > 0 ? '省' : '撑'} ${fmt(Math.abs(saved))} 格）` : '') +
      `</span>` +
      `<div>min ${fmt(b.min)} / 理想 ${fmt(b.ideal)} / max ${fmt(b.max)}` +
      (b.group ? ` · 组「${b.group}」` : '') +
      (b.note ? ` · ${b.note}` : '') +
      `</div>`;
  } else {
    const text = blockText(b);
    const px = setup.fontSizePt * 0.3528 * PX_PER_MM;
    el.innerHTML =
      `<span class="tag">${b.label} · ${fmt(pl.height)}格</span>` +
      (text ? `<span style="font-size:${px.toFixed(1)}px">${text}</span>` : '');
  }

  if (b.locked) el.classList.add('locked');
  if (conflictIds.has(b.id)) el.classList.add('conflict');
  if (state.selectedId === b.id) el.classList.add('selected');

  const cf = contFrom.get(b.id);
  if (cf) {
    const m = document.createElement('span');
    m.className = 'cont from';
    m.textContent = `→ 续见第${cf.toColumn + 1}栏`;
    m.title = '点按跳到续块';
    m.onclick = (ev) => {
      ev.stopPropagation();
      scrollToBlock(cf.toId);
    };
    el.append(m);
  }
  const ct = contTo.get(b.id);
  if (ct) {
    const m = document.createElement('span');
    m.className = 'cont to';
    m.textContent = `← 接自第${ct.fromColumn + 1}栏 · 点按返回`;
    m.title = '点按返回旧栏的上一块';
    m.onclick = (ev) => {
      ev.stopPropagation();
      scrollToBlock(ct.fromId);
    };
    el.append(m);
  }

  if (interactive) {
    el.onclick = () => {
      state.selectedId = state.selectedId === b.id ? null : b.id;
      refresh();
      if (state.selectedId) scrollToBlock(state.selectedId, false);
    };
  }
  return el;
}

function scrollToBlock(id: string, smooth = true): void {
  const el = document.getElementById(`blk-${id}`);
  if (!el) return;
  el.scrollIntoView?.({ behavior: smooth ? 'smooth' : 'auto', block: 'center' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

// ---------------- 侧栏：冲突 / 报表 / 编辑器 ----------------

function renderConflicts(res: LayoutResult): void {
  const box = $('#conflicts');
  if (res.conflicts.length === 0) {
    box.innerHTML = '<h2>冲突</h2><div class="none">✅ 无冲突：留白均在 min–max 内，固定版心与题注距离均满足。</div>';
    return;
  }
  box.innerHTML = `<h2>冲突（${res.conflicts.length}）<span class="hint">已固定的目标不会被悄悄挪动，在这里明示</span></h2>`;
  const ul = document.createElement('ul');
  for (const c of res.conflicts) {
    const li = document.createElement('li');
    li.textContent = c.message;
    li.onclick = () => scrollToBlock(c.blockIds[0] ?? '');
    ul.append(li);
  }
  box.append(ul);
}

function renderReport(res: LayoutResult): void {
  const box = $('#report');
  box.innerHTML = '<h2>留白分配 <span class="hint">点行可定位到纸面；省 = 理想 − 实分</span></h2>';
  res.columns.forEach((col) => {
    const head = document.createElement('div');
    head.className = 'colhead';
    const spaceTotal = col.spaces.reduce((s, x) => s + x.allocated, 0);
    head.innerHTML =
      `第${col.index + 1}栏 <span class="meta">容量 ${fmt(col.capacity)} 格 · 固定 ${fmt(col.fixedTotal)} · ` +
      `留白 ${fmt(spaceTotal)} · 余 ${fmt(col.remainder)}</span>`;
    box.append(head);
    if (col.spaces.length === 0) {
      const d = document.createElement('div');
      d.textContent = '（本栏无留白）';
      box.append(d);
      return;
    }
    const t = document.createElement('table');
    t.className = 'alloc';
    t.innerHTML = '<tr><th>留白</th><th>来源</th><th>组</th><th>min</th><th>理想</th><th>max</th><th>分得</th><th>省</th></tr>';
    for (const s of col.spaces) {
      const tr = document.createElement('tr');
      tr.className = 'space-row' + (state.selectedId === s.id ? ' selected' : '');
      tr.innerHTML =
        `<td>${s.label}</td>` +
        `<td class="origin-${s.origin}">${s.origin === 'manual' ? '手工' : '自动'}</td>` +
        `<td>${s.group ?? '—'}</td>` +
        `<td>${fmt(s.min)}</td><td>${fmt(s.ideal)}</td><td>${fmt(s.max)}</td>` +
        `<td><b>${fmt(s.allocated)}</b></td>` +
        `<td>${s.saved > 0 ? `省 ${fmt(s.saved)}` : s.saved < 0 ? `撑 ${fmt(-s.saved)}` : '—'}</td>`;
      tr.onclick = () => {
        state.selectedId = s.id;
        refresh();
        scrollToBlock(s.id);
      };
      t.append(tr);
    }
    box.append(t);
  });
}

function renderEditor(res: LayoutResult): void {
  const box = $('#editor');
  const id = state.selectedId;
  if (!id) {
    box.innerHTML = '';
    return;
  }
  const b = state.doc.blocks.find((x) => x.id === id);
  if (!b) {
    box.innerHTML = '';
    return;
  }
  const pl = res.placed.find((p) => p.block.id === id);
  box.innerHTML = `<h2>块设置 <span class="hint">${b.label}</span></h2>`;

  const meta = document.createElement('div');
  meta.className = 'row kind';
  meta.textContent =
    `类型 ${b.kind} · 实测高 ${fmt(res.heights.get(b.id) ?? 0)} 格` +
    (pl ? ` · 现处 第${pl.column + 1}栏 ${fmt(pl.y)} 格` : ' · 未排入');
  box.append(meta);

  // 锁定 / 解锁
  const lockRow = document.createElement('div');
  lockRow.className = 'row';
  const lockBtn = document.createElement('button');
  if (b.locked) {
    lockBtn.textContent = `解除固定（现锁于 第${b.locked.column + 1}栏 ${fmt(b.locked.y)} 格）`;
    lockBtn.onclick = () => {
      delete b.locked;
      refresh();
    };
  } else {
    lockBtn.textContent = '锁定到当前版心位置';
    lockBtn.onclick = () => {
      if (pl) {
        b.locked = { column: pl.column, y: pl.y };
        refresh();
      }
    };
  }
  lockRow.append(lockBtn);
  box.append(lockRow);

  // 连续阅读关系
  const chainRow = document.createElement('div');
  chainRow.className = 'row';
  const sel = document.createElement('select');
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '（不接续）';
  sel.append(none);
  for (const other of state.doc.blocks) {
    if (other.id === b.id || other.kind === 'space') continue;
    const o = document.createElement('option');
    o.value = other.id;
    o.textContent = `接自「${other.label}」`;
    sel.append(o);
  }
  sel.value = b.continuesFrom ?? '';
  sel.onchange = () => {
    if (sel.value) b.continuesFrom = sel.value;
    else delete b.continuesFrom;
    refresh();
  };
  chainRow.append(label('连续阅读', sel));
  box.append(chainRow);

  // 留白参数
  if (b.kind === 'space') {
    const row = document.createElement('div');
    row.className = 'row';
    const num = (key: 'min' | 'ideal' | 'max'): HTMLInputElement => {
      const i = document.createElement('input');
      i.type = 'number';
      i.min = '0';
      i.step = '0.5';
      i.value = String(b[key]);
      i.onchange = () => {
        b[key] = Math.max(0, Number(i.value));
        if (b.min > b.ideal) b.ideal = b.min;
        if (b.ideal > b.max) b.max = b.ideal;
        refresh();
      };
      return i;
    };
    row.append(label('min', num('min')), label('理想', num('ideal')), label('max', num('max')));

    const grp = document.createElement('input');
    grp.type = 'text';
    grp.placeholder = '组名（同名一起伸缩）';
    grp.value = b.group ?? '';
    grp.onchange = () => {
      if (grp.value.trim()) b.group = grp.value.trim();
      else delete b.group;
      refresh();
    };
    row.append(label('组', grp));

    const origin = document.createElement('select');
    origin.innerHTML = `<option value="manual">手工留的</option><option value="auto">自动调整</option>`;
    origin.value = b.origin;
    origin.onchange = () => {
      (b as SpaceBlock).origin = origin.value as 'manual' | 'auto';
      refresh();
    };
    row.append(label('来源', origin));
    box.append(row);
  }

  // 题注距离限制
  if (b.kind === 'caption') {
    const row = document.createElement('div');
    row.className = 'row';
    const i = document.createElement('input');
    i.type = 'number';
    i.min = '0';
    i.step = '1';
    i.value = String(b.maxDistance);
    i.onchange = () => {
      b.maxDistance = Math.max(0, Number(i.value));
      refresh();
    };
    row.append(label('题注离图不超过（格）', i));
    box.append(row);
  }
}

// ---------------- 主刷新 ----------------

function refresh(): void {
  const area = $('#paperArea');
  area.innerHTML = '';

  if (state.docKey === 'sample') {
    const note = document.createElement('div');
    note.className = 'sample-note';
    note.textContent =
      '小样手算：可用 100 格，三个已知块高 30+45+15=90，留白理想 10+8=18 → 共需省 8；' +
      '两段同属「讲解」组同步等分 → 留白① 10→6（省4）、留白② 8→4（省4），栏内正好排满。' +
      '可用 npm run verify 复核。';
    area.append(note);
  }

  if (state.printCheck) {
    // 打印核对：两种纸宽并列输出
    PAPER_WIDTHS.forEach((p, i) => {
      const setup: PageSetup = { ...state.setup, paperWidthMm: p.paperWidthMm };
      const res = renderSheet(area, state.doc, setup, `${state.doc.title} — ${p.name}`, i === state.paperIdx);
      if (i === state.paperIdx) lastLayout = res;
    });
  } else {
    lastLayout = renderSheet(area, state.doc, state.setup, state.doc.title, true);
  }

  const res = lastLayout;
  if (!res) return;
  renderConflicts(res);
  renderReport(res);
  renderEditor(res);
}

buildToolbar();
syncToolbar();
refresh();
