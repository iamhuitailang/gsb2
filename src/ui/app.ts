/**
 * 页面装配与交互。
 * 防编号串用在交互层的落点：
 * - 事件只读取 DOM 上的 data-id（稳定 id），绳号一律由 id 反查；
 * - 拖杆用 screenToBack 把鼠标换算回后台坐标、按 slot id 移动，
 *   命中测试在统一的后台坐标系完成，前台镜像不会改变 id→编号的映射；
 * - 平移/缩放只改 ViewTransform，数据坐标与编号完全不动。
 */
import { actsReferencingString, lengthsAt, runExportChecks } from '../core/actions.js';
import { buildExport } from '../core/export.js';
import { hitTest, screenToBack } from '../core/geometry.js';
import type { Pt, ViewSide } from '../core/types.js';
import { crossingMini, referenceCard, ringMini } from './legend.js';
import { renderBoard } from './render.js';
import { store } from './state.js';
import { stringColor } from './svg-util.js';

const ZOOM_MIN = 1.2;
const ZOOM_MAX = 8;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少节点 #${id}`);
  return node as T;
}

interface DragState {
  mode: 'pan' | 'slot';
  side: ViewSide;
  slotId?: string;
  startClient: Pt;
  lastClient: Pt;
  moved: boolean;
}

let drag: DragState | null = null;

function clientToSvg(svg: SVGSVGElement, ev: MouseEvent): Pt {
  const rect = svg.getBoundingClientRect();
  return {
    x: ((ev.clientX - rect.left) / rect.width) * (svg.viewBox.baseVal.width || rect.width),
    y: ((ev.clientY - rect.top) / rect.height) * (svg.viewBox.baseVal.height || rect.height),
  };
}

function mountBoard(side: ViewSide): void {
  const host = el<HTMLDivElement>(`view-${side}`);
  const svgHost = host.querySelector('.svg-host') as HTMLDivElement;

  svgHost.addEventListener('click', (ev) => {
    if (drag?.moved) return; // 拖拽结束的 click 不触发选择
    const target = (ev.target as Element).closest('[data-id]') as Element | null;
    if (!target) {
      store.select({ kind: null, id: null });
      return;
    }
    const id = target.getAttribute('data-id')!;
    const kind = target.classList.contains('string-line') || target.classList.contains('string-badge')
      ? 'string'
      : target.classList.contains('slot')
        ? 'slot'
        : 'attachment';
    // 编号由 id 反查，绝不从相邻 DOM 顺序推断
    store.select({ kind, id });
  });

  svgHost.addEventListener('pointerdown', (ev) => {
    const svg = svgHost.querySelector('svg')!;
    const sp = clientToSvg(svg, ev);
    const back = screenToBack(sp, side, store.state.transforms[side]);
    const hit = hitTest(store.state.data, back, 3 / store.state.transforms[side].scale + 2.5);
    if (hit?.kind === 'slot' && ev.button === 0) {
      store.beginInteraction();
      drag = { mode: 'slot', side, slotId: hit.id, startClient: { x: ev.clientX, y: ev.clientY }, lastClient: { x: ev.clientX, y: ev.clientY }, moved: false };
      svg.setPointerCapture(ev.pointerId);
    } else {
      drag = { mode: 'pan', side, startClient: { x: ev.clientX, y: ev.clientY }, lastClient: { x: ev.clientX, y: ev.clientY }, moved: false };
      svg.setPointerCapture(ev.pointerId);
    }
  });

  svgHost.addEventListener('pointermove', (ev) => {
    if (!drag || drag.side !== side) return;
    const dx = ev.clientX - drag.lastClient.x;
    const dy = ev.clientY - drag.lastClient.y;
    if (Math.hypot(ev.clientX - drag.startClient.x, ev.clientY - drag.startClient.y) > 3) drag.moved = true;
    const tr = store.state.transforms[side];
    if (drag.mode === 'pan') {
      store.setTransform(side, { ...tr, tx: tr.tx + dx, ty: tr.ty + dy });
    } else if (drag.mode === 'slot' && drag.slotId) {
      const svg = svgHost.querySelector('svg')!;
      const sp = clientToSvg(svg, ev);
      const back = screenToBack(sp, side, tr);
      // 只允许在杆高附近横移，避免把杆位拖进偶身
      const clamped = { x: Math.round(back.x), y: -60 };
      store.updateSlotPosition(drag.slotId, clamped.x, clamped.y);
    }
    drag.lastClient = { x: ev.clientX, y: ev.clientY };
  });

  const endDrag = () => {
    drag = null;
  };
  svgHost.addEventListener('pointerup', endDrag);
  svgHost.addEventListener('pointercancel', endDrag);

  // 滚轮缩放：以鼠标位置为锚点，缩放后该点世界坐标不变
  svgHost.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const svg = svgHost.querySelector('svg')!;
      const sp = clientToSvg(svg, ev);
      const tr0 = store.state.transforms[side];
      const factor = Math.exp(-ev.deltaY * 0.0012);
      const scale = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, tr0.scale * factor));
      const wx = (sp.x - tr0.tx) / tr0.scale;
      const wy = (sp.y - tr0.ty) / tr0.scale;
      store.setTransform(side, { scale, tx: sp.x - wx * scale, ty: sp.y - wy * scale });
    },
    { passive: false },
  );

  el<HTMLButtonElement>(`zoom-in-${side}`).addEventListener('click', () => {
    const tr = store.state.transforms[side];
    store.setTransform(side, { ...tr, scale: Math.min(ZOOM_MAX, tr.scale * 1.2) });
  });
  el<HTMLButtonElement>(`zoom-out-${side}`).addEventListener('click', () => {
    const tr = store.state.transforms[side];
    store.setTransform(side, { ...tr, scale: Math.max(ZOOM_MIN, tr.scale / 1.2) });
  });
  el<HTMLButtonElement>(`reset-${side}`).addEventListener('click', () => {
    store.setTransform(side, { scale: 2.4, tx: 210, ty: 240 });
  });
}

