/** 应用外壳：工具栏、视图切换、撤销重做、裁切提交、面板与视图联动。 */
import { Seg } from '../geometry/primitives';
import { Store, StoreSnapshot } from '../model/store';
import { validateCuts } from '../model/cuts';
import { DesktopView } from './DesktopView';
import { PaperView } from './PaperView';
import { SequencePanel } from './SequencePanel';

type ViewMode = 'paper' | 'desktop';

export class App {
  private store: Store;
  private paperView: PaperView | null = null;
  private desktopView: DesktopView | null = null;
  private panel: SequencePanel | null = null;
  private mode: ViewMode = 'paper';
  private toastTimer: number | undefined;

  private paperHost!: HTMLElement;
  private desktopHost!: HTMLElement;
  private panelHost!: HTMLElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private undoLabel!: HTMLElement;
  private draftInfo!: HTMLElement;
  private ghostToggle!: HTMLInputElement;
  private flipGroup!: HTMLElement;

  constructor(private root: HTMLElement) {
    this.store = Store.loadExample('y');
    this.buildSkeleton();
    this.store.subscribe((snap) => this.onState(snap));
  }

  private buildSkeleton(): void {
    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand">纸条裁切 · 接续号工作台</div>
        <div class="toolbar">
          <div class="view-switch" role="tablist">
            <button type="button" data-view="paper">原纸视图</button>
            <button type="button" data-view="desktop">桌面视图</button>
          </div>
          <span class="divider"></span>
          <button type="button" id="btn-undo" title="撤销 (Ctrl+Z)">↶ 撤销</button>
          <button type="button" id="btn-redo" title="重做 (Ctrl+Y)">↷ 重做</button>
          <span id="undo-label" class="undo-label"></span>
          <span class="divider"></span>
          <button type="button" data-example="y">载入：Y 交点分三片</button>
          <button type="button" data-example="head">载入：过段首线</button>
        </div>
      </header>
      <main class="workspace">
        <section class="canvas-area">
          <div class="canvas-toolbar">
            <div id="draft-info" class="draft-info"></div>
            <div class="canvas-actions">
              <button type="button" id="btn-commit-cut" class="primary">提交本组裁线</button>
              <button type="button" id="btn-clear-draft">清空草稿</button>
              <label class="ghost-toggle" id="ghost-toggle-wrap">
                <input type="checkbox" id="ghost-toggle" checked /> 显示原位置虚影
              </label>
            </div>
          </div>
          <div class="canvas-host" id="paper-host"></div>
          <div class="canvas-host hidden" id="desktop-host"></div>
          <div class="hint" id="mode-hint"></div>
          <div class="flip-group" id="flip-group">
            <div class="tool-switch" role="group">
              <button type="button" id="tool-move" class="active">移动工具</button>
              <button type="button" id="tool-cut">再裁工具</button>
            </div>
            <span class="seq-subtitle">选中片变换：</span>
            <button type="button" id="btn-flip-h">水平翻转</button>
            <button type="button" id="btn-flip-v">竖直翻转</button>
            <button type="button" id="btn-reset-tr">复位</button>
          </div>
        </section>
        <aside class="side-panel" id="side-panel"></aside>
      </main>
      <div id="toast" class="toast hidden"></div>
    `;

    this.paperHost = this.root.querySelector('#paper-host')!;
    this.desktopHost = this.root.querySelector('#desktop-host')!;
    this.panelHost = this.root.querySelector('#side-panel')!;
    this.undoBtn = this.root.querySelector('#btn-undo')!;
    this.redoBtn = this.root.querySelector('#btn-redo')!;
    this.undoLabel = this.root.querySelector('#undo-label')!;
    this.draftInfo = this.root.querySelector('#draft-info')!;
    this.ghostToggle = this.root.querySelector('#ghost-toggle')!;
    this.flipGroup = this.root.querySelector('#flip-group')!;

    this.root.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
      b.addEventListener('click', () => this.switchMode(b.dataset.view as ViewMode)),
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-example]').forEach((b) =>
      b.addEventListener('click', () => this.loadExample(b.dataset.example as 'y' | 'head')),
    );
    this.undoBtn.addEventListener('click', () => this.store.undo());
    this.redoBtn.addEventListener('click', () => this.store.redo());
    this.root
      .querySelector('#btn-commit-cut')!
      .addEventListener('click', () => this.commitDraftCut());
    this.root
      .querySelector('#btn-clear-draft')!
      .addEventListener('click', () => this.paperView?.clearDraft());
    this.ghostToggle.addEventListener('change', () =>
      this.desktopView?.setShowGhost(this.ghostToggle.checked),
    );
    this.root.querySelector('#btn-flip-h')!.addEventListener('click', () => this.flip('h'));
    this.root.querySelector('#btn-flip-v')!.addEventListener('click', () => this.flip('v'));
    this.root.querySelector('#btn-reset-tr')!.addEventListener('click', () => this.resetTransform());
    this.root.querySelector('#tool-move')!.addEventListener('click', () => this.setTool('move'));
    this.root.querySelector('#tool-cut')!.addEventListener('click', () => this.setTool('cut'));

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this.store.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.store.redo();
      }
    });

    this.switchMode('paper');
  }

  private switchMode(mode: ViewMode): void {
    this.mode = mode;
    this.paperHost.classList.toggle('hidden', mode !== 'paper');
    this.desktopHost.classList.toggle('hidden', mode !== 'desktop');
    this.root.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === mode);
    });
    this.flipGroup.classList.toggle('hidden', mode !== 'desktop');
    this.root.querySelector('#ghost-toggle-wrap')!.classList.toggle('hidden', mode !== 'desktop');

    const hint = this.root.querySelector('#mode-hint')!;
    hint.textContent =
      mode === 'paper'
        ? '在纸上拖动画裁线（可连续画多条，组成一组）；线条只允许端点相接或 T/Y 形汇合，不可内部交叉。点碎片可选中。'
        : '移动工具：拖动碎片挪动。再裁工具：在碎片上拖画一条线即沿该片再裁（自动映回原纸坐标，不新造文本）。虚线虚影是原纸位置。';

    this.ensureViews();
    const snap = this.store.state;
    this.paperView?.update(snap.doc, snap.selectedFragmentId);
    this.desktopView?.update(snap.doc, snap.selectedFragmentId);
  }

  private ensureViews(): void {
    const snap = this.store.state;
    if (!this.paperView) {
      this.paperView = new PaperView(this.paperHost, snap.doc, snap.selectedFragmentId, {
        onDraftSegments: () => this.refreshDraftInfo(),
        onSelectFragment: (id) => this.store.select(id),
      });
    }
    if (!this.desktopView) {
      this.desktopView = new DesktopView(this.desktopHost, snap.doc, snap.selectedFragmentId, {
        onSelectFragment: (id) => this.store.select(id),
        onMove: (id, dx, dy) => this.store.moveFragment(id, dx, dy),
        onRecut: (id, segs) => this.commitRecut(id, segs),
      });
      this.desktopView.setShowGhost(this.ghostToggle.checked);
    }  }

  private loadExample(kind: 'y' | 'head'): void {
    this.store = Store.loadExample(kind);
    this.paperView = null;
    this.desktopView = null;
    this.panel = null;
    this.paperHost.innerHTML = '';
    this.desktopHost.innerHTML = '';
    this.store.subscribe((snap) => this.onState(snap));
    this.switchMode(this.mode);
  }

  private onState(snap: StoreSnapshot): void {
    this.undoBtn.disabled = !snap.canUndo;
    this.redoBtn.disabled = !snap.canRedo;
    this.undoLabel.textContent = snap.undoLabel ? `下一步撤销：${snap.undoLabel}` : '';

    this.paperView?.update(snap.doc, snap.selectedFragmentId);
    this.desktopView?.update(snap.doc, snap.selectedFragmentId);

    if (!this.panel) {
      this.panel = new SequencePanel(this.panelHost, snap.doc, {
        onAppend: (fragmentId, segmentId, ordinal) =>
          this.store.appendSequence({ fragmentId, segmentId, ordinal }),
        onRemoveAt: (i) => this.store.removeSequenceAt(i),
        onMove: (i, dir) => this.store.moveSequence(i, dir),
        onClear: (segmentId) => this.store.clearSequence(segmentId),
        onLocate: (id) => this.locate(id),
      });
    } else {
      this.panel.update(snap.doc);
    }
    this.refreshDraftInfo();
  }

  private refreshDraftInfo(): void {
    const n = this.paperView?.getDraft().length ?? 0;
    this.draftInfo.textContent = n > 0 ? `草稿裁线：${n} 条（未提交）` : '';
  }

  private commitDraftCut(): void {
    const segs = this.paperView?.getDraft() ?? [];
    if (segs.length === 0) {
      this.toast('先在纸上拖动画出至少一条裁线');
      return;
    }
    const snap = this.store.state;
    const existing = snap.doc.cutGroups.flatMap((g) => g.segments);
    const validation = validateCuts(snap.doc.paper, existing, segs);
    if (!validation.ok) {
      this.toast(validation.errors.join('；'));
      return;
    }
    const label = `手画裁线 ${snap.doc.cutGroups.length + 1}`;
    const result = this.store.addCutGroup(label, segs);
    if ('errors' in result) {
      this.toast(result.errors.join('；'));
      return;
    }
    this.paperView?.clearDraft();
    const split = result.facesAfter > result.facesBefore;
    this.toast(
      split
        ? `已提交裁线组：${label}（${result.facesBefore} → ${result.facesAfter} 片，可整组撤销）`
        : `已记录裁线组：${label}，但未切出新面（可撤销后重画）`,
    );
  }

  private commitRecut(fragmentId: string, segs: Seg[]): string | null {
    if (segs.length === 0) {
      const msg = `这条线没有贯穿 ${fragmentId}（两端要落到片的对边），未产生新片`;
      this.toast(msg);
      return msg;
    }
    const snap = this.store.state;
    const existing = snap.doc.cutGroups.flatMap((g) => g.segments);
    const validation = validateCuts(snap.doc.paper, existing, segs);
    if (!validation.ok) {
      const msg = `再裁失败：${validation.errors.join('；')}`;
      this.toast(msg);
      return msg;
    }
    const result = this.store.addCutGroup(`再裁 ${fragmentId}`, segs);
    if ('errors' in result) {
      this.toast(result.errors.join('；'));
      return result.errors.join('；');
    }
    if (result.facesAfter <= result.facesBefore) {
      // 线没把这片切成两半：回退这条无效命令。
      this.store.undo();
      const msg = `这条线没有把 ${fragmentId} 切成两半，请从片的一边画到对边`;
      this.toast(msg);
      return msg;
    }
    this.toast(`已沿 ${fragmentId} 再裁（${result.facesBefore} → ${result.facesAfter} 片），文字关系沿用原段`);
    return null;
  }

  private flip(axis: 'h' | 'v'): void {
    const id = this.store.state.selectedFragmentId;
    if (!id) {
      this.toast('先在桌面视图选中一个碎片');
      return;
    }
    const f = this.store.state.doc.fragments.find((x) => x.id === id);
    if (!f) return;
    const t = { ...f.transform };
    if (axis === 'h') t.flipH = !t.flipH;
    else t.flipV = !t.flipV;
    this.store.setFragmentTransform(id, t);
  }

  private resetTransform(): void {
    const id = this.store.state.selectedFragmentId;
    if (!id) return;
    this.store.setFragmentTransform(id, { dx: 0, dy: 0, flipH: false, flipV: false });
  }

  private setTool(mode: 'move' | 'cut'): void {
    this.desktopView?.setToolMode(mode);
    this.root.querySelector('#tool-move')!.classList.toggle('active', mode === 'move');
    this.root.querySelector('#tool-cut')!.classList.toggle('active', mode === 'cut');
  }

  private locate(fragmentId: string | null): void {
    this.paperView?.setLocate(fragmentId);
    this.desktopView?.setLocate(fragmentId);
    if (fragmentId) {
      this.store.select(fragmentId);
      window.setTimeout(() => {
        this.paperView?.setLocate(null);
        this.desktopView?.setLocate(null);
      }, 1800);
    }
  }

  private toast(msg: string): void {
    const el = this.root.querySelector('#toast')!;
    el.textContent = msg;
    el.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.add('hidden'), 3200);
  }
}
