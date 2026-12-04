import type { Cue, Store } from './types-local';
import { h, clear } from '../dom';
import { formatTime } from '../time';
import { LockedError, cueText, dragEdge, dragMove } from '../edit';

const PX_PER_SEC = 55;
const LANE_LABEL_W = 64;

type DragState =
  | { kind: 'move'; cueId: string; pointerStartX: number; origStart: number }
  | { kind: 'edge'; cueId: string; edge: 'start' | 'end'; pointerStartX: number };

// 模块级单例：时间轴会随状态变化整体重绘，但拖拽会话必须跨重绘存活，
// window 监听器也只能注册一次，否则旧闭包里的 drag 状态与新 DOM 脱节。
let drag: DragState | null = null;
let dragStore: Store | null = null;
let listenersBound = false;

function msToPx(ms: number): number {
  return (ms / 1000) * PX_PER_SEC;
}

function pxToMs(px: number): number {
  return (px / PX_PER_SEC) * 1000;
}

function flashError(message: string): void {
  const bar = document.getElementById('error-bar');
  if (!bar) return;
  bar.textContent = message;
  bar.classList.add('show');
  window.setTimeout(() => bar.classList.remove('show'), 2600);
}

/** 只在首次渲染时绑定一次全局指针收口 */
function initDrag(store: Store): void {
  if (listenersBound) return;
  listenersBound = true;
  dragStore = store;

  window.addEventListener('pointermove', (e: PointerEvent) => {
    if (!drag || !dragStore) return;
    const activeStore = dragStore;
    const version = activeStore.get().versions[activeStore.get().activeVersionId];
    const target = version.cues.find((c) => c.id === drag!.cueId);
    if (!target) return;
    const deltaMs = pxToMs(e.clientX - drag.pointerStartX);
    try {
      if (drag.kind === 'move') {
        const newStart = drag.origStart + deltaMs;
        activeStore.updateActiveVersion((v) => ({
          ...v,
          cues: dragMove(v.cues, target.id, newStart, v.duration),
        }));
      } else {
        const edgeDrag = drag;
        const boundary = (edgeDrag.edge === 'start' ? target.start : target.end) + deltaMs;
        activeStore.updateActiveVersion((v) => ({
          ...v,
          cues: dragEdge(v.cues, target.id, edgeDrag.edge, boundary),
        }));
      }
    } catch (err) {
      if (err instanceof LockedError) {
        flashError(err.message);
        drag = null;
      }
    }
  });

  window.addEventListener('pointerup', () => {
    drag = null;
  });
}

