const publication = document.querySelector('#publication');
const template = document.querySelector('#pane');
const decoder = new TextDecoder();
let catalog;

function setupPane(id, title, initial) {
  const pane = document.getElementById(id);
  pane.append(template.content.cloneNode(true));
  pane.querySelector('h2').textContent = title;
  const select = pane.querySelector('select');
  const status = pane.querySelector('output');
  const content = pane.querySelector('pre');

  function clear() {
    status.textContent = '';
    pane.removeAttribute('data-revision');
    content.textContent = '';
  }

  async function read() {
    const selection = catalog;
    const entry = selection.entries.find(({ id }) => id === select.value);
    if (!entry) return;
    status.textContent = '正在读 ' + entry.id;
    try {
      const response = await fetch('/archive/current.pack', { cache: 'no-store' });
      if (!response.ok) throw new Error('封存包暂不可读');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length < entry.start + entry.length) throw new Error('凭条内容不完整');
      status.textContent = `${selection.revision} · ${entry.id}`;
      pane.dataset.revision = selection.revision;
      content.textContent = decoder.decode(bytes.subarray(entry.start, entry.start + entry.length));
    } catch (error) {
      status.textContent = error.message;
    }
  }

  pane.querySelector('[data-action=read]').onclick = read;
  pane.querySelector('[data-action=retry]').onclick = read;
  pane.querySelector('[data-action=close]').onclick = clear;
  select.onchange = clear;
  return entries => {
    select.replaceChildren(...entries.map(({ id }) => new Option(id, id)));
    select.value = initial;
    clear();
  };
}

const resetPanes = [setupPane('left', '左栏', '001'), setupPane('right', '右栏', '002')];
async function openCatalog() {
  const response = await fetch('/catalog');
  if (!response.ok) throw new Error('目录暂不可读');
  catalog = await response.json();
  publication.textContent = `本次对照 · ${catalog.revision}`;
  for (const reset of resetPanes) reset(catalog.entries);
}
document.querySelector('#new').onclick = openCatalog;
document.querySelector('#publish').onclick = async () => {
  const response = await fetch('/desk/publish', { method: 'POST' });
  const { revision } = await response.json();
  publication.textContent = `本次对照 · ${catalog.revision}，已发布 ${revision}`;
};
document.querySelector('#shorten').onclick = async () => {
  await fetch('/desk/shorten', { method: 'POST' });
  publication.textContent = `本次对照 · ${catalog.revision}，下一次回包将截短`;
};
openCatalog().catch(error => { publication.textContent = error.message; });
