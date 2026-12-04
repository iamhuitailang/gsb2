import { AudioEngine, Player } from './audio.ts';
import './style.css';
import type { Div, MarkStack, RowId, ScoreState } from './model.ts';
import {
  cloneState,
  mergedStrikes,
  redivide,
  repeatMeasure,
  revertStack,
  rowPositionText,
  setMeter,
  snapOffGrid,
  toggleMark,
  totalTicks,
} from './model.ts';
import { PRESETS } from './presets.ts';
import { AppUi } from './ui.ts';

interface Snapshot {
  state: ScoreState;
  stacks: MarkStack[];
}

class App {
  private state: ScoreState;
  private stacks: MarkStack[] = [];
  private history: Snapshot[] = [];
  private seekTick = 0;

  private ui: AppUi;
  private audio = new AudioEngine();
  private player: Player;

  constructor(root: HTMLElement) {
    this.state = PRESETS[0].build();
    this.ui = new AppUi(root, {
      onToggleMark: (row, tick) => this.commit(toggleMark(this.state, row, tick)),
      onRedivide: (row, beatIndex, newDiv, newSpan, mode) =>
        this.handleRedivide(row, beatIndex, newDiv, newSpan, mode),
      onRevertStack: (stack, original) =>
        this.commit(revertStack(this.state, stack, original), this.pruneStacks(stack, original)),
      onSnapOffGrid: (row, tick) => this.commit(snapOffGrid(this.state, row, tick)),
      onSetMeter: (mi, n) => this.commit(setMeter(this.state, mi, n)),
      onRepeatMeasure: (mi) => this.commit(repeatMeasure(this.state, mi)),
      onUndo: () => this.undo(),
      onPlayPause: () => this.togglePlay(),
      onSeek: (tick) => this.seek(tick),
      onCopyRow: (row) => void this.copy(rowPositionText(this.state, row)),
      onCopyAll: () => void this.copy(this.allPositionText()),
      onLoadPreset: (id) => this.loadPreset(id),
    });
    this.ui.setPresets(PRESETS.map((p) => ({ id: p.id, name: p.name })));

    this.player = new Player(this.audio, {
      onStrike: (tick, rows) => this.ui.flash(tick, rows),
      onTick: (tick) => this.ui.setPlayhead(tick),
      onEnded: () => {
        this.ui.setPlaying(false);
        this.seekTick = 0;
        this.ui.hidePlayhead();
      },
    });

    this.ui.playBtn.addEventListener('click', () => this.togglePlay());
    this.refresh();
  }

  // ------------------------------------------------------------------ 状态
  private pushHistory(): void {
    this.history.push({ state: cloneState(this.state), stacks: this.stacks.map((s) => ({ ...s, originals: [...s.originals] })) });
    if (this.history.length > 50) this.history.shift();
  }

  private commit(next: ScoreState, stacks?: MarkStack[]): void {
    this.pushHistory();
    this.state = next;
    this.stacks = stacks ?? [];
    this.refresh();
  }

  private undo(): void {
    const snap = this.history.pop();
    if (!snap) return;
    this.state = snap.state;
    this.stacks = snap.stacks;
    this.refresh();
  }

  private pruneStacks(used: MarkStack, revertedTick: number): MarkStack[] {
    return this.stacks
      .map((s) =>
        s === used
          ? { ...s, originals: s.originals.filter((t) => t !== revertedTick) }
          : s,
      )
      .filter((s) => s.originals.length > 1 || (s.originals.length === 1 && s.originals[0] !== s.tick));
  }

  private handleRedivide(
    row: RowId,
    beatIndex: number,
    newDiv: Div,
    newSpan: 1 | 2,
    mode: 'keep' | 'snap',
  ): void {
    const result = redivide(this.state, { row, beatIndex, newDiv, newSpan }, mode);
    this.commit(result.state, result.stacks);
  }

  private loadPreset(id: string): void {
    const preset = PRESETS.find((p) => p.id === id);
    if (!preset) return;
    this.pushHistory();
    this.state = preset.build();
    this.stacks = [];
    this.seekTick = 0;
    this.player.stop(false);
    this.ui.setPlaying(false);
    this.ui.hidePlayhead();
    this.refresh();
  }

  private refresh(): void {
    this.ui.render(this.state, this.stacks);
    this.ui.setUndoEnabled(this.history.length > 0);
  }

  // ------------------------------------------------------------------ 播放
  private togglePlay(): void {
    if (this.player.isPlaying()) {
      this.player.stop();
      this.ui.setPlaying(false);
      return;
    }
    const bpm = Number(this.ui.tempoInput.value);
    this.ui.setPlaying(true);
    this.player.play(mergedStrikes(this.state), totalTicks(this.state), bpm, this.seekTick);
  }

  private seek(tick: number): void {
    this.seekTick = tick;
    if (this.player.isPlaying()) {
      const bpm = Number(this.ui.tempoInput.value);
      this.player.play(mergedStrikes(this.state), totalTicks(this.state), bpm, tick);
    } else {
      this.ui.setPlayhead(tick);
    }
  }

  // ------------------------------------------------------------------ 复制
  private allPositionText(): string {
    return [0, 1, 2].map((r) => rowPositionText(this.state, r as RowId)).join('\n\n');
  }

  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast('已复制到剪贴板');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      this.toast('已复制（降级方案）');
    }
  }

  private toastTimer: number | null = null;
  private toast(msg: string): void {
    let el = document.querySelector('.pg-toast') as HTMLElement | null;
    if (!el) {
      el = document.createElement('div');
      el.className = 'pg-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el?.classList.remove('show'), 1800);
  }
}

const root = document.getElementById('app');
if (!root) throw new Error('缺少 #app 挂载点');
new App(root);
