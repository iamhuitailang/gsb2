import './styles.css';
import { createStore } from './store';
import { h, clear } from './dom';
import { renderTopBar } from './ui/topbar';
import { renderTimeline, syncPlayhead } from './ui/timeline';
import { renderPreview } from './ui/preview';
import { renderEditor } from './ui/editor';
import { renderConflicts } from './ui/conflicts';
import { renderDiff } from './ui/diff-panel';

const store = createStore();

function mount(id: string, node: Node): void {
  const host = document.getElementById(id);
  if (!host) return;
  clear(host);
  host.appendChild(node);
}

function render(): void {
  mount('topbar-host', renderTopBar(store));
  mount('timeline-host', renderTimeline(store));
  mount('preview-host', renderPreview(store));
  mount('editor-host', renderEditor(store));
  mount('conflicts-host', renderConflicts(store));
  mount('diff-host', renderDiff(store));
  syncPlayhead(store);
}

const app = document.getElementById('app')!;
app.appendChild(
  h('div', { class: 'app-shell' }, [
    h('div', { id: 'topbar-host' }),
    h('div', { class: 'workspace' }, [
      h('div', { class: 'col col-left' }, [
        h('section', { class: 'card' }, [h('h2', { text: '时间轴（按说话人泳道，拖动整条/拖边调起止）' }), h('div', { id: 'timeline-host' })]),
        h('section', { class: 'card' }, [h('h2', { text: '字幕屏预览' }), h('div', { id: 'preview-host' })]),
      ]),
      h('div', { class: 'col col-right' }, [
        h('section', { class: 'card' }, [h('h2', { text: '字幕编辑' }), h('div', { id: 'editor-host' })]),
        h('section', { class: 'card' }, [h('h2', { text: '冲突检查' }), h('div', { id: 'conflicts-host' })]),
        h('section', { class: 'card' }, [h('h2', { text: '版本对比' }), h('div', { id: 'diff-host' })]),
      ]),
    ]),
    h('div', { id: 'error-bar', class: 'error-bar' }),
  ]),
);

store.subscribe(render);
render();

// 播放循环：只走 setClock + 轻量同步，不触发整体重渲染
let lastFrame = performance.now();
function frame(now: number): void {
  const dt = now - lastFrame;
  lastFrame = now;
  const state = store.get();
  if (state.playing) {
    const duration = state.versions[state.activeVersionId].duration;
    const next = state.clock + dt;
    if (next >= duration) {
      store.setClock(duration, false);
      store.set({ playing: false });
    } else {
      store.setClock(next);
    }
    syncPlayhead(store);
    // 预览区按帧刷新（排队状态随时间变化）
    mount('preview-host', renderPreview(store));
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
