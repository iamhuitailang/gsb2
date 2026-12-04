import type {
  Div,
  GroupInfo,
  MarkStack,
  RowId,
  ScoreState,
} from './model.ts';
import {
  groupsOf,
  isOnGrid,
  mergedStrikes,
  PART_LABELS,
  slotTicksOf,
  tickToBeatText,
  TICKS_PER_BEAT,
  totalTicks,
  validateRedivision,
} from './model.ts';

const BEAT_WIDTH = 132; // px，每拍固定宽，三行天然按绝对 tick 纵向对齐
const ROW_COLORS = ['#e0654e', '#3d9be0', '#46b87a'];

export interface UiCallbacks {
  onToggleMark: (row: RowId, tick: number) => void;
  onRedivide: (
    row: RowId,
    beatIndex: number,
    newDiv: Div,
    newSpan: 1 | 2,
    mode: 'keep' | 'snap',
  ) => void;
  onRevertStack: (stack: MarkStack, originalTick: number) => void;
  onSnapOffGrid: (row: RowId, tick: number) => void;
  onSetMeter: (measureIndex: number, numerator: number) => void;
  onRepeatMeasure: (measureIndex: number) => void;
  onUndo: () => void;
  onPlayPause: () => void;
  onSeek: (tick: number) => void;
  onCopyRow: (row: RowId) => void;
  onCopyAll: () => void;
  onLoadPreset: (id: string) => void;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

function divLabel(g: GroupInfo): string {
  if (g.span === 2) return '跨拍三 ÷3';
  if (g.div === 1) return '整拍';
  return `÷${g.div}`;
}

export class AppUi {
  private root: HTMLElement;
  private cb: UiCallbacks;
  private state: ScoreState | null = null;
  private stacks: MarkStack[] = [];
  private seekMode = false;
  private popover: HTMLElement | null = null;

  readonly playBtn: HTMLButtonElement;
  readonly tempoInput: HTMLInputElement;
  readonly tempoLabel: HTMLElement;
  readonly seekBtn: HTMLButtonElement;
  readonly undoBtn: HTMLButtonElement;

  private playhead: HTMLElement | null = null;
  private scrollBody: HTMLElement | null = null;
  private flashTimers = new Map<string, number>();

  constructor(root: HTMLElement, cb: UiCallbacks) {
    this.root = root;
    this.cb = cb;
    this.root.classList.add('pg-app');
    this.root.innerHTML = '';
    this.root.appendChild(this.buildToolbar());
    const playControls = this.root.querySelector('[data-play-controls]')!;
    this.playBtn = playControls.querySelector('[data-play]') as HTMLButtonElement;
    this.tempoInput = playControls.querySelector('[data-tempo]') as HTMLInputElement;
    this.tempoLabel = playControls.querySelector('[data-tempo-label]')!;
    this.seekBtn = this.root.querySelector('[data-seek-mode]') as HTMLButtonElement;
    this.undoBtn = this.root.querySelector('[data-undo]') as HTMLButtonElement;

    this.tempoInput.addEventListener('input', () => {
      this.tempoLabel.textContent = `${this.tempoInput.value} BPM`;
    });
    this.seekBtn.addEventListener('click', () => {
      this.seekMode = !this.seekMode;
      this.seekBtn.classList.toggle('active', this.seekMode);
      this.root.classList.toggle('seek-mode', this.seekMode);
    });
    // 捕获阶段先判断：点击落在弹层外就关掉。锚点自己的处理器随后再开新层，
    // 这样"换层"在同一次点击里完成，不会被冒泡时序干扰。
    document.addEventListener('click', (e) => {
      if (!this.popover) return;
      const target = e.target as HTMLElement;
      if (!this.popover.contains(target)) this.closePopover();
    }, true);
  }

