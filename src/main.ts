import './ui/styles.css';
import { Store } from './ui/state';
import { renderTree } from './ui/treeView';
import { renderLists } from './ui/listsView';
import { renderDetail } from './ui/detailView';
import { renderIssues } from './ui/issuesView';
import { renderSnapshots } from './ui/snapshotsView';

const store = new Store();

const header = document.createElement('header');
header.className = 'app-header';
header.innerHTML =
  '<h1>无障碍关系查看器</h1><span class="sub">配图说明可以只对读屏可见 · 图标朗读名可能借用远处一行字 · 拖动与删除后观察引用变化</span>';
const resetBtn = document.createElement('button');
resetBtn.textContent = '重置内置示例';
resetBtn.onclick = () => {
  store.reset();
};
header.append(resetBtn);

const colLeft = document.createElement('div');
colLeft.append(renderTree(store));

const colMid = document.createElement('div');
colMid.style.display = 'grid';
colMid.style.gap = '14px';
colMid.append(renderLists(store), renderSnapshots(store));

const colRight = document.createElement('div');
colRight.style.display = 'grid';
colRight.style.gap = '14px';
colRight.append(renderDetail(store), renderIssues(store));

const layout = document.createElement('main');
layout.className = 'layout';
layout.append(colLeft, colMid, colRight);

const app = document.querySelector('#app');
app?.append(header, layout);
