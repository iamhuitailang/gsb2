import { button, node, stage } from './ui.js';

const reference = import('/reference/inspection-notes.mjs');
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
button('inspection', "修订校准依据", async () => {
  const { guides } = await reference;
  const summary = guides.slice(0, 7).map(note => node('li', {}, note.label + ' · ' + note.figure));
  const list = node('ol'); list.append(...summary);
  area.replaceChildren(node('h2', {}, "修订校准依据"), list);
  area.hidden = false;
});
