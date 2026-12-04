import type { Store } from './types-local';
import { h } from '../dom';
import { BOOKMARKS } from '../data';
import { downloadText, exportSrt } from '../export';

export function renderTopBar(store: Store): HTMLElement {
  const state = store.get();
  const bar = h('div', { class: 'topbar' });

  // 版本切换
  const versionGroup = h('div', { class: 'tb-group' }, [h('span', { class: 'tb-label', text: '版本' })]);
  for (const version of Object.values(state.versions)) {
    versionGroup.appendChild(
      h('button', {
        class: `seg-btn ${version.id === state.activeVersionId ? 'active' : ''}`,
        text: version.label,
        on: {
          click: () =>
            store.set({
              activeVersionId: version.id,
              compareVersionId: null,
              selectedCueId: null,
              clock: 0,
              playing: false,
            }),
        },
      }),
    );
  }
  bar.appendChild(versionGroup);

  // 播放控制
  const playGroup = h('div', { class: 'tb-group' });
  playGroup.appendChild(
    h('button', {
      class: 'seg-btn',
      text: state.playing ? '⏸ 暂停' : '▶ 播放',
      on: { click: () => store.set({ playing: !state.playing }) },
    }),
  );
  playGroup.appendChild(
    h('button', {
      class: 'seg-btn',
      text: '⏮ 归零',
      on: { click: () => store.set({ clock: 0, playing: false }) },
    }),
  );
  bar.appendChild(playGroup);

  // 屏幕模式
  const modeGroup = h('div', { class: 'tb-group' }, [h('span', { class: 'tb-label', text: '屏幕' })]);
  for (const mode of [
    ['wide', '宽屏·两行'],
    ['narrow', '窄屏·一行'],
  ] as const) {
    modeGroup.appendChild(
      h('button', {
        class: `seg-btn ${state.mode === mode[0] ? 'active' : ''}`,
        text: mode[1],
        on: { click: () => store.set({ mode: mode[0] }) },
      }),
    );
  }
  bar.appendChild(modeGroup);

  // 导出（携带未解决冲突）
  bar.appendChild(
    h('button', {
      class: 'seg-btn export-btn',
      text: '导出 SRT 预览（含冲突）',
      on: {
        click: () => {
          const version = state.versions[state.activeVersionId];
          const sched = store.scheduleActive();
          downloadText(`${version.id}-preview.srt`, exportSrt(version, sched.conflicts, version.cues));
        },
      },
    }),
  );

  // 样例跳转
  const markGroup = h('div', { class: 'tb-group bookmarks' }, [h('span', { class: 'tb-label', text: '样例跳转' })]);
  for (const mark of BOOKMARKS) {
    markGroup.appendChild(
      h('button', {
        class: 'seg-btn bookmark-btn',
        attrs: { title: mark.hint },
        text: mark.label,
        on: { click: () => store.set({ clock: mark.at, playing: false }) },
      }),
    );
  }
  bar.appendChild(markGroup);

  return bar;
}