function renderViews(): void {
  const { data, selected, transforms, currentActId, previewT } = store.state;
  const act = data.acts.find((a) => a.id === currentActId);
  const previewLengths = act ? lengthsAt(act, previewT) : null;
  for (const side of ['back', 'front'] as ViewSide[]) {
    const host = el<HTMLDivElement>(`view-${side}`).querySelector('.svg-host') as HTMLDivElement;
    host.replaceChildren(
      renderBoard(data, side, transforms[side], { selectedId: selected.id, previewLengths }),
    );
  }
}

function renderSidebar(): void {
  const { data, selected, currentActId, previewT } = store.state;
  const panel = el<HTMLDivElement>('inspector');

  if (!selected.id) {
    panel.innerHTML = `
      <h3>检查器</h3>
      <p class="muted">在任一张图点击绳、杆位或挂点。两张图按同一 id 联动高亮，绳号不随视角变化。</p>
      <h4>本图绳号一览</h4>
      <ul class="string-list">
        ${[...data.strings]
          .sort((a, b) => a.number - b.number)
          .map(
            (s) => `<li><span class="dot" style="background:${stringColor(s.number, s.active)}"></span>
              <button class="link" data-pick="${s.id}">#${s.number} 绳</button>
              → ${data.attachments.find((a) => a.id === s.toAttachmentId)?.label ?? '?'}
              ${s.active ? '' : '<em class="tag-off">停用</em>'}</li>`,
          )
          .join('')}
      </ul>`;
  } else if (selected.kind === 'string') {
    const s = data.strings.find((x) => x.id === selected.id)!;
    const attach = data.attachments.find((a) => a.id === s.toAttachmentId)!;
    const slot = data.barSlots.find((b) => b.id === s.fromSlotId)!;
    const refs = actsReferencingString(data, s.id);
    panel.innerHTML = `
      <h3>绳 #${s.number} <span class="muted">（id: ${s.id.slice(0, 10)}…）</span></h3>
      <p class="muted">编号是绳自身属性，拖杆、换挂点、切视角都不会改变。</p>
      <table class="kv">
        <tr><th>杆位</th><td>左起第 ${slot.index + 1} 位</td></tr>
        <tr><th>现挂点</th><td>${attach.label}（观众${attach.audienceSide === 'left' ? '左手' : attach.audienceSide === 'right' ? '右手' : '正中'}侧）</td></tr>
        <tr><th>转向环</th><td>${s.route.map((h) => h.ringId).join(' → ') || '无（直线）'}</td></tr>
        <tr><th>状态</th><td>${s.active ? '使用中' : '<strong>停用中</strong>'}</td></tr>
      </table>
      <h4>线头更换（旧挂点自动留痕）</h4>
      <select id="reassign-to">
        ${data.attachments.map((a) => `<option value="${a.id}" ${a.id === s.toAttachmentId ? 'selected' : ''}>${a.label}</option>`).join('')}
      </select>
      <button id="do-reassign">改接到所选挂点</button>
      <h4>启用 / 停用</h4>
      <button id="toggle-active">${s.active ? '标记为当前不使用' : '恢复使用（动作连线原样保留）'}</button>
      ${!s.active ? `<div class="warn-box">停用绳仍被 ${refs.length} 个动作引用：${refs.map((a) => a.name).join('、') || '无'}。<br>恢复使用无需重新连线。</div>` : ''}
      <h4>引用本绳的动作</h4>
      <ul>${refs.map((a) => `<li>${a.name}（${a.keyframes.length} 个固定时刻）</li>`).join('') || '<li class="muted">无</li>'}</ul>`;

    el<HTMLButtonElement>('do-reassign').addEventListener('click', () => {
      const target = el<HTMLSelectElement>('reassign-to').value;
      store.reassign(s.id, target);
    });
    el<HTMLButtonElement>('toggle-active').addEventListener('click', () => store.toggleActive(s.id));
  } else if (selected.kind === 'attachment') {
    const a = data.attachments.find((x) => x.id === selected.id)!;
    const owner = data.strings.find((s) => s.toAttachmentId === a.id);
    const ghost = data.ghosts.find((g) => g.oldAttachmentId === a.id);
    panel.innerHTML = `
      <h3>挂点：${a.label}</h3>
      <p>观众视角方位：${a.audienceSide === 'left' ? '左手侧' : a.audienceSide === 'right' ? '右手侧' : '正中'}</p>
      <p>当前接入：${owner ? `<button class="link" data-pick="${owner.id}">#${owner.number} 绳</button>` : '无'}</p>
      ${ghost ? `<div class="ghost-box">旧挂点提示：#${ghost.stringNumber} 绳曾接在这里，现改接「${data.attachments.find((x) => x.id === ghost.newAttachmentId)?.label}」。<br><span class="muted">${ghost.note}</span></div>` : ''}`;
  } else {
    const slot = data.barSlots.find((x) => x.id === selected.id)!;
    const owner = data.strings.find((s) => s.fromSlotId === slot.id);
    panel.innerHTML = `
      <h3>杆位：左起第 ${slot.index + 1} 位</h3>
      <p class="muted">这是杆上的物理位置序号，不是绳号。</p>
      <p>当前穿绳：${owner ? `<button class="link" data-pick="${owner.id}">#${owner.number} 绳</button>` : '空'}</p>
      <p class="muted">可在图上直接拖动该杆位预览；绳按 id 跟随，编号不会分给相邻的线。</p>`;
  }

  panel.querySelectorAll<HTMLElement>('[data-pick]').forEach((node) => {
    node.addEventListener('click', () => store.select({ kind: 'string', id: node.dataset.pick! }));
  });
}

function renderActPanel(): void {
  const { data, currentActId, previewT } = store.state;
  const host = el<HTMLDivElement>('act-panel');
  const act = data.acts.find((a) => a.id === currentActId);
  host.innerHTML = `
    <h3>动作与固定时刻线长</h3>
    <label>动作：
      <select id="act-select">
        ${data.acts.map((a) => `<option value="${a.id}" ${a.id === currentActId ? 'selected' : ''}>${a.name}</option>`).join('')}
      </select>
    </label>
    ${act ? `<p class="muted">${act.description}</p>
    <label>拖杆预览时刻 t = <strong id="t-label">${previewT.toFixed(1)}</strong> s
      <input type="range" id="t-range" min="0" max="${act.keyframes[act.keyframes.length - 1]?.t ?? 0}" step="0.1" value="${previewT}">
    </label>
    <table class="kf-table">
      <thead><tr><th>时刻(s)</th>${[...data.strings].sort((a, b) => a.number - b.number).map((s) => `<th title="${s.id}">#${s.number}${s.active ? '' : ' ⌀'}</th>`).join('')}</tr></thead>
      <tbody>
        ${act.keyframes
          .sort((a, b) => a.t - b.t)
          .map(
            (kf) => `<tr><td>${kf.t}</td>` +
              [...data.strings]
                .sort((a, b) => a.number - b.number)
                .map((s) => {
                  const v = kf.lengths[s.id];
                  return `<td><input class="kf-input" data-act="${act.id}" data-t="${kf.t}" data-str="${s.id}" type="number" step="0.5" value="${v ?? ''}" ${s.active ? '' : 'title="该绳已停用"'}></td>`;
                })
                .join('') +
              '</tr>',
          )
          .join('')}
      </tbody>
    </table>
    <p class="muted">表头编号来自绳自身；停用绳（⌀）仍保留它的时刻数据，恢复即用。</p>` : ''}`;

  el<HTMLSelectElement>('act-select').addEventListener('change', (ev) => {
    store.setAct((ev.target as HTMLSelectElement).value);
  });
  const range = el<HTMLInputElement>('t-range');
  range?.addEventListener('input', () => store.setPreviewT(Number(range.value)));
  host.querySelectorAll<HTMLInputElement>('.kf-input').forEach((input) => {
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (Number.isFinite(v)) {
        store.setLength(input.dataset.act!, Number(input.dataset.t), input.dataset.str!, v);
      }
    });
  });
}

