import { button, node, stage } from './ui.js';

// 核对资料仅在首次打开面板时按需加载，并复用同一份模块：未打开则零资源请求。
let notesModule;
const loadNotes = () => notesModule ??= import('/reference/inspection-notes.mjs');
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
button('inspection', '签认核对资料', async () => {
  const { guides } = await loadNotes();
  const summary = guides.slice(0, 7).map(note => node('li', {}, note.label + ' · ' + note.figure));
  const list = node('ol'); list.append(...summary);
  area.replaceChildren(node('h2', {}, '签认核对资料'), list);
  area.hidden = false;
});
