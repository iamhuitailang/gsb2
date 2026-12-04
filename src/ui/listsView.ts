import type { Store } from './state';
import { readingList, visibleList } from '../a11y/visibility';
import { VISIBILITY_SHORT } from '../a11y/types';

type Tab = 'visual' | 'reading';

export function renderLists(store: Store): HTMLElement {
  const host = document.createElement('div');
  host.className = 'panel';

  let tab: Tab = 'reading';

  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  const btnReading = document.createElement('button');
  btnReading.textContent = '线性阅读清单（读屏）';
  const btnVisual = document.createElement('button');
  btnVisual.textContent = '看得见的内容';
  tabs.append(btnReading, btnVisual);

  const body = document.createElement('div');
  body.className = 'panel-body';
  host.append(tabs, body);

  const draw = (): void => {
    btnReading.className = tab === 'reading' ? 'active' : '';
    btnVisual.className = tab === 'visual' ? 'active' : '';
    body.innerHTML = '';

    const vis = store.visibility;
    const names = store.names;
    const nodes = tab === 'reading' ? readingList(store.tree) : visibleList(store.tree);

    if (!nodes.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-hint';
      empty.textContent = '这份清单为空：所有块都被隐藏或装饰跳过了';
      body.append(empty);
      return;
    }

    nodes.forEach((node, i) => {
      const info = vis.get(node.id)!;
      const row = document.createElement('div');
      row.className = 'list-row';
      row.style.cursor = 'pointer';
      row.onclick = () => store.select(node.id);

      const idx = document.createElement('span');
      idx.className = 'list-index';
      idx.textContent = `${String(i + 1).padStart(2, '0')}.`;

      const main = document.createElement('div');
      const spoken = document.createElement('div');
      spoken.className = 'list-spoken';
      spoken.textContent = names.get(node.id)?.spoken ?? node.title;
      const meta = document.createElement('div');
      meta.className = 'ref-flow';
      const segCount = node.nameRefs.length;
      meta.textContent = segCount
        ? `结构名「${node.title}」· 朗读名由 ${segCount} 处引用拼接 · 自身类型：${VISIBILITY_SHORT[info.own]}`
        : `结构名「${node.title}」· 朗读自身文字 · 类型：${VISIBILITY_SHORT[info.own]}`;
      main.append(spoken, meta);

      const right = document.createElement('span');
      right.className = 'list-meta';
      right.textContent = node.id;

      row.append(idx, main, right);
      body.append(row);
    });
  };

  btnReading.onclick = () => {
    tab = 'reading';
    draw();
  };
  btnVisual.onclick = () => {
    tab = 'visual';
    draw();
  };

  store.subscribe(draw);
  draw();
  return host;
}
