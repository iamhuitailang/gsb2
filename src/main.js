import { fixture } from './fixture.js';
import { config } from './config.js';

const byId = id => document.getElementById(id);
const controls = byId('controls');
const stage = byId('stage');
const query = byId('query');
const status = byId('status');
let marks = 0;
byId('quick').addEventListener('click', () => { byId('quick-count').textContent = String(++marks); });

function button(id, label, handler) {
  const element = document.createElement('button');
  element.type = 'button';
  element.id = id;
  element.textContent = label;
  element.addEventListener('click', handler);
  controls.append(element);
  return element;
}

function report(text, values = {}) {
  if (text != null) status.textContent = text;
  for (const [key, value] of Object.entries(values)) status.dataset[key] = value;
}

function metric(name, action) {
  const begin = performance.now();
  const result = action();
  performance.measure(name, { start: begin, end: performance.now() });
  return result;
}

fixture({ config, byId, controls, stage, query, button, report, metric });
