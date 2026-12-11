import { button, node, stage } from './ui.js';
import { config } from './config.js';

// 场记校准表（570 条、带样本指纹）只在「对照」时才需要。
// 旧版在模块顶层就发起动态 import，页面冷开（甚至只看当前记录）时浏览器
// 立刻请求 /reference/inspection-notes.mjs。现在 import 只发生在按钮点击
// 处理里：未打开校准表时该资料零资源请求，启动包也保持精简。
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);

let catalogPromise = null;
let catalog = null;

function currentGroup() {
  return document.body.dataset.group === 'B' ? 'B' : 'A';
}

// 两个圆周方向（A/B）各固定对应校准表中的一条；优先用构建脚本导出的
// batchGuides，没有导出时按同一套确定性映射回退，仍能算出对应条目。
function ownGuideNo(guides, group, batchGuides) {
  const mapped = Number(batchGuides?.[group]);
  if (Number.isInteger(mapped) && mapped >= 1 && mapped <= guides.length) return mapped;
  return group === 'B'
    ? (config.uid * 7 + 13) % guides.length + 1
    : config.uid % guides.length + 1;
}

function renderCatalog() {
  if (!catalog) return;
  const { guides, batchGuides } = catalog;
  const group = currentGroup();
  const no = ownGuideNo(guides, group, batchGuides);
  const own = guides[no - 1];

  area.dataset.group = group;
  area.dataset.calibNo = String(no);

  const match = node('p', {
    id: 'calib-match',
    'data-group': group,
    'data-guide-no': String(no),
  }, `当前 ${group} 向圆周记录对应场记校准表第 ${no} 条：${own.label}（校准样本指纹 ${own.figure}）`);

  const list = node('ol', { id: 'calib-list', class: 'scrollbox' });
  const items = guides.map((note, index) => {
    const item = node('li', { 'data-guide-no': String(index + 1) }, `${note.label} · ${note.figure}`);
    if (index + 1 === no) {
      item.id = 'calib-current-entry';
      item.classList.add('calib-current');
    }
    return item;
  });
  list.append(...items);

  area.replaceChildren(node('h2', {}, '场记校准表'), match, list);
  area.hidden = false;

  const current = area.querySelector('#calib-current-entry');
  if (current) current.scrollIntoView({ block: 'nearest' });
}

button('inspection', '场记校准表', async () => {
  area.hidden = false;
  if (!catalogPromise) {
    area.replaceChildren(node('p', { id: 'calib-loading' }, '正在读取场记校准表…'));
    catalogPromise = import('/reference/inspection-notes.mjs');
  }
  try {
    catalog = await catalogPromise;
    renderCatalog();
  } catch (error) {
    catalogPromise = null; // 允许下次点击重试
    area.replaceChildren(node('p', { id: 'calib-error' }, '场记校准表暂时无法读取，请稍后重试。'));
    area.hidden = false;
  }
});

// 切换圆周方向后，已打开的校准表跟随显示新方向自己的对应条目。
document.addEventListener('paper:group-change', () => {
  if (!area.hidden && catalog) renderCatalog();
});
