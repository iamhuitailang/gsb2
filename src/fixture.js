export function fixture({ config, stage, query, button, report, metric }) {
  const field = document.createElement('select');
  field.setAttribute('aria-label', '单位');
  field.innerHTML = '<option>mm</option><option>cm</option>';
  query.after(field);
  let revision = 1;
  let confirmations = 0;
  let chosen = 'A';
  let ready = false;
  let hydrated = false;

  // 准备期内用户是否已改动对应控件；初值到达时只补全未触碰的部分
  let queryEdited = false;
  let unitEdited = false;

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
  query.addEventListener('input', () => {
    queryEdited = true;
    summary();
  });
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (config.mode === 4 || ready)) confirm();
  });
  field.addEventListener('change', () => {
    unitEdited = true;
    summary();
  });
  summary();
  report('记录可查看，操作准备中', { ready, confirmed: confirmations, revision });

  fetch('/api/seed').then(response => response.json()).then(seed => {
    if (hydrated) return;
    hydrated = true;
    metric('hydrate-apply', () => {
      revision = seed.revision;
      // 已被用户编辑的线轴号保留当前文本、单位和光标/选区；
      // 未触碰的控件才接收晚到的初值，且不打断用户正在进行的选择
      if (!queryEdited) {
        const start = query.selectionStart;
        const end = query.selectionEnd;
        query.value = seed.value;
        // 控件已聚焦时保留光标/选区位置（按新长度夹取），未聚焦则保持浏览器默认行为
        if (Number.isFinite(start) && Number.isFinite(end)) {
          query.setSelectionRange(
            Math.min(start, seed.value.length),
            Math.min(end, seed.value.length),
            query.selectionDirection ?? undefined,
          );
        }
      }
      if (!unitEdited) field.value = seed.unit;
      ready = true;
      summary();
      report('记录已同步', { ready, confirmed: confirmations, revision, value: query.value, group: chosen });
    });
  }).catch(() => {
    // 初值不可用时保留用户已经输入的内容，仅结束准备态
    if (hydrated) return;
    hydrated = true;
    ready = true;
    report('记录同步失败，保留当前输入', { ready, confirmed: confirmations, revision, value: query.value, group: chosen });
  });
}
