import type { Store } from './types-local';
import { h } from '../dom';
import { formatTime } from '../time';
import { snapshotAt } from '../scheduler';
import { cueText } from '../edit';

/** 字幕屏预览：看得见谁在屏上、谁被推迟/挤掉、下一处补显时刻 */
export function renderPreview(store: Store): HTMLElement {
  const state = store.get();
  const version = state.versions[state.activeVersionId];
  const sched = store.scheduleActive();
  const snap = snapshotAt(version.cues, sched, state.clock);

  const host = h('div', { class: 'preview-host' });
  const screen = h('div', {
    class: `screen screen-${state.mode}`,
    attrs: { 'data-lanes': String(sched.laneCount) },
  });

  // 固定行数的字幕行：宽屏两行、窄屏一行，空位也要画出来
  for (let lane = 0; lane < sched.laneCount; lane += 1) {
    const item = snap.visible.find((v) => v.lane === lane);
    const line = h('div', { class: `subtitle-line spk-${item?.cue.speaker ?? 'none'}` });
    if (item) {
      line.appendChild(h('span', { class: 'spk-tag', text: item.cue.speaker }));
      line.appendChild(h('span', { class: 'sub-text', text: cueText(item.cue) }));
      line.addEventListener('click', () => store.set({ selectedCueId: item.cue.id }));
    } else {
      line.appendChild(h('span', { class: 'sub-empty', text: '（空行）' }));
    }
    screen.appendChild(line);
  }
  host.appendChild(screen);

  // 等待 / 被挤掉的字幕
  const queueBox = h('div', { class: 'queue-box' });
  if (snap.waiting.length === 0) {
    queueBox.appendChild(h('div', { class: 'queue-empty', text: '当前没有排队等待的字幕' }));
  } else {
    for (const w of snap.waiting) {
      const row = h('div', { class: 'queue-row' });
      row.appendChild(h('span', { class: `spk-dot spk-${w.cue.speaker}` }));
      row.appendChild(h('span', { class: 'queue-text', text: cueText(w.cue) }));
      const next =
        w.nextFreeAt === null
          ? '无补显机会（已被挤掉）'
          : `下一处可补显：${formatTime(w.nextFreeAt)}`;
      row.appendChild(h('span', { class: 'queue-next', text: next }));
      row.appendChild(
        h('button', {
          class: 'mini-btn',
          text: '跳转',
          on: { click: () => store.set({ selectedCueId: w.cue.id, clock: w.cue.start, playing: false }) },
        }),
      );
      queueBox.appendChild(row);
    }
  }
  host.appendChild(queueBox);
  host.appendChild(
    h('div', { class: 'clock-readout', text: `播放头 ${formatTime(state.clock)} · ${state.mode === 'wide' ? '宽屏·两行' : '窄屏·一行'}` }),
  );
  return host;
}
