import type { Store } from './types-local';
import { h } from '../dom';
import { formatDuration, formatTime, uid } from '../time';
import {
  LockedError,
  cueText,
  removeWord,
  setLaneOverride,
  setLock,
  setMinVisibleMs,
  splitAtWord,
} from '../edit';

function flashError(message: string): void {
  const bar = document.getElementById('error-bar');
  if (!bar) return;
  bar.textContent = message;
  bar.classList.add('show');
  window.setTimeout(() => bar.classList.remove('show'), 2600);
}

export function renderEditor(store: Store): HTMLElement {
  const state = store.get();
  const version = state.versions[state.activeVersionId];
  const cue = version.cues.find((c) => c.id === state.selectedCueId) ?? null;
  const host = h('div', { class: 'editor-host' });

  if (!cue) {
    host.appendChild(h('div', { class: 'panel-placeholder', text: '在时间轴点选一条字幕进行编辑' }));
    return host;
  }

  const muted = (locked: boolean) => (locked ? { attrs: { disabled: true } } : {});

  // —— 基础信息：源稿时间只读 ——
  host.appendChild(
    h('div', { class: 'field-group' }, [
      h('div', { class: 'field-title', text: `字幕 ${cue.id}` }),
      h('div', { class: 'field-row' }, [
        h('span', { class: `spk-dot spk-${cue.speaker}` }),
        h('span', { text: `说话人 ${cue.speaker}（小样固定，不识别）` }),
      ]),
      h('div', { class: 'field-row source-time', text: `源稿时间（不可改）：${formatTime(cue.sourceStart)} → ${formatTime(cue.sourceEnd)}` }),
      h('div', { class: 'field-row', text: `工作时间：${formatTime(cue.start)} → ${formatTime(cue.end)}（时长 ${formatDuration(cue.end - cue.start)}，拖时间轴调整）` }),
    ]),
  );

  // —— 词级：切词、在词前剪开 ——
  const wordBox = h('div', { class: 'field-group' }, [h('div', { class: 'field-title', text: '词级操作' })]);
  const wordRow = h('div', { class: 'word-row' });
  cue.words.forEach((word, i) => {
    const chip = h('div', {
      class: 'word-chip',
      attrs: { title: `${formatTime(word.start)} → ${formatTime(word.end)}` },
    }, [
      h('span', { text: word.text }),
      h('button', {
        class: 'word-btn cut',
        text: '✂',
        attrs: { title: '切掉这个词', ...(cue.lock.content ? { disabled: true } : {}) },
        on: {
          click: () => {
            try {
              store.updateActiveVersion((v) => ({ ...v, cues: removeWord(v.cues, cue.id, word.id) }));
            } catch (err) {
              if (err instanceof LockedError) flashError(err.message);
            }
          },
        },
      }),
      h('button', {
        class: 'word-btn split',
        text: '⎵',
        attrs: { title: '在这个词之前剪开', ...(cue.lock.content || i === 0 ? { disabled: true } : {}) },
        on: {
          click: () => {
            try {
              const newId = uid('cue');
              store.updateActiveVersion((v) => ({ ...v, cues: splitAtWord(v.cues, cue.id, i, newId) }));
              store.set({ selectedCueId: newId });
            } catch (err) {
              if (err instanceof LockedError) flashError(err.message);
            }
          },
        },
      }),
    ]);
    wordRow.appendChild(chip);
  });
  wordBox.appendChild(wordRow);
  wordBox.appendChild(h('div', { class: 'field-hint', text: '✂ 切词后工作起止自动收敛，最短可见时长会立即重新检查' }));
  host.appendChild(wordBox);

  // —— 同刻上下位置 ——
  const laneBox = h('div', { class: 'field-group' }, [h('div', { class: 'field-title', text: '同刻上下显示位置' })]);
  const laneRow = h('div', { class: 'btn-row' });
  const laneOptions: [string, 0 | 1 | null][] = [
    ['自动', null],
    ['固定第 1 行', 0],
    ['固定第 2 行', 1],
  ];
  for (const [label, lane] of laneOptions) {
    const active = cue.laneOverride === lane;
    laneRow.appendChild(
      h('button', {
        class: `seg-btn ${active ? 'active' : ''}`,
        ...muted(cue.lock.position),
        text: label,
        on: {
          click: () => {
            try {
              store.updateActiveVersion((v) => ({ ...v, cues: setLaneOverride(v.cues, cue.id, lane) }));
            } catch (err) {
              if (err instanceof LockedError) flashError(err.message);
            }
          },
        },
      }),
    );
  }
  laneBox.appendChild(laneRow);
  laneBox.appendChild(h('div', { class: 'field-hint', text: '窄屏只有一行：固定第 2 行会被夹到第 1 行并按抢行报告' }));
  host.appendChild(laneBox);

  // —— 最短可见时长 ——
  const minBox = h('div', { class: 'field-group' }, [h('div', { class: 'field-title', text: '最短可见时长' })]);
  const minInput = h('input', {
    attrs: { type: 'number', min: '0', step: '50', value: String(cue.minVisibleMs) },
  }) as HTMLInputElement;
  minInput.addEventListener('change', () => {
    store.updateActiveVersion((v) => ({ ...v, cues: setMinVisibleMs(v.cues, cue.id, Number(minInput.value)) }));
  });
  minBox.appendChild(h('div', { class: 'field-row' }, [minInput, h('span', { text: 'ms' })]));
  host.appendChild(minBox);

  // —— 锁 ——
  const lockBox = h('div', { class: 'field-group' }, [h('div', { class: 'field-title', text: '锁定手工成果' })]);
  const lockRow = h('div', { class: 'btn-row' });
  const lockOptions: [string, 'position' | 'content'][] = [
    ['锁位置', 'position'],
    ['锁内容', 'content'],
  ];
  for (const [label, key] of lockOptions) {
    const on = cue.lock[key];
    lockRow.appendChild(
      h('button', {
        class: `seg-btn ${on ? 'active lock-on' : ''}`,
        text: `${on ? '🔒 ' : ''}${label}`,
        on: {
          click: () => store.updateActiveVersion((v) => ({ ...v, cues: setLock(v.cues, cue.id, { [key]: !on }) })),
        },
      }),
    );
  }
  lockBox.appendChild(lockRow);
  host.appendChild(lockBox);

  host.appendChild(h('div', { class: 'field-hint', text: `当前文本：${cueText(cue)}` }));
  return host;
}
