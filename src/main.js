const ids = ['LZ-01', 'LX-02-北侧复验反射光学样片', 'LZ-03', 'LZ-04', 'LZ-05', 'LZ-06', 'LZ-07', 'LZ-08', 'LZ-09', 'LZ-10', 'LZ-11', 'LZ-12', 'LZ-13', 'LZ-14'];
const items = document.querySelector('#items');
const pane = document.querySelector('#preview-pane');
const sheets = document.querySelector('#sheets');
const escapeHtml = value => value.replace(/[&<>"']/g, char => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));
for (const id of ids) {
  const label = document.createElement('label');
  label.style.display = 'block';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = id;
  label.append(input, id);
  items.append(label);
}
// 仅在打开预览时收集本次勾选；复选框始终留在 DOM 中，关闭预览不改变勾选状态。
function selectedIds() {
  return [...items.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value);
}
let chooserScroll = 0;
document.querySelector('#preview').onclick = () => {
  chooserScroll = window.scrollY;
  const chosen = selectedIds();
  document.querySelector('#chooser').hidden = true;
  pane.hidden = false;
  // 只渲染打开预览那一刻勾选的条目，沿用清单原序。
  sheets.innerHTML = chosen
    .map(id => `<article data-label="${escapeHtml(id)}"><img src="/plate-art.svg" alt=""><p>${escapeHtml(id)}</p></article>`)
    .join('');
  window.scrollTo(0, 0);
};
document.querySelector('#close').onclick = () => {
  pane.hidden = true;
  // sheets 内容保留到下次打开时整体重绘，不影响复选框的勾选状态。
  document.querySelector('#chooser').hidden = false;
  window.scrollTo(0, chooserScroll);
};
document.querySelector('#print').onclick = () => window.print();
// 自动化出纸校验入口：#pick=id1,id2 直接勾选并进入预览；正常访问不带 hash，不受影响。
if (window.location.hash.startsWith('#pick=')) {
  const pick = new Set(decodeURIComponent(window.location.hash.slice('#pick='.length)).split(',').filter(Boolean));
  for (const input of items.querySelectorAll('input[type="checkbox"]')) input.checked = pick.has(input.value);
  document.querySelector('#preview').click();
}
