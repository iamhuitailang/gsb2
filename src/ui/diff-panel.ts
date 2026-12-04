import type { Store } from './types-local';
import { h } from '../dom';
import { formatTime } from '../time';
import { diffVersions } from '../diff';

export function renderDiff(store: Store): HTMLElement {
  const state = store.get();
  const host = h('div', { class: 'diff-host' });
  const active = state.versions[state.activeVersionId];

  const select = h('select', {
    attrs: { 'aria-label': '选择对比版本' },
    on: {
      change: (e) => {
        const value = (e.target as HTMLSelectElement).value;
        store.set({ compareVersionId: value === '' ? null : value });
      },
    },
  }) as HTMLSelectElement;
  select.appendChild(h('option', { attrs: { value: '' }, text: '不对比' }));
  for (const version of Object.values(state.versions)) {
    if (version.id === state.activeVersionId) continue;
    select.appendChild(
      h('option', {
        attrs: { value: version.id, ...(state.compareVersionId === version.id ? { selected: true } : {}) },
        text: version.label,
      }),
    );
  }

  host.appendChild(h('div', { class: 'panel-heading' }, [h('span', { text: '版本对比（按实际可见时间）' })]));
  host.appendChild(select);

  if (!state.compareVersionId) {
    host.appendChild(h('div', { class: 'panel-placeholder', text: '选择另一版本后，按实际可见片段找漏字和遮挡' }));
    return host;
  }

  const other = state.versions[state.compareVersionId];
  const findings = diffVersions(
    active,
    store.scheduleVersion(active.id),
    other,
    store.scheduleVersion(other.id),
  );

  host.appendChild(
    h('div', { class: 'panel-sub', text: `${active.label} ↔ ${other.label}，共 ${findings.length} 处` }),
  );
  if (findings.length === 0) {
    host.appendChild(h('div', { class: 'panel-placeholder', text: '两个版本的实际可见内容一致' }));
    return host;
  }

  const list = h('div', { class: 'diff-list' });
  for (const finding of findings) {
    const row = h('div', { class: `diff-row diff-${finding.type}` });
    row.appendChild(
      h('div', { class: 'conflict-head' }, [
        h('span', { class: `conflict-tag tag-${finding.type === 'cover' ? 'collision' : 'min-duration'}`, text: finding.type === 'cover' ? '遮挡' : '漏字' }),
        h('span', { class: 'conflict-at', text: formatTime(finding.at) }),
        h('button', {
          class: 'mini-btn',
          text: '定位原句',
          on: { click: () => store.set({ selectedCueId: finding.cueId, clock: finding.at, playing: false }) },
        }),
      ]),
    );
    row.appendChild(h('div', { class: 'conflict-msg', text: finding.message }));
    list.appendChild(row);
  }
  host.appendChild(list);
  return host;
}