export function renderTimeline(store: Store): HTMLElement {
  initDrag(store);
  dragStore = store;
  const state = store.get();
  const version = state.versions[state.activeVersionId];
  const duration = version.duration;
  const widthPx = msToPx(duration);

  const wrap = h('div', { class: 'timeline-wrap' });
  const ruler = h('div', { class: 'ruler', style: { width: `${widthPx}px` } });
  for (let t = 0; t <= duration; t += 1000) {
    ruler.appendChild(
      h('div', {
        class: 'tick',
        style: { left: `${msToPx(t)}px` },
        text: `${t / 1000}s`,
      }),
    );
  }

  const lanes = h('div', { class: 'lanes', style: { width: `${widthPx}px` } });

  const playhead = h('div', {
    class: 'playhead',
    style: { left: `calc(${LANE_LABEL_W}px + ${msToPx(state.clock)}px)` },
  });

  function cueBlock(cue: Cue): HTMLElement {
    const left = msToPx(cue.start);
    const width = Math.max(10, msToPx(cue.end - cue.start));
    const selected = state.selectedCueId === cue.id;
    const classes = [
      'cue-block',
      `spk-${cue.speaker}`,
      selected ? 'selected' : '',
      cue.lock.position || cue.lock.content ? 'locked' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const block = h('div', {
      class: classes,
      style: { left: `${left}px`, width: `${width}px` },
      attrs: {
        'data-cue-id': cue.id,
        title: `${cue.id} · 源稿 ${formatTime(cue.sourceStart)}→${formatTime(cue.sourceEnd)}`,
      },
      on: {
        click: (e) => {
          e.stopPropagation();
          store.set({ selectedCueId: cue.id });
        },
        pointerdown: (e) => {
          const ev = e as PointerEvent;
          ev.stopPropagation();
          store.set({ selectedCueId: cue.id });
          // 不在元素上 setPointerCapture：pointermove/up 统一在 window 收口，
          // 且手动捕获在非活跃指针（合成事件/部分 headless 环境）下会抛 InvalidStateError
          drag = { kind: 'move', cueId: cue.id, pointerStartX: ev.clientX, origStart: cue.start };
        },
      },
    });

    block.appendChild(
      h('span', {
        class: 'cue-head',
        text: `${cue.speaker}${cue.laneOverride !== null ? ` · 第${cue.laneOverride + 1}行` : ''}`,
      }),
    );
    block.appendChild(h('span', { class: 'cue-text', text: cueText(cue) }));
    if (cue.lock.position || cue.lock.content) {
      block.appendChild(h('span', { class: 'lock-badge', text: '🔒' }));
    }

    for (const edge of ['start', 'end'] as const) {
      block.appendChild(
        h('div', {
          class: `edge-handle edge-${edge}`,
          attrs: { 'data-edge': edge },
          on: {
            pointerdown: (e) => {
              const ev = e as PointerEvent;
              ev.stopPropagation();
              drag = { kind: 'edge', cueId: cue.id, edge, pointerStartX: ev.clientX };
            },
          },
        }),
      );
    }
    return block;
  }

  for (const speaker of ['A', 'B'] as const) {
    const lane = h('div', { class: `lane lane-${speaker}` });
    lane.appendChild(h('div', { class: 'lane-label', text: `说话人 ${speaker}` }));
    const track = h('div', { class: 'lane-track', style: { width: `${widthPx}px` } });
    for (const cue of version.cues.filter((c) => c.speaker === speaker)) {
      track.appendChild(cueBlock(cue));
    }
    lane.appendChild(track);
    lanes.appendChild(lane);
  }

  // 游标点击定位（LANE_LABEL_W 为泳道标签的固定宽度）
  lanes.addEventListener('click', (e) => {
    if (e.target !== lanes && !(e.target as HTMLElement).classList.contains('lane-track')) return;
    const rect = lanes.getBoundingClientRect();
    const ms = pxToMs(e.clientX - rect.left + lanes.scrollLeft - LANE_LABEL_W);
    store.set({ clock: Math.max(0, Math.min(duration, ms)), playing: false });
  });

  wrap.append(ruler, lanes, playhead);
  return wrap;
}

/** 播放循环只移动游标与预览，不重建时间轴 DOM */
export function syncPlayhead(store: Store): void {
  const playhead = document.querySelector('.playhead') as HTMLElement | null;
  if (playhead) {
    playhead.style.left = `calc(${LANE_LABEL_W}px + ${msToPx(store.get().clock)}px)`;
  }
  document.querySelectorAll<HTMLElement>('.cue-block').forEach((block) => {
    block.classList.toggle(
      'on-air',
      store
        .get()
        .versions[store.get().activeVersionId]
        .cues.some(
          (c) =>
            c.id === block.dataset.cueId &&
            c.start <= store.get().clock &&
            store.get().clock < c.end,
        ),
    );
  });
}

export function rerenderTimeline(store: Store): void {
  const host = document.getElementById('timeline-host');
  if (!host) return;
  const scrollLeft = host.querySelector('.timeline-wrap')?.scrollLeft;
  clear(host);
  host.appendChild(renderTimeline(store));
  if (scrollLeft !== undefined) {
    const w = host.querySelector('.timeline-wrap');
    if (w) w.scrollLeft = scrollLeft;
  }
}
