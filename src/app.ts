import { createInitialState } from './domain/fixtures';
import { cellCenterScreen, rotateCW } from './domain/geometry';
import { hitTest, markersAtCell, tileById } from './domain/selection';
import { buildReport, DECISION_LABELS, recordDecision, type SeamDecision } from './domain/seam';
import type { AppState, CellHit, DisplayStyle, Tile } from './domain/types';
import { renderMarker, renderTile, svgEl } from './ui/render';

export class CheckerApp {
  private readonly state: AppState = createInitialState();
  private readonly svg: SVGSVGElement;
  private lastHits: CellHit[] = [];

  constructor() {
    this.svg = document.getElementById('board') as unknown as SVGSVGElement;
    this.bindGlobal();
    this.renderAll();
  }

  // —— 渲染 ——

  private renderAll(): void {
    this.renderBoard();
    this.renderTileControls();
    this.renderInspector();
    this.renderSeamPanel();
    this.renderCornerTest();
  }

  private renderBoard(): void {
    this.svg.replaceChildren();
    const sorted = [...this.state.tiles].sort((a, b) => a.zOrder - b.zOrder);
    for (const tile of sorted) {
      const g = renderTile(tile);
      g.classList.toggle('locked', tile.pickLocked);
      g.addEventListener('pointerdown', (e) => this.startDrag(e, tile.id));
      this.svg.appendChild(g);
    }
    for (const marker of this.state.markers) {
      this.svg.appendChild(renderMarker(this.state, marker));
    }
    // 透明拾取层：点击坐标交给几何矩阵逆映射，可一次命中多层
    const overlay = svgEl('rect', {
      x: 0,
      y: 0,
      width: 900,
      height: 760,
      fill: 'transparent',
      id: 'pick-overlay',
    });
    overlay.addEventListener('click', (e) => this.handleBoardClick(e));
    this.svg.appendChild(overlay);
  }

  // —— 拖拽（只改 position，不碰 rotation/flip） ——

  private dragging: {
    tileId: string;
    startX: number;
    startY: number;
    ox: number;
    oy: number;
    moved: boolean;
  } | null = null;

  private suppressClick = false;

