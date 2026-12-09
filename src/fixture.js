import { lookupCalibration } from './calibration.js';

export function fixture({ config, stage, query, button, report, metric }) {
  button('calibration', '查看校准依据', () => {
    const index = Number(query.value.match(/\d+/)?.[0] ?? 0);
    const [sample, ...points] = lookupCalibration(index);
    const panel = document.createElement('p');
    panel.id = 'calibration-data';
    panel.textContent = sample + ' · ' + points.join(' / ');
    stage.querySelector('#calibration-data')?.remove();
    stage.append(panel);
  });
  const field = document.createElement('select');
  field.setAttribute('aria-label', '单位');
  field.innerHTML = '<option>mm</option><option>cm</option>';
  query.after(field);
  let revision = 1;
  let confirmations = 0;
  let chosen = 'A';
  let ready = false;

  function summary() {
    stage.textContent = config.unit + ' ' + chosen + ' · 读数 ' + query.value + ' ' + field.value + ' · 修订 ' + revision;
  }
  function confirm() {
    confirmations++;
    report('确认 ' + query.value + ' ' + field.value + ' · ' + confirmations + ' 次', {
      confirmed: confirmations, value: query.value, revision, group: chosen, ready,
    });
  }
  button('confirm', '确认当前记录', () => {
    if (config.mode === 4 || ready) confirm();
  });
  button('change', '切换对象', () => {
    chosen = chosen === 'A' ? 'B' : 'A';
    history.pushState({ chosen }, '', '?group=' + chosen);
    summary();
  });
  button('undo', '撤销', () => history.back());
  query.addEventListener('input', summary);
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && config.mode === 4) {
      confirm();
      if (ready) confirm();
    }
  });
  field.addEventListener('change', summary);
  summary();
  report('记录可查看，操作准备中', { ready, confirmed: confirmations, revision });

  fetch('/api/seed').then(response => response.json()).then(seed => {
    metric('hydrate-apply', () => {
      revision = seed.revision;
      query.value = seed.value;
      field.value = seed.unit;
      chosen = 'A';
      ready = true;
      if (config.mode === 4 && confirmations) confirm();
      summary();
      report('记录已同步', { ready, confirmed: confirmations, revision, value: query.value, group: chosen });
    });
  });
}
