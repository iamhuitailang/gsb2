const ids = ['LZ-01', 'LX-02-北侧复验反射光学样片', 'LZ-03', 'LZ-04', 'LZ-05', 'LZ-06', 'LZ-07', 'LZ-08', 'LZ-09', 'LZ-10', 'LZ-11', 'LZ-12', 'LZ-13', 'LZ-14'];
const items = document.querySelector('#items');
const pane = document.querySelector('#preview-pane');
const sheets = document.querySelector('#sheets');
for (const id of ids) {
  const label = document.createElement('label');
  label.style.display = 'block';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = id;
  label.append(input, id);
  items.append(label);
}
document.querySelector('#preview').onclick = () => {
  document.querySelector('#chooser').hidden = true;
  pane.hidden = false;
  sheets.innerHTML = ids.map(id => `<article data-label="${id}"><img src="/plate-art.svg" alt=""><p>${id}</p></article>`).join('');
};
document.querySelector('#close').onclick = () => {
  pane.hidden = true;
  document.querySelector('#chooser').hidden = false;
};
document.querySelector('#print').onclick = () => window.print();