  // ------------------------------------------------------------------ 工具栏
  private buildToolbar(): HTMLElement {
    const bar = h('div', 'pg-toolbar');

    const presetGroup = h('div', 'pg-group');
    presetGroup.appendChild(h('span', 'pg-group-label', '短谱'));
    const presetSelect = h('select', 'pg-select') as HTMLSelectElement;
    presetSelect.dataset.preset = '';
    presetGroup.appendChild(presetSelect);
    bar.appendChild(presetGroup);

    const editGroup = h('div', 'pg-group');
    const undo = h('button', 'pg-btn', '撤销') as HTMLButtonElement;
    undo.dataset.undo = '';
    undo.disabled = true;
    undo.addEventListener('click', () => this.cb.onUndo());
    editGroup.appendChild(undo);
    const copyAll = h('button', 'pg-btn', '复制三行拍位');
    copyAll.addEventListener('click', () => this.cb.onCopyAll());
    editGroup.appendChild(copyAll);
    bar.appendChild(editGroup);

    const playGroup = h('div', 'pg-group');
    playGroup.dataset.playControls = '';
    const play = h('button', 'pg-btn pg-btn-primary', '▶ 播放') as HTMLButtonElement;
    play.dataset.play = '';
    playGroup.appendChild(play);
    const tempoWrap = h('label', 'pg-tempo');
    tempoWrap.appendChild(h('span', '', '慢速'));
    const tempo = h('input', '') as HTMLInputElement;
    tempo.type = 'range';
    tempo.min = '30';
    tempo.max = '120';
    tempo.value = '60';
    tempo.dataset.tempo = '';
    tempoWrap.appendChild(tempo);
    const tempoLabel = h('span', 'pg-tempo-value', '60 BPM');
    tempoLabel.dataset.tempoLabel = '';
    tempoWrap.appendChild(tempoLabel);
    playGroup.appendChild(tempoWrap);
    bar.appendChild(playGroup);

    const modeGroup = h('div', 'pg-group');
    const seek = h('button', 'pg-btn', '单击跳转：关') as HTMLButtonElement;
    seek.dataset.seekMode = '';
    modeGroup.appendChild(seek);
    bar.appendChild(modeGroup);

    return bar;
  }

  setPresets(presets: Array<{ id: string; name: string }>): void {
    const select = this.root.querySelector('[data-preset]') as HTMLSelectElement;
    select.innerHTML = '';
    for (const p of presets) {
      const opt = h('option', '', p.name) as HTMLOptionElement;
      opt.value = p.id;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => this.cb.onLoadPreset(select.value));
  }

  setUndoEnabled(enabled: boolean): void {
    this.undoBtn.disabled = !enabled;
  }

  setPlaying(playing: boolean): void {
    this.playBtn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
  }

  // ------------------------------------------------------------------ 渲染
  render(state: ScoreState, stacks: MarkStack[]): void {
    this.state = state;
    this.stacks = stacks;
    this.closePopover();

    const old = this.root.querySelector('.pg-score');
    if (old) old.remove();
    const oldList = this.root.querySelector('.pg-strike-list');
    if (oldList) oldList.remove();

    const score = h('div', 'pg-score');
    const scroll = h('div', 'pg-scroll');
    const total = totalTicks(state);
    scroll.style.width = `${(total / TICKS_PER_BEAT) * BEAT_WIDTH}px`;
    this.scrollBody = scroll;

    scroll.appendChild(this.buildRuler(state));
    for (let row = 0 as RowId; row < 3; row = (row + 1) as RowId) {
      scroll.appendChild(this.buildLane(state, row));
    }
    this.playhead = h('div', 'pg-playhead');
    this.playhead.style.display = 'none';
    scroll.appendChild(this.playhead);

    score.appendChild(scroll);
    this.root.appendChild(score);
    this.root.appendChild(this.buildStrikeList(state));
  }

