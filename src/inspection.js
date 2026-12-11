import { button, node, stage } from './ui.js';

const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
let reference;
button('inspection', "修订校准依据", async () => {
  reference ??= await import('/reference/inspection-notes.mjs');
  const { guides } = reference;
  const summary = guides.slice(0, 7).map(note => node('li', {}, note.label + ' · ' + note.figure));
  const list = node('ol'); list.append(...summary);
  area.replaceChildren(node('h2', {}, "修订校准依据"), list);
  area.hidden = false;
});
