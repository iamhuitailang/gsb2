import type { Conflict, Store } from './types-local';
import { h } from '../dom';
import { formatTime } from '../time';

const TYPE_LABEL: Record<Conflict['type'], string> = {
  deferred: '推迟',
  dropped: '挤掉',
  collision: '抢行',
  'min-duration': '最短时长',
};

export function renderConflicts(store: Store): HTMLElement {
  const sched = store.scheduleActive();
  const host = h('div', { class: 'conflict-host' });
  host.appendChild(
    h('div', { class: 'panel-heading' }, [
      h('span', { text: `排布冲突（${sched.conflicts.length}）` }),
      h('span', { class: 'panel-sub', text: `按 ${sched.laneCount} 行容量实时重算` }),
    ]),
  );

  if (sched.conflicts.length === 0) {
    host.appendChild(h('div', { class: 'panel-placeholder', text: '当前排布没有冲突' }));
    return host;
  }

  const list = h('div', { class: 'conflict-list' });
  for (const conflict of sched.conflicts) {
    const row = h('div', { class: `conflict-row type-${conflict.type}` });
    row.appendChild(
      h('div', { class: 'conflict-head' }, [
        h('span', { class: `conflict-tag tag-${conflict.type}`, text: TYPE_LABEL[conflict.type] }),
        h('span', { class: 'conflict-at', text: formatTime(conflict.at) }),
        h('button', {
          class: 'mini-btn',
          text: '定位',
          on: {
            click: () =>
              store.set({ selectedCueId: conflict.cueId, clock: conflict.at, playing: false }),
          },
        }),
      ]),
    );
    row.appendChild(h('div', { class: 'conflict-msg', text: conflict.message }));
    if (conflict.nextFreeAt !== undefined && conflict.nextFreeAt !== null) {
      row.appendChild(
        h('div', { class: 'conflict-next' }, [
          h('span', { text: `下一处补显时刻：${formatTime(conflict.nextFreeAt)}` }),
          h('button', {
            class: 'mini-btn',
            text: '跳到该时刻',
            on: { click: () => store.set({ clock: conflict.nextFreeAt!, playing: false }) },
          }),
        ]),
      );
    }
    list.appendChild(row);
  }
  host.appendChild(list);
  return host;
}
