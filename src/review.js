import checks from './checks.json';

const read = url => fetch(url).then(response => response.json());

export async function showReview(service, panel) {
  panel.innerHTML = '<h2>正在读取复盘</h2>';
  const summary = await read('/api/release?service=' + service);
  const { stages } = await read('/api/stages?service=' + service);
  const title = document.createElement('h2');
  title.textContent = summary.name + ' · ' + summary.version;
  const lines = stages.map(stage => {
    const row = document.createElement('div');
    row.className = 'event';
    const check = checks[stage.id];
    row.textContent = [stage.time, stage.label, check.check, check.ref, check.owner].join(' · ');
    return row;
  });
  panel.replaceChildren(title, ...lines);
}
