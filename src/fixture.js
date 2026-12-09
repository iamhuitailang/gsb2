export function fixture({ config, stage, query, button, report, metric }) {
  const field = document.createElement('select');
  field.setAttribute('aria-label', '单位');
  field.innerHTML = '<option>mm</option><option>cm</option>';
  query.after(field);

  // 首屏本地值的基准。输入框取 defaultValue：脚本运行前用户就可能已经改过井号。
  const pristineValue = query.defaultValue;
  const pristineUnit = field.value;
  const groupFromUrl = new URLSearchParams(location.search).get('group');
  let revision = 1;
  let confirmations = 0;
  // 对象跟随用户最后一次选择，正式记录到达时不再重置。
  let chosen = groupFromUrl || 'A';
  let ready = false;
  // 就绪前的确认意图只排队一次，正式数据到齐后按最后一次的输入兑现一次。
  let queued = false;
  // 记录本页压过几次切换，决定撤销是否还有可回退状态。
  let pushCount = 0;

  const confirmButton = button('confirm', '确认当前记录', requestConfirm);

  function summary() {
    stage.textContent = config.unit + ' ' + chosen + ' · 读数 ' + query.value + ' ' + field.value + ' · 修订 ' + revision;
  }
  // 同步更新状态区和按钮外观，准备期间的操作在点击当下就有可见反馈。
  function publish(text) {
    report(text, {
      confirmed: confirmations, queued, ready,
      value: query.value, unit: field.value, revision, group: chosen,
    });
  }
  function markQueued() {
    confirmButton.dataset.queued = String(queued);
    if (queued) confirmButton.setAttribute('aria-busy', 'true');
    else confirmButton.removeAttribute('aria-busy');
  }
  function confirm() {
    confirmations++;
    publish('确认 ' + query.value + ' ' + field.value + ' · ' + confirmations + ' 次');
  }
  function requestConfirm() {
    if (ready) return confirm();
    // 就绪前点击不能静默：先给出反馈，且同一次操作只记录一次意图。
    if (!queued) {
      queued = true;
      markQueued();
    }
    publish('确认请求已记录，等待记录同步');
  }
  button('change', '切换对象', () => {
    chosen = chosen === 'A' ? 'B' : 'A';
    pushCount++;
    history.pushState({ chosen }, '', '?group=' + chosen);
    summary();
    publish('对象已切换到 ' + chosen);
  });
  button('undo', '撤销', () => {
    // 冷开时没有本页压入的切换，避免把页面带回站外。
    if (!pushCount) return publish('没有可撤销的切换');
    publish('已撤销上一次切换');
    history.back();
  });
  addEventListener('popstate', event => {
    pushCount = Math.max(0, pushCount - 1);
    chosen = event.state?.chosen || new URLSearchParams(location.search).get('group') || 'A';
    summary();
    publish('对象已切换到 ' + chosen);
  });
  query.addEventListener('input', () => {
    summary();
    publish('井号已改为 ' + query.value);
  });
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && config.mode === 4) {
      event.preventDefault();
      requestConfirm();
    }
  });
  field.addEventListener('change', () => {
    summary();
    publish('单位已切换为 ' + field.value);
  });
  markQueued();
  summary();
  publish('记录可查看，操作准备中');

  fetch('/api/seed').then(response => {
    if (!response.ok) throw new Error('seed ' + response.status);
    return response.json();
  }).then(seed => {
    metric('hydrate-apply', () => {
      revision = seed.revision;
      // 用户输入或选择过的内容保留，只有仍是首屏本地值的字段才采用正式初值。
      if (query.value === pristineValue) query.value = seed.value;
      if (field.value === pristineUnit) field.value = seed.unit;
      ready = true;
      const confirmed = queued;
      queued = false;
      markQueued();
      summary();
      // 排队的那次操作只在正式数据到齐后出结果，且最多出现一次，取最后的输入。
      if (confirmed) confirm();
      else publish('记录已同步');
    });
  }).catch(() => {
    queued = false;
    markQueued();
    publish('记录同步失败，本地数据可继续查看');
  });
}