function renderChecks(): void {
  const host = el<HTMLDivElement>('check-panel');
  const issues = runExportChecks(store.state.data);
  const errors = issues.filter((i) => i.level === 'error');
  host.innerHTML = `
    <h3>导出前检查</h3>
    ${issues.length === 0 ? '<p class="ok">✓ 无问题：所有停用绳都没有被动作引用，挂点/环引用完整。</p>' : ''}
    <ul class="issues">
      ${issues
        .map(
          (i) =>
            `<li class="${i.level}"><strong>[${i.level === 'error' ? '错误' : '警告'}]</strong> ${i.message}
            ${i.stringId ? ` <button class="link" data-pick="${i.stringId}">查看该绳</button>` : ''}</li>`,
        )
        .join('')}
    </ul>
    <button id="btn-export" ${errors.length > 0 ? 'class="danger"' : ''}>导出演练走位稿（Markdown + JSON）</button>
    <button id="btn-reset">恢复内置图纸</button>
    <p id="export-msg" class="muted"></p>`;
  host.querySelectorAll<HTMLElement>('[data-pick]').forEach((node) => {
    node.addEventListener('click', () => store.select({ kind: 'string', id: node.dataset.pick! }));
  });
  el<HTMLButtonElement>('btn-export').addEventListener('click', () => doExport(errors.length > 0));
  el<HTMLButtonElement>('btn-reset').addEventListener('click', () => {
    if (confirm('确定放弃本地修改、恢复内置纸偶数据？')) store.resetToBuiltin();
  });
}

function doExport(hasErrors: boolean): void {
  if (hasErrors && !confirm('存在错误项（如停用绳仍被动作引用）。仍要强制导出吗？')) return;
  const result = buildExport(store.state.data);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  download(`走位稿-${stamp}.md`, result.markdown, 'text/markdown');
  download(`走位数据-${stamp}.json`, result.json, 'application/json');
  el<HTMLParagraphElement>('export-msg').textContent =
    `已导出 2 个文件${hasErrors ? '（含错误项，已按确认强制导出）' : ''}。`;
}

function download(name: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function renderLegendAndReference(): void {
  const legend = el<HTMLDivElement>('legend');
  legend.replaceChildren(crossingMini(), ringMini());
  const ref = el<HTMLDivElement>('reference');
  ref.replaceChildren(referenceCard('back'), referenceCard('front'));
}

function renderAll(): void {
  renderViews();
  renderSidebar();
  renderActPanel();
  renderChecks();
}

function init(): void {
  mountBoard('back');
  mountBoard('front');
  renderLegendAndReference();
  store.subscribe(() => renderAll());
  document.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === 'z') {
      ev.preventDefault();
      ev.shiftKey ? store.redo() : store.undo();
    }
  });
  renderAll();
}

init();
