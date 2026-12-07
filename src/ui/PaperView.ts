/**
 * 原纸视图：纸样在原始坐标下的样子。
 * - 展示碎片边界、文字格子、存疑格、阅读端；
 * - 可拖画裁线（纸样坐标），双击/按钮提交为一组；
 * - 接续面板定位时高亮对应碎片。
 */
import { Pt, Seg } from '../geometry/primitives';
import { cellRect } from '../model/fragments';
import { PaperDocument } from '../model/types';
import { COLORS } from './colors';
import { clear, pointsAttr, svgEl, toSvgPoint } from './svgutil';

export interface PaperViewHandlers {
  onDraftSegments: (segs: Seg[]) => void;
  onSelectFragment: (id: string | null) => void;
  onLocate?: (fragmentId: string | null) => void;
}

export class PaperView {
  private svg: SVGSVGElement;
  private draft: Seg[] = [];
  private drawing: { start: Pt; current: Pt } | null = null;
  private locateId: string | null = null;

  constructor(
    private host: HTMLElement,
    private doc: PaperDocument,
    private selectedId: string | null,
    private handlers: PaperViewHandlers,
  ) {
    this.svg = svgEl('svg', {
      class: 'canvas',
      viewBox: `0 0 ${doc.paper.width} ${doc.paper.height}`,
    });
    host.appendChild(this.svg);
    this.attachPointer();
    this.render();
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

  getDraft(): Seg[] {
    return this.draft;
  }

  clearDraft(): void {
    this.draft = [];
    this.handlers.onDraftSegments(this.draft);
    this.render();
  }

  private attachPointer(): void {
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const p = toSvgPoint(this.svg, e.clientX, e.clientY);
      this.drawing = { start: p, current: p };
      this.svg.setPointerCapture(e.pointerId);
      this.render();
    });
    this.svg.addEventListener('pointermove', (e) => {
      if (!this.drawing) return;
      this.drawing.current = toSvgPoint(this.svg, e.clientX, e.clientY);
      this.render();
    });
    const finish = (e: PointerEvent) => {
      if (!this.drawing) return;
      const { start, current } = this.drawing;
      this.drawing = null;
      if (Math.hypot(current.x - start.x, current.y - start.y) > 4) {
        this.draft.push({ a: start, b: current });
        this.handlers.onDraftSegments(this.draft);
      }
      try {
        this.svg.releasePointerCapture(e.pointerId);
      } catch {
        /* 指针已释放 */
      }
      this.render();
    };
    this.svg.addEventListener('pointerup', finish);
    this.svg.addEventListener('pointercancel', finish);
  }

  private render(): void {
    clear(this.svg);
    const { paper, segments, fragments, cutGroups } = this.doc;

    // 纸底。
    this.svg.appendChild(
      svgEl('rect', {
        x: 0,
        y: 0,
        width: paper.width,
        height: paper.height,
        fill: COLORS.paper,
        stroke: COLORS.paperStroke,
        'stroke-width': 1.5,
      }),
    );

    // 碎片多边形。
    for (const f of fragments) {
      const selected = f.id === this.selectedId;
      const located = f.id === this.locateId;
      this.svg.appendChild(
        svgEl('polygon', {
          points: pointsAttr(f.polygon),
          fill: located ? 'rgba(39,174,96,0.18)' : COLORS.fragment,
          stroke: located ? COLORS.locate : selected ? COLORS.selected : COLORS.fragmentStroke,
          'stroke-width': selected || located ? 2.5 : 1,
          class: 'frag-poly',
          'data-id': f.id,
        }),
      );
      this.attachFragmentPick(f.id);
    }

    // 格子与文字。
    for (const seg of segments) {
      const chars = [...seg.text];
      chars.forEach((ch, i) => {
        const r = cellRect(seg, i);
        const cell = this.findCell(seg.id, i);
        const doubtful = cell?.doubtful ?? false;
        this.svg.appendChild(
          svgEl('rect', {
            x: r.x0,
            y: r.y0,
            width: r.x1 - r.x0,
            height: r.y1 - r.y0,
            fill: doubtful ? COLORS.doubtfulFill : COLORS.cell,
            stroke: doubtful ? COLORS.doubtful : COLORS.cellStroke,
            'stroke-width': doubtful ? 1.6 : 0.8,
            'stroke-dasharray': doubtful ? '3 2' : undefined,
          }),
        );
        const size = seg.cellSize ?? paper.cellSize;
        this.svg.appendChild(
          svgEl('text', {
            x: r.x0 + size / 2,
            y: r.y0 + size / 2 + size * 0.32,
            'text-anchor': 'middle',
            'font-size': size * 0.62,
            fill: COLORS.text,
            'pointer-events': 'none',
          }),
        ).textContent = ch;
      });
      this.renderReadingMark(seg);
    }

    // 已有裁线。
    for (const g of cutGroups) {
      for (const s of g.segments) {
        this.svg.appendChild(
          svgEl('line', {
            x1: s.a.x,
            y1: s.a.y,
            x2: s.b.x,
            y2: s.b.y,
            stroke: COLORS.cut,
            'stroke-width': 1.8,
            'pointer-events': 'none',
          }),
        );
      }
    }

    // 草稿裁线。
    for (const s of this.draft) {
      this.svg.appendChild(
        svgEl('line', {
          x1: s.a.x,
          y1: s.a.y,
          x2: s.b.x,
          y2: s.b.y,
          stroke: COLORS.cutDraft,
          'stroke-width': 2,
          'stroke-dasharray': '5 3',
          'pointer-events': 'none',
        }),
      );
    }
    if (this.drawing) {
      this.svg.appendChild(
        svgEl('line', {
          x1: this.drawing.start.x,
          y1: this.drawing.start.y,
          x2: this.drawing.current.x,
          y2: this.drawing.current.y,
          stroke: COLORS.cutDraft,
          'stroke-width': 2,
          'stroke-dasharray': '5 3',
          'pointer-events': 'none',
        }),
      );
    }
  }

  private attachFragmentPick(id: string): void {
    const poly = this.svg.querySelector(`.frag-poly[data-id="${id}"]`);
    poly?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.handlers.onSelectFragment(id);
    });
  }

  private findCell(segmentId: string, index: number) {
    for (const f of this.doc.fragments) {
      for (const c of f.contents) {
        const hit = c.cells.find((x) => x.segmentId === segmentId && x.index === index);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** 阅读端标记：start 在段首画三角，end 在段尾画三角。 */
  private renderReadingMark(seg: PaperDocument['segments'][number]): void {
    const size = seg.cellSize ?? this.doc.paper.cellSize;
    const n = [...seg.text].length;
    const markAt = seg.readingEnd === 'start' ? 0 : n - 1;
    const r = cellRect(seg, markAt);
    const cx = seg.readingEnd === 'start' ? r.x0 + 4 : r.x1 - 4;
    const cy = r.y0 - 7;
    const dir = seg.readingEnd === 'start' ? 1 : -1;
    const tri = `${cx},${cy - 4} ${cx + 8 * dir},${cy} ${cx},${cy + 4}`;
    this.svg.appendChild(
      svgEl('polygon', {
        points: tri,
        fill: COLORS.readingMark,
        'pointer-events': 'none',
      }),
    );
  }
}
