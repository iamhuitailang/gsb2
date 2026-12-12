import registry from './registry.json';

export function renderEntries(container, release, rows, revision) {
  const heading = document.createElement('h2');
  const stamp = revision || '当前修订';
  heading.textContent = release.name + ' · ' + release.id + ' · 修订 ' + stamp;
  heading.dataset.area = release.area ?? container.dataset.area ?? '';
  heading.dataset.revision = revision ?? '';
  heading.dataset.rev = revision ?? '';
  const rendered = rows.map(row => {
    const meta = registry[row.id] ?? {color: 'p0000', trace: row.reference};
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
