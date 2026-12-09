export function fixture({ config, stage, query, button, report, metric }) {
  const field = document.createElement('select');
  field.setAttribute('aria-label', '单位');
  field.innerHTML = '<option>mm</option><option>cm</option>';
  query.after(field);

  const groupFromUrl = () => {
    const value = new URLSearchParams(location.search).get('group');
    return value === 'A' || value === 'B' ? value : null;
  };
  const initialGroup = groupFromUrl() ?? 'A';
  let revision = 1;
  let confirmations = 0;
  let chosen = initialGroup;
  let ready = false;
  let serial = 0;
  // Live selections in the order they were made; `at` is the one shown.
  // 撤销 removes the current selection and everything after it, so a revoked
  // selection can never be restored by 前进 or 后退.
  const selections = [{ group: initialGroup, key: 'base' }];
  let at = 0;

  function summary() {
    stage.textContent = config.unit + ' ' + chosen + ' · 读数 ' + query.value + ' ' + field.value + ' · 修订 ' + revision;
  }
  function render(message = null) {
    summary();
    report(message, { confirmed: confirmations, value: query.value, revision, group: chosen, ready });
  }
  // Make the address entry we are on describe the state shown, so the address
  // never points at a selection the page has dropped.
  function syncAddress() {
    const entry = selections[at];
    history.replaceState({ group: entry.group, key: entry.key }, '', '?group=' + entry.group);
  }
  function confirm() {
    confirmations++;
    render('确认 ' + query.value + ' ' + field.value + ' · ' + confirmations + ' 次');
  }

  // Claim the entry the page opened on without rewriting its address.
  history.replaceState({ group: chosen, key: selections[0].key }, '', location.href);

  button('confirm', '确认当前记录', () => {
    if (config.mode === 4 || ready) confirm();
  });
  button('change', '切换对象', () => {
    chosen = chosen === 'A' ? 'B' : 'A';
    // pushState drops whatever was ahead; drop those selections too.
    selections.length = at + 1;
    selections.push({ group: chosen, key: 'g' + ++serial });
    at = selections.length - 1;
    history.pushState({ group: chosen, key: selections[at].key }, '', '?group=' + chosen);
    render('已切换浮桥段 ' + chosen);
  });
  button('undo', '撤销', () => {
    if (at === 0) {
      render('没有可撤销的选择');
      return;
    }
    // Undo synchronously: the revoked selection leaves the live list and this
    // address entry is rewritten for the restored one, so feedback, address
    // and reading agree within this click even while the record is pending.
    selections.length = at;
    at = selections.length - 1;
    chosen = selections[at].group;
    syncAddress();
    render('已撤销选择，浮桥段 ' + chosen);
  });
  query.addEventListener('input', () => render());
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && config.mode === 4) {
      confirm();
      if (ready) confirm();
    }
  });
  field.addEventListener('change', () => render());
  window.addEventListener('popstate', event => {
    const key = event.state?.key;
    const index = key ? selections.findIndex(entry => entry.key === key) : -1;
    // A revoked or unknown entry must not resurrect its selection: keep the
    // state shown and make this address agree with it instead.
    if (index !== -1) {
      at = index;
      chosen = selections[at].group;
      render('已回到浮桥段 ' + chosen + ' 的历史位置');
    } else {
      render('已回到浮桥段 ' + chosen);
    }
    syncAddress();
  });
  render('记录可查看，操作准备中');

  fetch('/api/seed').then(response => response.json()).then(seed => {
    metric('hydrate-apply', () => {
      revision = seed.revision;
      query.value = seed.value;
      field.value = seed.unit;
      ready = true;
      if (config.mode === 4 && confirmations) confirm();
      // Work done during preparation stands: the selection is not reset, and
      // the address is brought in line with it rather than the reverse.
      syncAddress();
      render('记录已同步');
    });
  });
}
