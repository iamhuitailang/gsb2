import type { Store } from './state';
import { VISIBILITY_SHORT, type Visibility } from '../a11y/types';
import { flatten } from '../a11y/tree';

type Position = 'before' | 'after' | 'child';

export function renderTree(store: Store): HTMLElement {
  const host = document.createElement('div');
  host.className = 'panel';

  const head = document.createElement('h2');
  head.textContent = '文档结构（拖动行可调整位置）';
  const addRootBtn = document.createElement('button');
  addRootBtn.className = 'tiny';
  addRootBtn.textContent = '+ 顶层块';
  addRootBtn.onclick = () => store.addChild(null);
  head.append(addRootBtn);
  host.append(head);

  const body = document.createElement('div');
  body.className = 'panel-body';
  host.append(body);

  const draw = (): void => {
    body.innerHTML = '';
    const flat = flatten(store.tree);
    const vis = store.visibility;
    const names = store.names;

    for (const { node, depth } of flat) {
      const info = vis.get(node.id)!;
      const row = document.createElement('div');
      row.className = 'tree-row';
      if (node.id === store.selectedId) row.classList.add('selected');

      const line = document.createElement('div');
      line.className = 'tree-line';
      line.style.paddingLeft = `${8 + depth * 18}px`;
      line.draggable = true;
      line.ondragstart = (e) => {
        e.dataTransfer?.setData('text/plain', node.id);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
      };
      line.ondragend = () => row.classList.remove('dragging');
      line.onclick = () => store.select(node.id);

      const title = document.createElement('span');
      title.className = 'tree-title';
      title.textContent = node.title;

      const text = document.createElement('span');
      text.className = 'tree-text';
      text.textContent = node.text;

      const badge = document.createElement('span');
      badge.className = `badge badge-${node.visibility}`;
      badge.textContent = VISIBILITY_SHORT[node.visibility];

      line.append(title, text, badge);

      const nodeIssues = names.get(node.id)?.issues ?? [];
      if (nodeIssues.length) {
        const warn = document.createElement('span');
        warn.className = 'badge badge-issue';
        warn.textContent = `${nodeIssues.length} 个引用问题`;
        line.append(warn);
      }
      if (!info.visuallyVisible) line.classList.add('visually-gone');

      row.append(line);

      if (info.hiddenBy) {
        const note = document.createElement('div');
        note.className = 'occlude-note';
        note.textContent = `被第 ${info.hiddenBy.depth + 1} 层「${info.hiddenBy.title}」的完全隐藏遮住 —— 本块自身是「${VISIBILITY_SHORT[info.own]}」，单独打开不会漏出`;
        row.append(note);
      }

      row.append(dropZone(store, node.id, 'before', depth));
      row.append(dropZone(store, node.id, 'child', depth));
      row.append(dropZone(store, node.id, 'after', depth));
      body.append(row);
    }

    const legend = document.createElement('div');
    legend.className = 'legend';
    legend.innerHTML =
      '<span class="lg-normal">普通：视觉+读屏</span><span class="lg-decorative">装饰：仅跳过本块朗读</span><span class="lg-srOnly">辅助阅读：仅读屏可见</span><span class="lg-hidden">完全隐藏：连子树消失</span>';
    body.append(legend);
  };

  store.subscribe(draw);
  draw();
  return host;
}

function dropZone(store: Store, targetId: string, position: Position, depth: number): HTMLElement {
  const zone = document.createElement('div');
  zone.className = 'drop-zone';
  zone.title = position === 'child' ? `拖入「成为子项」（缩进 ${depth + 2} 层）` : `拖到${position === 'before' ? '前面' : '后面'}`;
  zone.ondragover = (e) => {
    e.preventDefault();
    zone.classList.add(position === 'child' ? 'over-child' : 'over');
  };
  zone.ondragleave = () => zone.classList.remove('over', 'over-child');
  zone.ondrop = (e) => {
    e.preventDefault();
    zone.classList.remove('over', 'over-child');
    const sourceId = e.dataTransfer?.getData('text/plain');
    if (sourceId) store.move(sourceId, targetId, position);
  };
  return zone;
}

export const VISIBILITY_OPTIONS: Visibility[] = ['normal', 'decorative', 'srOnly', 'hidden'];
