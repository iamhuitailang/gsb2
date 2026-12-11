import { config } from './config.js';
import { button, node, stage } from './ui.js';

const GUIDE_COUNT = 570;
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);

// 修订校准依据是对照时才需要的大资料：动态 import 只在首次点击入口时调用，
// 冷开阶段不会产生 /reference/inspection-notes.mjs 请求。
let notesPromise = null;
let guides = null;

// 样本与校准册条目之间的稳定对应：由任务 uid 与样本编号确定性推导，
// 同一样本每次打开都落到同一条，便于当场回查自己的对应条目。
function guideNo(group) {
  return group === 'B'
    ? (config.uid * 7 + 13) % GUIDE_COUNT + 1
    : config.uid % GUIDE_COUNT + 1;
}

function currentGroup() {
  return document.body.dataset.group === 'B' ? 'B' : 'A';
}

function renderCatalog() {
  if (!guides) return;
  const group = currentGroup();
  const no = guideNo(group);
  const own = guides[no - 1];

  area.dataset.group = group;
  area.dataset.calibNo = String(no);

  const match = node('p', {
    id: 'calib-match',
    class: 'calib-match',
    'data-guide-no': String(no),
  }, `当前样本 ${group} 对应的修订校准条目：${own.label}（校准样本指纹 ${own.figure}）`);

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

  area.replaceChildren(node('h2', {}, '修订校准依据'), match, list);
  area.hidden = false;
  area.querySelector('#calib-current-entry')?.scrollIntoView({ block: 'nearest' });
}

button('inspection', '修订校准依据', async () => {
  try {
    if (!notesPromise) notesPromise = import('/reference/inspection-notes.mjs');
    const notes = await notesPromise;
    guides = notes.guides;
    renderCatalog();
  } catch {
    // 失败后清空缓存，允许再次点击入口重新请求；不影响主栏与附栏。
    notesPromise = null;
    guides = null;
    area.dataset.group = currentGroup();
    area.replaceChildren(node('p', { id: 'calib-error' },
      '修订校准依据读取失败，请再次点击入口重试。'));
    area.hidden = false;
  }
});

// 面板已打开时切换样本，校准条目立即跟随到新样本自己的条目，
// 避免状态栏已是新样本、面板仍高亮上一样本的旧条目。
window.addEventListener('sample-change', () => {
  if (!area.hidden && guides) renderCatalog();
});
