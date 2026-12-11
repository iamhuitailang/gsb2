export const stage = document.querySelector('#stage');
export const output = document.querySelector('#status');
const controls = document.querySelector('#controls');
export function node(tag, attrs = {}, text = '') {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  element.textContent = text;
  return element;
}
export function button(id, label, run) {
  const element = node('button', { id, type: 'button' }, label);
  controls.append(element);
  element.addEventListener('click', run);
  return element;
}
export function field(id, label) {
  const input = node('input', { id, 'aria-label': label });
  const wrap = node('label', {}, label + ' ');
  wrap.append(input);
  controls.append(wrap);
  return input;
}
export function report(text, state = {}) {
  output.textContent = text;
  for (const [key, value] of Object.entries(state)) output.dataset[key] = value;
}
export const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
