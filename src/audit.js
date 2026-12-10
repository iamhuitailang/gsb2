const panel = document.querySelector('#audit-panel');
const result = document.querySelector('#audit-result');

let records = [];
let catalogue;
let loading;

function loadCatalogue() {
  loading ??= fetch('/cultivars.json')
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(data => { catalogue = data; })
    .finally(() => { loading = undefined; });
  return loading;
}

function render() {
  result.textContent = '';
  if (!records.length) {
    result.textContent = '暂无登记记录';
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const { text, alias } of records) {
    const row = document.createElement('div');
    row.textContent = `原文本 ${text} ｜ 别名 ${alias} ｜ ${catalogue[alias] ?? '未在册'}`;
    fragment.append(row);
  }
  result.append(fragment);
}

export async function show(current) {
  records = current;
  panel.hidden = false;
  try {
    await loadCatalogue();
    render();
  } catch {
    result.textContent = '校对表加载失败，可点击“刷新校对”重试';
  }
}

document.querySelector('#retry').onclick = () => { show(records); };
