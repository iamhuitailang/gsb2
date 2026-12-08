import registry from './registry.json';

let palette;
export function paletteReady() {
  if (!palette) {
    palette = new Promise(resolve => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/entry-guide.css';
      link.onload = link.onerror = () => resolve();
      document.head.append(link);
    });
  }
  return palette;
}

export function renderEntries(container, release, rows) {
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
