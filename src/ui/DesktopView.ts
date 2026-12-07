/**
 * 桌面视图：碎片按当前桌面变换摆放，可挪动、翻转、再裁。
 * - 实线多边形 = 现在位置；虚线虚影 = 原纸位置（可开关）；
 * - 拖动碎片平移；在选中片上拖画 = 该片的再裁线（自动映回原纸坐标并裁剪到片内）；
 * - 翻转通过外部工具按钮触发 store，这里只负责渲染与拾取。
 */
import { Pt, Seg, pointOnSegment, pointInPolygon } from '../geometry/primitives';
import { clipSegmentToPolygon } from '../model/cuts';
import { Fragment, PaperDocument } from '../model/types';
import { applyTransform, invertTransform, transformedPolygon } from '../model/transform';
import { cellRect } from '../model/fragments';
import { COLORS } from './colors';
import { clear, pointsAttr, svgEl, toSvgPoint } from './svgutil';

export interface DesktopViewHandlers {
  onSelectFragment: (id: string | null) => void;
  onMove: (id: string, dx: number, dy: number) => void;
  /** 返回错误提示；返回 null 表示已接受。 */
  onRecut: (fragmentId: string, paperSegs: Seg[]) => string | null;
}

interface DragState {
  mode: 'move' | 'cut';
  fragmentId: string;
  pointerId: number;
  startClient: Pt;
  lastClient: Pt;
  accumulated: Pt; // 已提交给实时显示的平移量
  cutCurrent?: Pt;
  moved: boolean;
}

export class DesktopView {
  private svg: SVGSVGElement;
  private drag: DragState | null = null;
  private showGhost = true;
  private locateId: string | null = null;
  /** 桌面工具：move 拖动碎片，cut 在选中片上拖画再裁。 */
  private toolMode: 'move' | 'cut' = 'move';

  constructor(
    private host: HTMLElement,
    private doc: PaperDocument,
    private selectedId: string | null,
    private handlers: DesktopViewHandlers,
  ) {
    const pad = 120;
    this.svg = svgEl('svg', {
      class: 'canvas desktop-canvas',
      viewBox: `${-pad} ${-pad} ${doc.paper.width + pad * 2} ${doc.paper.height + pad * 2}`,
    });
    host.appendChild(this.svg);
    this.attach();
    this.render();
  }

  setToolMode(mode: 'move' | 'cut'): void {
    this.toolMode = mode;
    this.svg.style.cursor = mode === 'cut' ? 'crosshair' : '';
  }

  get tool(): 'move' | 'cut' {
    return this.toolMode;
  }

  update(doc: PaperDocument, selectedId: string | null): void {
    this.doc = doc;
    this.selectedId = selectedId;
    this.render();
  }

  setLocate(id: string | null): void {
    this.locateId = id;
    this.render();
  }

  setShowGhost(v: boolean): void {
    this.showGhost = v;
    this.render();
  }

  get ghostOn(): boolean {
    return this.showGhost;
  }

