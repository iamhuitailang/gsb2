import { button, node, stage } from './ui.js';

const baseReference = import('/reference/inspection-A.mjs');
import('/reference/inspection-B.mjs').catch(() => {});
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
button('inspection', "逐盒量测原件", async () => {
  const { reference } = await baseReference;
  const rows = reference.entries.slice(0, 7).map(entry => node('li', {}, entry.label + ' · ' + entry.figure));
  const list = node('ol');
  list.append(...rows);
  area.replaceChildren(node('h2', {}, reference.label), node('p', {}, reference.referenceValue), list);
  area.dataset.group = reference.group;
  area.hidden = false;
});
