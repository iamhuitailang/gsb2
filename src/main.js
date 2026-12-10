const input = document.querySelector('#alias');
const list = document.querySelector('#records');
const status = document.querySelector('#status');
const result = document.querySelector('#audit-result');
const records = [];
let catalogue;
fetch('/cultivars.json').then(res => res.json()).then(value => { catalogue = value; });
function register() {
  const name = input.value.trim();
  if (!name) return;
  if (records.includes(name)) {
    status.textContent = '已有同名记录';
    return;
  }
  records.push(name);
  const row = document.createElement('li');
  row.textContent = name;
  list.append(row);
  status.textContent = `已登记 ${name}`;
  input.value = '';
}
function audit() {
  document.querySelector('#audit-panel').hidden = false;
  if (!catalogue) {
    result.textContent = '校对表暂不可用';
    return;
  }
  result.textContent = records.map(value => `${value} / ${catalogue[value] ?? '未在册'}`).join('、');
}
input.addEventListener('keydown', event => { if (event.key === 'Enter') register(); });
document.querySelector('#register').onclick = register;
document.querySelector('#audit').onclick = audit;
document.querySelector('#retry').onclick = audit;