  private attach(): void {
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const client = toSvgPoint(this.svg, e.clientX, e.clientY);
      const target = (e.target as Element).closest('[data-frag]') as Element | null;
      const wantCut = this.toolMode === 'cut' || e.shiftKey;

      // 再裁工具：在 SVG 任意处起笔都允许，提交时按线段穿过的片归属。
      if (wantCut) {
        const id = target?.getAttribute('data-frag') ?? this.selectedId ?? null;
        if (id) this.handlers.onSelectFragment(id);
        this.svg.setPointerCapture(e.pointerId);
        this.drag = {
          mode: 'cut',
          fragmentId: id ?? '',
          pointerId: e.pointerId,
          startClient: client,
          lastClient: client,
          accumulated: { x: 0, y: 0 },
          cutCurrent: client,
          moved: false,
        };
        this.render();
        return;
      }

      if (!target) {
        this.handlers.onSelectFragment(null);
        return;
      }
      const id = target.getAttribute('data-frag')!;
      this.handlers.onSelectFragment(id);
      this.svg.setPointerCapture(e.pointerId);
      this.drag = {
        mode: 'move',
        fragmentId: id,
        pointerId: e.pointerId,
        startClient: client,
        lastClient: client,
        accumulated: { x: 0, y: 0 },
        cutCurrent: client,
        moved: false,
      };
      this.render();
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const p = toSvgPoint(this.svg, e.clientX, e.clientY);
      if (this.drag.mode === 'move') {
        const dx = p.x - this.drag.lastClient.x;
        const dy = p.y - this.drag.lastClient.y;
        this.drag.lastClient = p;
        this.drag.accumulated.x += dx;
        this.drag.accumulated.y += dy;
        this.drag.moved = true;
        this.applyLiveMove(this.drag.fragmentId, dx, dy);
      } else {
        this.drag.cutCurrent = p;
        this.drag.moved = true;
      }
      this.render();
    });

    const finish = (e: PointerEvent) => {
      if (!this.drag) return;
      const d = this.drag;
      this.drag = null;
      try {
        this.svg.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      if (d.mode === 'move' && d.moved) {
        // 实时预览已经改了对象，这里把净位移作为一条可撤销命令提交，
        // 并先把预览的位移回滚，由 store 统一应用。
        const f = this.doc.fragments.find((x) => x.id === d.fragmentId);
        if (f) {
          f.transform.dx -= d.accumulated.x;
          f.transform.dy -= d.accumulated.y;
        }
        this.handlers.onMove(d.fragmentId, d.accumulated.x, d.accumulated.y);
      } else if (d.mode === 'cut' && d.moved) {
        // 起笔可能在片外，按线段中点归属到实际穿过的碎片。
        const mid = {
          x: (d.startClient.x + d.cutCurrent!.x) / 2,
          y: (d.startClient.y + d.cutCurrent!.y) / 2,
        };
        const owner = this.fragmentAtDesktop(mid) ?? d.fragmentId;
        if (owner) this.submitRecut(owner, d.startClient, d.cutCurrent!);
      }
      this.render();
    };
    this.svg.addEventListener('pointerup', finish);
    this.svg.addEventListener('pointercancel', finish);
  }

  /** 桌面坐标点落在哪个碎片内（用变换后的多边形判定）。 */
  private fragmentAtDesktop(p: Pt): string | null {
    for (const f of this.doc.fragments) {
      if (pointInPolygon(p, transformedPolygon(f))) return f.id;
    }
    return null;
  }

  private liveFrag: Fragment | null = null;

  private applyLiveMove(id: string, dx: number, dy: number): void {
    const f = this.doc.fragments.find((x) => x.id === id);
    if (!f) return;
    f.transform.dx += dx;
    f.transform.dy += dy;
    this.liveFrag = f;
  }

  /**
   * 桌面坐标的草稿裁线 → 映回原纸 → 裁剪到该片多边形 → 校验贯穿 → 交 store。
   * 一条能把片切成两半的线，两个端点必须落在片的边界上；封闭在片内的悬空线
   * 不会产生新面，直接提示用户画到对边。
   */
  private submitRecut(id: string, desktopA: Pt, desktopB: Pt): void {
    const f = this.doc.fragments.find((x) => x.id === id);
    if (!f) return;
    const paperA = invertTransform(f, desktopA);
    const paperB = invertTransform(f, desktopB);
    const clipped = clipSegmentToPolygon({ a: paperA, b: paperB }, f.polygon);
    if (!clipped) {
      this.handlers.onRecut(id, []);
      return;
    }
    const onBoundary = (p: Pt): boolean =>
      f.polygon.some((v, i) =>
        pointOnSegment(p, { a: v, b: f.polygon[(i + 1) % f.polygon.length] }, 1e-3),
      );
    const reachesBothSides = onBoundary(clipped.a) && onBoundary(clipped.b);
    if (!reachesBothSides) {
      this.handlers.onRecut(id, []);
      return;
    }
    this.handlers.onRecut(id, [clipped]);
  }

  private render(): void {
    clear(this.svg);
    const { paper, segments, fragments } = this.doc;

    // 桌面参考框：原纸轮廓（淡）。
    this.svg.appendChild(
      svgEl('rect', {
        x: 0,
        y: 0,
        width: paper.width,
        height: paper.height,
        fill: 'none',
        stroke: COLORS.ghost,
        'stroke-width': 1,
        'stroke-dasharray': '2 4',
      }),
    );

    for (const f of fragments) {
      const selected = f.id === this.selectedId;
      const located = f.id === this.locateId;

      // 原纸位置虚影。
      if (this.showGhost) {
        this.svg.appendChild(
          svgEl('polygon', {
            points: pointsAttr(f.polygon),
            fill: 'none',
            stroke: COLORS.ghost,
            'stroke-width': 1,
            'stroke-dasharray': '4 3',
          }),
        );
      }

      const now = transformedPolygon(f);
      const group = svgEl('g', { 'data-frag': f.id, class: 'desktop-frag' });
      group.appendChild(
        svgEl('polygon', {
          points: pointsAttr(now),
          fill: located ? 'rgba(39,174,96,0.18)' : COLORS.fragment,
          stroke: located
            ? COLORS.locate
            : selected
              ? COLORS.selected
              : COLORS.fragmentStroke,
          'stroke-width': selected || located ? 2.5 : 1.2,
          'data-frag': f.id,
          style: 'cursor: grab',
        }),
      );

      // 片内格子与字（随片一起变换，含翻转）。
      for (const content of f.contents) {
        const seg = segments.find((s) => s.id === content.segmentId)!;
        for (const cell of content.cells) {
          const r = cellRect(seg, cell.index);
          const corners: Pt[] = [
            { x: r.x0, y: r.y0 },
            { x: r.x1, y: r.y0 },
            { x: r.x1, y: r.y1 },
            { x: r.x0, y: r.y1 },
          ].map((p) => applyTransform(f, p));
          group.appendChild(
            svgEl('polygon', {
              points: pointsAttr(corners),
              fill: cell.doubtful ? COLORS.doubtfulFill : COLORS.cell,
              stroke: cell.doubtful ? COLORS.doubtful : COLORS.cellStroke,
              'stroke-width': 0.8,
              'stroke-dasharray': cell.doubtful ? '3 2' : undefined,
              'data-frag': f.id,
            }),
          );
          const center = applyTransform(f, { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
          const t = svgEl('text', {
            x: center.x,
            y: center.y + (seg.cellSize ?? paper.cellSize) * 0.32,
            'text-anchor': 'middle',
            'font-size': (seg.cellSize ?? paper.cellSize) * 0.62,
            fill: COLORS.text,
            transform: f.transform.flipH ? `scale(-1,1) translate(${-2 * center.x},0)` : undefined,
            'data-frag': f.id,
            style: 'pointer-events: none',
          });
          t.textContent = cell.char;
          group.appendChild(t);
        }
      }

      // 片号标签。
      const labelPos = applyTransform(f, f.centroid);
      const label = svgEl('text', {
        x: labelPos.x,
        y: labelPos.y - 6,
        'text-anchor': 'middle',
        'font-size': 11,
        'font-weight': 600,
        fill: selected ? COLORS.selected : COLORS.fragmentStroke,
        'data-frag': f.id,
        style: 'pointer-events: none',
      });
      label.textContent = f.id;
      group.appendChild(label);

      this.svg.appendChild(group);
    }

    // 再裁草稿。
    if (this.drag?.mode === 'cut' && this.drag.moved) {
      this.svg.appendChild(
        svgEl('line', {
          x1: this.drag.startClient.x,
          y1: this.drag.startClient.y,
          x2: this.drag.cutCurrent!.x,
          y2: this.drag.cutCurrent!.y,
          stroke: COLORS.cutDraft,
          'stroke-width': 2,
          'stroke-dasharray': '5 3',
        }),
      );
    }
  }
}
