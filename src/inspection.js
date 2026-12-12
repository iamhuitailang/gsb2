import { button, node, stage } from './ui.js';
import { session } from './state.js';

const sources = {
  A: () => import('/reference/inspection-A.mjs'),
  B: () => import('/reference/inspection-B.mjs'),
};
const loaded = {};
function load(group) {
  return loaded[group] ??= sources[group]().then(
    module => module.reference,
    error => { delete loaded[group]; throw error; }
  );
}
const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
async function render() {
  const group = session.current;
  const reference = await load(group);
  if (area.hidden || session.current !== group) return;
  const rows = reference.entries.slice(0, 7).map(entry => node('li', {}, entry.label + ' · ' + entry.figure));
  const list = node('ol');
  list.append(...rows);
  area.replaceChildren(node('h2', {}, reference.label), node('p', {}, reference.referenceValue), list);
  area.dataset.group = reference.group;
}
button('inspection', "声部频段标定", () => { area.hidden = false; render(); });
export function syncInspection() { if (!area.hidden) render(); }
