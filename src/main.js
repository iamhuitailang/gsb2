const batch = document.querySelector('#batch');
const list = document.querySelector('#attachments');
const status = document.querySelector('#status');
const state = new Map([['A', []], ['B', []]]);
let pending;
const getFiles = () => state.get(batch.value);
function render() {
  list.replaceChildren();
  for (const [index, item] of getFiles().entries()) {
    const row = document.createElement('li');
    const thumb = new Image(75, 45);
    thumb.src = item.url;
    thumb.alt = item.file.name;
    const remove = document.createElement('button');
    remove.textContent = '删除';
    remove.onclick = () => {
      pending = { index, item: getFiles().splice(index, 1)[0] };
      status.textContent = '已删除，可以撤销';
      render();
    };
    row.append(thumb, item.file.name, remove);
    list.append(row);
  }
}
function add(files) {
  for (const file of files) getFiles().push({ file, url: URL.createObjectURL(file) });
  render();
}
document.querySelector('#files').onchange = event => {
  add(event.target.files);
  event.target.value = '';
};
document.querySelector('#sample').onclick = () => {
  const color = batch.value === 'A' ? '#265d4c' : '#b36b33';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="75" height="45"><rect width="75" height="45" fill="${color}"/></svg>`;
  add([new File([svg], '压痕.svg', { type:'image/svg+xml' })]);
};
document.querySelector('#undo').onclick = () => {
  if (!pending) return;
  getFiles().splice(pending.index, 0, pending.item);
  pending = undefined;
  status.textContent = '已撤销';
  render();
};
document.querySelector('#close').onclick = () => { list.hidden = !list.hidden; };
batch.onchange = render;