  private buildRuler(state: ScoreState): HTMLElement {
    const ruler = h('div', 'pg-ruler');
    let beatCursor = 0;
    state.measures.forEach((m, mi) => {
      const cell = h('div', 'pg-measure-cell');
      cell.style.width = `${m.numerator * BEAT_WIDTH}px`;
      const head = h('div', 'pg-measure-head');
      const sig = h('button', 'pg-meter', `${m.numerator}/4`);
      sig.title = '点击改拍号';
      sig.addEventListener('click', () => {
        this.openMeterPopover(sig, mi, m.numerator);
      });
      head.appendChild(sig);
      const repeat = h('button', 'pg-mini-btn', '⧉ 重复本小节');
      repeat.title = '复制本小节到后面，后段整体平移';
      repeat.addEventListener('click', () => {
        this.cb.onRepeatMeasure(mi);
      });
      head.appendChild(repeat);
      cell.appendChild(head);

      const beats = h('div', 'pg-beat-ticks');
      for (let i = 0; i < m.numerator; i++) {
        const tick = h('div', 'pg-beat-tick', `${beatCursor + i + 1}`);
        tick.style.width = `${BEAT_WIDTH}px`;
        beats.appendChild(tick);
      }
      cell.appendChild(beats);
      ruler.appendChild(cell);
      beatCursor += m.numerator;
    });
    return ruler;
  }

  private buildLane(state: ScoreState, row: RowId): HTMLElement {
    const lane = h('div', 'pg-lane');
    lane.style.setProperty('--row-color', ROW_COLORS[row]);
    const label = h('div', 'pg-lane-label');
    label.appendChild(h('div', 'pg-lane-name', `声部 ${PART_LABELS[row]}`));
    const copy = h('button', 'pg-mini-btn', '复制拍位');
    copy.addEventListener('click', () => this.cb.onCopyRow(row));
    label.appendChild(copy);
    lane.appendChild(label);

    const track = h('div', 'pg-track');
    for (const g of groupsOf(state, row)) {
      track.appendChild(this.buildGroup(state, row, g));
    }
    lane.appendChild(track);

    track.addEventListener('click', (e) => {
      const slotEl = (e.target as HTMLElement).closest('[data-tick]') as HTMLElement | null;
      if (!slotEl || !this.state) return;
      const tick = Number(slotEl.dataset.tick);
      if (this.seekMode) {
        this.cb.onSeek(tick);
        return;
      }
      if (slotEl.classList.contains('pg-slot-offgrid')) {
        // 离格记号：点击给出贴回 / 删除选择，而不是直接删
        this.openOffGridPopover(slotEl as HTMLElement, row, tick);
        return;
      }
      this.cb.onToggleMark(row, tick);
    });
    return lane;
  }

  private buildGroup(state: ScoreState, row: RowId, g: GroupInfo): HTMLElement {
    const group = h('div', g.span === 2 ? 'pg-group pg-group-span2' : 'pg-group');
    group.style.width = `${g.span * BEAT_WIDTH}px`;

    const head = h('button', 'pg-group-head', divLabel(g));
    head.title = '点击修改分法';
    head.addEventListener('click', () => {
      this.openDivPopover(head, state, row, g);
    });
    group.appendChild(head);

    const cells = h('div', 'pg-cells');
    cells.style.gridTemplateColumns = `repeat(${g.div}, 1fr)`;
    const slots = slotTicksOf(g);
    for (let i = 0; i < g.div; i++) {
      const tick = slots[i];
      const cell = h('div', 'pg-cell');
      const slot = h('div', 'pg-slot');
      slot.dataset.tick = String(tick);
      slot.dataset.row = String(row);
      if (state.marks[row].has(tick)) slot.classList.add('has-mark');
      const stack = this.stacks.find((s) => s.row === row && s.tick === tick);
      if (stack) {
        const badge = h('span', 'pg-stack-badge', String(stack.originals.length));
        badge.title = `有 ${stack.originals.length} 个记号贴到了这里，点击可退回`;
        slot.appendChild(badge);
        slot.classList.add('has-stack');
        // 堆叠格点击打开退回弹层；阻止冒泡，避免 track 委托把它当成普通放/收记号
        slot.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openStackPopover(slot, stack);
        });
      }
      cell.appendChild(slot);
      cells.appendChild(cell);
    }
    group.appendChild(cells);

