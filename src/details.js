import registry from './registry.json';

let styles;
function ensureStyles() {
  if (!styles) {
    styles = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/entry-guide.css';
      link.onload = () => resolve();
      link.onerror = () => {
        styles = undefined;
        link.remove();
        reject(new Error('暂时无法读取样式'));
      };
      document.head.append(link);
    });
  }
  return styles;
}

export function renderEntries(container, release, rows) {
  ensureStyles().catch(() => {});
  const heading = document.createElement('h2');
  heading.textContent = release.name + ' · ' + release.id;
  const rendered = rows.map(row => {
    const meta = registry[row.id];
    const line = document.createElement('div');
    line.className = 'line';
    line.dataset.color = meta.color;
    for (const value of [row.time, row.label + ' · ' + row.state, row.reference + ' · ' + meta.trace]) {
      const cell = document.createElement('span');
      cell.textContent = value;
      line.append(cell);
    }
    return line;
  });
  container.replaceChildren(heading, ...rendered);
}
