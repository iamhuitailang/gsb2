import { button, node, stage } from './ui.js';
import { currentRecord } from './records.js';

// 冷开不拉取核对资料，仅在用户首次打开时按需加载；重复打开复用同一份结果
let loading;
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
button('inspection', '签认核对资料', async () => {
  loading ??= import('/reference/inspection-notes.mjs');
  const { guides } = await loading;
  const key = currentRecord();
  const summary = guides.slice(0, 7).map(note => node('li', {}, note.label + ' · ' + note.figure));
  const list = node('ol'); list.append(...summary);
  area.replaceChildren(
    node('h2', {}, `签认核对资料 · 当前记录 ${key}`),
    node('p', {}, `对应条目（记录 ${key}）：${guides[0].label}`),
    list,
  );
  area.hidden = false;
});