    // 离格记号（keep 模式下脱离格线的记号），按绝对位置浮在组上方
    for (const tick of [...state.marks[row]].sort((a, b) => a - b)) {
      if (tick >= g.startTick && tick < g.endTick && !isOnGrid(state, row, tick)) {
        const off = h('div', 'pg-offgrid');
        off.dataset.tick = String(tick);
        const pct = ((tick - g.startTick) / (g.endTick - g.startTick)) * 100;
        off.style.left = `${pct}%`;
        off.title = `离格记号 ${tickToBeatText(tick)}`;
        // 阻止冒泡到 track 的格位委托，否则重渲染会把弹层冲掉
        off.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openOffGridPopover(off, row, tick);
        });
        group.appendChild(off);
      }
    }
    return group;
  }

  private buildStrikeList(state: ScoreState): HTMLElement {
    const wrap = h('div', 'pg-strike-list');
    wrap.appendChild(h('div', 'pg-strike-title', '合拍结果（按绝对时刻合并，同 tick 只报一回）'));
    const list = h('div', 'pg-strike-rows');
    const strikes = mergedStrikes(state);
    if (strikes.length === 0) {
      list.appendChild(h('div', 'pg-strike-empty', '还没有记号，点击格子放置'));
    }
    for (const s of strikes) {
      const item = h('div', 'pg-strike-item');
      const dot = h('span', 'pg-strike-dots');
      for (const r of s.rows) {
        const d = h('span', 'pg-strike-dot');
        d.style.background = ROW_COLORS[r];
        d.textContent = PART_LABELS[r];
        dot.appendChild(d);
      }
      item.appendChild(dot);
      item.appendChild(h('span', 'pg-strike-time', `${tickToBeatText(s.tick)} · tick=${s.tick}`));
      list.appendChild(item);
    }
    wrap.appendChild(list);
    return wrap;
  }

  // ------------------------------------------------------------------ 弹层
  private closePopover(): void {
    this.popover?.remove();
    this.popover = null;
  }

  private showPopover(anchor: HTMLElement, content: HTMLElement): void {
    this.closePopover();
    const pop = h('div', 'pg-popover');
    pop.appendChild(content);
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.left = `${r.left}px`;
    pop.style.top = `${r.bottom + 6}px`;
    this.popover = pop;
  }

  private openDivPopover(anchor: HTMLElement, state: ScoreState, row: RowId, g: GroupInfo): void {
    const content = h('div', 'pg-pop-content');
    content.appendChild(h('div', 'pg-pop-title', `修改声部 ${PART_LABELS[row]} · 第 ${g.beatIndex + 1} 拍分法`));
    const options: Array<{ div: Div; span: 1 | 2; label: string }> = [
      { div: 2, span: 1, label: '普通二等分 ÷2' },
      { div: 3, span: 1, label: '普通三等分 ÷3' },
      { div: 5, span: 1, label: '五等分 ÷5' },
      { div: 1, span: 1, label: '整拍（一格）' },
      { div: 3, span: 2, label: '跨两拍三等分' },
    ];
    for (const opt of options) {
      const err = validateRedivision(state, {
        row,
        beatIndex: g.beatIndex,
        newDiv: opt.div,
        newSpan: opt.span,
      });
      const btn = h('button', 'pg-pop-btn', opt.label) as HTMLButtonElement;
      if (err) {
        btn.disabled = true;
        btn.title = err;
      } else if (opt.div === g.div && opt.span === g.span) {
        btn.classList.add('current');
      }
      btn.addEventListener('click', () => {
        this.openModePopover(anchor, row, g.beatIndex, opt.div, opt.span);
      });
      content.appendChild(btn);
    }
    this.showPopover(anchor, content);
  }

  private openModePopover(
    anchor: HTMLElement,
    row: RowId,
    beatIndex: number,
    newDiv: Div,
    newSpan: 1 | 2,
  ): void {
    const content = h('div', 'pg-pop-content');
    content.appendChild(h('div', 'pg-pop-title', '现有记号怎么处理？'));
    const keep = h('button', 'pg-pop-btn', '① 保留原时刻（记号脱离新格线，空心显示）');
    keep.addEventListener('click', () => {
      this.cb.onRedivide(row, beatIndex, newDiv, newSpan, 'keep');
    });
    const snap = h('button', 'pg-pop-btn', '② 贴到新格（多个挤一处可再退回）');
    snap.addEventListener('click', () => {
      this.cb.onRedivide(row, beatIndex, newDiv, newSpan, 'snap');
    });
    content.appendChild(keep);
    content.appendChild(snap);
    this.showPopover(anchor, content);
  }

  private openStackPopover(anchor: HTMLElement, stack: MarkStack): void {
    const content = h('div', 'pg-pop-content');
    content.appendChild(
      h('div', 'pg-pop-title', `声部 ${PART_LABELS[stack.row]} · ${stack.originals.length} 个记号叠在此处`),
    );
    for (const original of stack.originals) {
      const btn = h(
        'button',
        'pg-pop-btn',
        `退回到 ${tickToBeatText(original)}（tick=${original}）`,
      );
      btn.addEventListener('click', () => this.cb.onRevertStack(stack, original));
      content.appendChild(btn);
    }
    this.showPopover(anchor, content);
  }

  private openOffGridPopover(anchor: HTMLElement, row: RowId, tick: number): void {
    const content = h('div', 'pg-pop-content');
    content.appendChild(h('div', 'pg-pop-title', `离格记号 · ${tickToBeatText(tick)}`));
    const snap = h('button', 'pg-pop-btn', '贴到最近的格位');
    snap.addEventListener('click', () => this.cb.onSnapOffGrid(row, tick));
    const del = h('button', 'pg-pop-btn pg-pop-btn-danger', '删除这个记号');
    del.addEventListener('click', () => this.cb.onToggleMark(row, tick));
    content.appendChild(snap);
    content.appendChild(del);
    this.showPopover(anchor, content);
  }

  private openMeterPopover(anchor: HTMLElement, measureIndex: number, current: number): void {
    const content = h('div', 'pg-pop-content');
    content.appendChild(h('div', 'pg-pop-title', `第 ${measureIndex + 1} 小节拍号（分母 4）`));
    for (const n of [2, 3, 4, 5, 6, 7]) {
      const btn = h('button', 'pg-pop-btn', `${n}/4`) as HTMLButtonElement;
      if (n === current) btn.classList.add('current');
      btn.addEventListener('click', () => this.cb.onSetMeter(measureIndex, n));
      content.appendChild(btn);
    }
    this.showPopover(anchor, content);
  }

  // ------------------------------------------------------------------ 播放反馈
  setPlayhead(tick: number): void {
    if (!this.playhead || !this.scrollBody || !this.state) return;
    // 用 scrollWidth（内容实际宽度）而非可视裁剪宽度，横向滚动时播放头位置才正确
    const width = this.scrollBody.scrollWidth;
    const x = (tick / totalTicks(this.state)) * width;
    this.playhead.style.display = 'block';
    this.playhead.style.left = `${x}px`;
  }

  hidePlayhead(): void {
    if (this.playhead) this.playhead.style.display = 'none';
  }

  flash(tick: number, rows: RowId[]): void {
    for (const row of rows) {
      const key = `${row}:${tick}`;
      const el = this.root.querySelector(
        `.pg-slot[data-row="${row}"][data-tick="${tick}"]`,
      ) as HTMLElement | null;
      if (!el) continue;
      el.classList.remove('pg-flash');
      // 强制重排以重启动画
      void el.offsetWidth;
      el.classList.add('pg-flash');
      const old = this.flashTimers.get(key);
      if (old) window.clearTimeout(old);
      this.flashTimers.set(
        key,
        window.setTimeout(() => el.classList.remove('pg-flash'), 350),
      );
    }
  }
}