  private startDrag(e: PointerEvent, tileId: string): void {
    const tile = tileById(this.state, tileId);
    if (!tile) return;
    e.preventDefault();
    this.dragging = {
      tileId,
      startX: e.clientX,
      startY: e.clientY,
      ox: tile.transform.position.x,
      oy: tile.transform.position.y,
      moved: false,
    };
    const onMove = (ev: PointerEvent) => {
      if (!this.dragging) return;
      const dx = ev.clientX - this.dragging.startX;
      const dy = ev.clientY - this.dragging.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.dragging.moved = true;
      tile.transform.position.x = this.dragging.ox + dx;
      tile.transform.position.y = this.dragging.oy + dy;
      this.renderBoard();
    };
    const onUp = () => {
      const wasDrag = this.dragging?.moved ?? false;
      this.dragging = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (wasDrag) {
        // 抑制拖拽结束后浏览器补发的 click，下一事件循环再解除
        this.suppressClick = true;
        setTimeout(() => {
          this.suppressClick = false;
        }, 0);
        this.renderAll();
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  // —— 点击拾取 ——

  private svgPoint(e: MouseEvent): { x: number; y: number } {
    const rect = this.svg.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private handleBoardClick(e: MouseEvent): void {
    // 刚结束拖拽时浏览器补发的 click 要忽略，否则会产生一次误拾取
    if (this.suppressClick) return;
    const point = this.svgPoint(e);
    this.lastHits = hitTest(this.state, point);
    this.renderInspector();
  }

  // —— 格图控制面板 ——

  private renderTileControls(): void {
    const host = document.getElementById('tile-controls')!;
    host.replaceChildren();
    for (const tile of this.state.tiles) {
      const card = document.createElement('div');
      card.className = 'tile-card';

      const head = document.createElement('header');
      const name = document.createElement('span');
      name.textContent = `${tile.label}（${tile.cols}×${tile.rows}）`;
      const z = document.createElement('span');
      z.className = 'status-pill';
      z.textContent = `层级 ${tile.zOrder}`;
      head.append(name, z);

      const row1 = document.createElement('div');
      row1.className = 'btn-row';
      row1.append(
        this.btn('顺时针 90°', () => {
          tile.transform.rotation = rotateCW(tile.transform.rotation);
          this.renderAll();
        }),
        this.btn(tile.transform.flip ? '再翻回正面' : '翻面（水平镜像）', () => {
          tile.transform.flip = !tile.transform.flip;
          this.renderAll();
        }),
        this.btn('重置朝向', () => {
          tile.transform.rotation = 0;
          tile.transform.flip = false;
          this.renderAll();
        }),
      );

      const row2 = document.createElement('div');
      row2.className = 'btn-row';
      row2.append(
        this.btn('上移一层', () => this.shiftZ(tile, +1)),
        this.btn('下移一层', () => this.shiftZ(tile, -1)),
        this.btn(tile.pickLocked ? '解锁上层拾取' : '锁住（仍可查下层）', () => {
          tile.pickLocked = !tile.pickLocked;
          this.renderAll();
        }),
      );

      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = `当前：旋转 ${tile.transform.rotation}°／翻面 ${tile.transform.flip ? '是' : '否'}／原点 (${Math.round(tile.transform.position.x)}, ${Math.round(tile.transform.position.y)})`;

      card.append(head, row1, row2, meta);
      host.appendChild(card);
    }
  }

  private shiftZ(tile: Tile, delta: number): void {
    // 仅交换图层顺序；显式断言不触碰朝向，需求 4
    const others = this.state.tiles.filter((t) => t.id !== tile.id);
    const targetZ = tile.zOrder + delta;
    const swapped = others.find((t) => t.zOrder === targetZ);
    if (swapped) swapped.zOrder = tile.zOrder;
    tile.zOrder = targetZ;
    this.renderAll();
  }

  private btn(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  // —— 检查器：多来源 + 变换快照 + 标记 ——

  private renderInspector(): void {
    const host = document.getElementById('inspector')!;
    host.replaceChildren();
    if (this.lastHits.length === 0) {
      host.className = 'inspector-empty';
      host.textContent = '该点未命中任何格图。点击格图区域查看来源。';
      return;
    }
    host.className = '';

    const note = document.createElement('div');
    note.className = 'inspector-empty';
    note.style.marginBottom = '8px';
    note.textContent = `本次点击命中 ${this.lastHits.length} 条来源（按图层上→下）：`;
    host.appendChild(note);

    for (const hit of this.lastHits) {
      const tile = tileById(this.state, hit.tileId)!;
      const card = document.createElement('div');
      card.className = 'source-card';
      card.style.borderLeftColor = tile.id === 'A' ? '#b03a2e' : tile.id === 'B' ? '#1f618d' : '#4a235a';

      const head = document.createElement('header');
      const title = document.createElement('span');
      title.textContent = `图 ${tile.id} · ${tile.label}`;
      const layer = document.createElement('span');
      layer.className = 'status-pill';
      layer.textContent = `z=${hit.zOrder}${tile.pickLocked ? ' 已锁' : ''}`;
      head.append(title, layer);

      const dl = document.createElement('dl');
      const rows: [string, string][] = [
        ['格内原码', hit.cellCode],
        ['源格坐标', `col=${hit.col}, row=${hit.row}（局部坐标，不随显示变换改变）`],
        ['当时旋转', `${hit.transformSnapshot.rotation}°`],
        ['当时翻面', hit.transformSnapshot.flip ? '是（水平镜像）' : '否'],
        ['当时原点', `(${Math.round(hit.transformSnapshot.position.x)}, ${Math.round(hit.transformSnapshot.position.y)})，格宽 ${hit.transformSnapshot.cellSize}px`],
      ];
      for (const [k, v] of rows) {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        dl.append(dt, dd);
      }

      card.append(head, dl);

      const markers = markersAtCell(this.state, hit.tileId, hit.col, hit.row);
      if (markers.length > 0) {
        const mTitle = document.createElement('div');
        mTitle.style.marginTop = '6px';
        mTitle.textContent = '该源格上的标记：';
        card.appendChild(mTitle);
        for (const m of markers) {
          const chip = document.createElement('span');
          chip.className = 'marker-chip';
          chip.style.borderColor = m.ink;
          chip.style.color = m.ink;
          chip.textContent = `${m.code}（${m.surface === 'paper' ? '纸上' : '地面'}${m.fragments[0].coverage < 1 ? '·半枚' : ''}）`;
          card.appendChild(chip);
        }
      }
      host.appendChild(card);
    }
  }

  // —— 跨拼接边判定 ——

  private renderSeamPanel(): void {
    const host = document.getElementById('seam-list')!;
    host.replaceChildren();

    for (const group of this.state.seamGroups) {
      const card = document.createElement('div');
      card.className = 'seam-card';

      const codes = document.createElement('div');
      codes.className = 'codes';
      const codeSet = [...new Set(group.markerIds.map((id) => this.state.markers.find((m) => m.id === id)?.code).filter(Boolean))];
      codes.textContent = `${group.id} · 代码 ${codeSet.join(' / ')}`;
      const pill = document.createElement('span');
      pill.className = `status-pill ${group.decision === 'unreviewed' ? '' : 'done'}`;
      pill.textContent = DECISION_LABELS[group.decision];
      codes.appendChild(pill);

      const fragmentsLine = document.createElement('div');
      fragmentsLine.className = 'inspector-empty';
      fragmentsLine.style.marginBottom = '7px';
      fragmentsLine.textContent = group.markerIds
        .map((id) => {
          const m = this.state.markers.find((x) => x.id === id)!;
          return m.fragments.map((f) => `图${f.tileId}(${f.col},${f.row})覆盖${f.coverage}`).join('，');
        })
        .join('；');

      const decisionRow = document.createElement('div');
      decisionRow.className = 'decision-row';
      const decisions: [SeamDecision, string][] = [
        ['same', '确认是一处'],
        ['split', '分成两处'],
        ['half-missing', '标成缺半'],
      ];
      const textarea = document.createElement('textarea');
      textarea.placeholder = '人工确认依据（墨色色差、拼接边对齐情况、读数比对…）';
      textarea.value = group.manualNote;
      textarea.addEventListener('input', () => {
        group.manualNote = textarea.value;
      });

      for (const [decision, label] of decisions) {
        const b = this.btn(label, () => {
          recordDecision(this.state, group.id, decision, textarea.value, this.lastHits.length ? this.lastHits : undefined);
          this.renderAll();
        });
        if (group.decision === decision) b.classList.add('active');
        decisionRow.appendChild(b);
      }

      card.append(codes, fragmentsLine, decisionRow, textarea);

      if (group.evidence) {
        const ev = document.createElement('div');
        ev.className = 'evidence-out';
        ev.textContent = group.evidence;
        card.appendChild(ev);
      }
      host.appendChild(card);
    }
  }

  // —— 长方片四角回溯（需求 5） ——

  private renderCornerTest(): void {
    const host = document.getElementById('corner-test')!;
    host.replaceChildren();
    const tileC = tileById(this.state, 'C')!;

    const row = document.createElement('div');
    row.className = 'corner-row';
    row.append(
      this.btn('C 旋转 90°', () => {
        tileC.transform.rotation = rotateCW(tileC.transform.rotation);
        this.renderAll();
      }),
      this.btn('C 翻面', () => {
        tileC.transform.flip = !tileC.transform.flip;
        this.renderAll();
      }),
      this.btn('C 重置', () => {
        tileC.transform.rotation = 0;
        tileC.transform.flip = false;
        this.renderAll();
      }),
    );

    // 直接用几何矩阵做四角回溯演示：取屏幕四个上角的像素点，逆映射回源格
    const box = {
      left: tileC.transform.position.x,
      top: tileC.transform.position.y,
    };
    const w = (tileC.transform.rotation === 90 || tileC.transform.rotation === 270 ? tileC.rows : tileC.cols) * tileC.transform.cellSize;
    const h = (tileC.transform.rotation === 90 || tileC.transform.rotation === 270 ? tileC.cols : tileC.rows) * tileC.transform.cellSize;
    const screenCorners: [string, { x: number; y: number }][] = [
      ['屏幕左上角', { x: box.left + 2, y: box.top + 2 }],
      ['屏幕右上角', { x: box.left + w - 2, y: box.top + 2 }],
      ['屏幕右下角', { x: box.left + w - 2, y: box.top + h - 2 }],
      ['屏幕左下角', { x: box.left + 2, y: box.top + h - 2 }],
    ];

    const result = document.createElement('div');
    result.className = 'corner-result';
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const trh = document.createElement('tr');
    for (const th of ['点击位置', '回溯源格', '查回原角码']) {
      const thEl = document.createElement('th');
      thEl.textContent = th;
      trh.appendChild(thEl);
    }
    thead.appendChild(trh);
    const tbody = document.createElement('tbody');
    for (const [label, point] of screenCorners) {
      const hits = hitTest(this.state, point).filter((h) => h.tileId === 'C');
      const tr = document.createElement('tr');
      const td1 = document.createElement('td');
      td1.textContent = label;
      const td2 = document.createElement('td');
      const td3 = document.createElement('td');
      if (hits.length > 0) {
        const hit = hits[0];
        td2.textContent = `col=${hit.col}, row=${hit.row}`;
        td3.textContent = hit.cellCode;
      } else {
        td2.textContent = '—';
        td3.textContent = '—';
      }
      tr.append(td1, td2, td3);
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    const tip = document.createElement('div');
    tip.style.marginTop = '6px';
    tip.style.color = 'var(--muted)';
    tip.textContent = `当前 C 旋转 ${tileC.transform.rotation}°／翻面 ${tileC.transform.flip ? '是' : '否'}。无论怎么转，四个屏幕角查回的码始终是 C-NW/NE/SE/SW 四个原角。另：M-H1 为被邻片遮一半的细标记，可在上方面板对照。`;
    result.append(table, tip);

    host.append(row, result);
  }

  // —— 全局 ——

  private bindGlobal(): void {
    document.getElementById('global-style')!.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as DisplayStyle | 'native';
      this.state.styleOverride = value;
      this.renderBoard();
    });

    document.getElementById('btn-report')!.addEventListener('click', () => {
      const blob = new Blob([buildReport(this.state)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `marker-check-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    // 暴露给控制台/自测：源格 → 屏幕 → 源格的现场验证
    (window as unknown as { __checker?: unknown }).__checker = {
      state: this.state,
      traceCell: (tileId: string, col: number, row: number) => {
        const tile = tileById(this.state, tileId);
        if (!tile) return null;
        const screen = cellCenterScreen(tile.transform, tile.cols, tile.rows, col, row);
        const back = hitTest(this.state, screen);
        return { tileId, source: { col, row }, screen, back };
      },
    };
  }
}
