import './styles.css';
import { createStore } from './domain/store';
import { renderBoard } from './ui/board';
import { renderPanel } from './ui/panel';
import type { SideId } from './domain/types';

const store = createStore();

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <header class="app-header">
    <h1>花边残片拼接核对板</h1>
    <p>方格纸上按记号位置核对残片：拖动靠近试接、旋转转向、逐点看对齐/矛盾/未知，确认接缝后接成整体。</p>
  </header>
  <main class="layout">
    <div class="board-wrap">
      <svg id="board"></svg>
    </div>
    <aside id="panel" class="panel"></aside>
  </main>
`;

const svg = document.querySelector<SVGSVGElement>('#board')!;
const panel = document.querySelector<HTMLElement>('#panel')!;

// 点边试接的“第一条边”暂存
let firstPick: { id: string; side: SideId } | null = null;

store.subscribe((state) => {
  renderBoard(svg, state, {
      onDrag: (id, dx, dy) => store.move(id, dx, dy),
      onSelect: (id) => {
        store.select(id);
        firstPick = null;
      },
      onPickEdge: (id, side) => {
        if (!firstPick) {
          firstPick = { id, side };
          store.setNotice(`已选第一条边：${labelOf(state, id)} 的 ${side} 边，再点另一片残片的一条边开始试接`);
          return;
        }
        if (firstPick.id === id) {
          firstPick = { id, side };
          store.setNotice(`已改选第一条边：${labelOf(state, id)} 的 ${side} 边`);
          return;
        }
        const a = firstPick;
        firstPick = null;
        store.startTrial(a.id, id, a.side, side);
      },
  });
  renderPanel(panel, state, store);
});

function labelOf(state: ReturnType<typeof store.getState>, id: string): string {
  return state.fragments.find((f) => f.spec.id === id)?.spec.label ?? id;
}

// 冒烟测试钩子：?smoke=preset 自动载入固定样例，?smoke=trial 自动打开丁戊试接
if (new URLSearchParams(location.search).get('smoke') === 'preset') {
  store.loadPreset();
} else if (new URLSearchParams(location.search).get('smoke') === 'trial') {
  store.startTrial('ding', 'wu', 'E', 'W');
}
