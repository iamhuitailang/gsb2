import registry from './registry.json';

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
