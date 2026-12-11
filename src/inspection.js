import { button, node, stage } from './ui.js';

// 整册校准目录是对照时才需要的大资料：动态 import 写在点击处理里，
// 冷开不会发起 /reference/inspection-notes.mjs 请求。
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);

function currentGroup() {
  return document.body.dataset.group === 'B' ? 'B' : 'A';
}

function renderCatalog(guides, batchGuides) {
  const group = currentGroup();
  const total = Array.isArray(guides) ? guides.length : 0;
  const requested = Number(batchGuides?.[group]);
  const no = Number.isInteger(requested) && requested >= 1 && requested <= total
    ? requested
    : (group === 'B' ? 2 : 1);
  const own = guides[no - 1];

  area.dataset.group = group;
  area.dataset.calibNo = String(no);

  const match = node('p', {
    id: 'calib-match',
    class: 'calib-match',
    'data-guide-no': String(no),
  }, `当前 ${group} 位交接记录对应的校准条目：${own.label}（校准样本指纹 ${own.figure}）`);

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

  area.replaceChildren(node('h2', {}, '整册校准目录'), match, list);
  area.hidden = false;
  const current = area.querySelector('#calib-current-entry');
  if (current) current.scrollIntoView({ block: 'nearest' });
}

button('inspection', '整册校准目录', async () => {
  try {
    const catalog = await import('/reference/inspection-notes.mjs');
    renderCatalog(catalog.guides, catalog.batchGuides);
  } catch (error) {
    area.replaceChildren(
      node('h2', {}, '整册校准目录'),
      node('p', { id: 'calib-error', class: 'calib-error' },
        '校准目录暂时无法读取：' + (error?.message || String(error))),
    );
    area.hidden = false;
  }
});
