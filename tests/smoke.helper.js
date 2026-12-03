/*
 * smoke.helper.js — 浏览器内冒烟测试, 仅由 tests/smoke.html 加载。
 * 通过真实点击/输入驱动 app.js 的 UI, 把断言结果写到 #smoke-report。
 * 阶段 A: 清空本地状态并刷新; 阶段 B: 在干净页面上跑完整交互链路并再次刷新验证持久化。
 */
(function () {
  'use strict';
  const results = [];
  function check(name, cond, detail) {
    results.push({ name, ok: !!cond, detail: detail || '' });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const click = (el) => el && el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const input = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const pickRef = (targetRole) => {
    const radios = document.querySelectorAll('input[name="entry-kind"]');
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event('change', { bubbles: true }));
    const sel = document.getElementById('role-ref-select');
    sel.value = targetRole;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const cssVar = (pane, role) => {
    // 优先用 getPropertyValue 读取 CSS 自定义属性(浏览器会把自定义属性名规范化为小写)
    const fromStyle = pane.style.getPropertyValue(cssName(role));
    if (fromStyle) return fromStyle.trim();
    const m = new RegExp(cssName(role) + '\\s*:\\s*([^;]+)', 'i').exec(pane.style.cssText);
    return m ? m[1].trim() : null;
  };
  const cssName = (role) => '--token-' + role.replace(/\./g, '-');

  async function openRole(role) {
    click(document.querySelector('[data-role="' + role + '"]'));
    await sleep(30);
  }
  async function saveRole() {
    click(document.getElementById('role-save'));
    await sleep(60);
  }

  async function suiteB() {
    await sleep(150);

    // 1. 初始渲染
    check('初始: 工作区渲染 5 个预览组件', document.querySelectorAll('#preview-working .demo-comp').length === 5);
    check('初始: 18 个角色行', document.querySelectorAll('.role-row').length === 18);
    check('初始: 无覆盖层时出现空态提示', !!document.querySelector('.layer-empty'));
    check('初始: link.text 标注为引用', document.querySelector('[data-role="link.text"] .kind-ref') !== null);
    check('初始: 校验全部通过', document.querySelector('.chip-ok') !== null);

    // 2. 新建覆盖层并编辑角色(选一个在白底上不达标的灰色)
    click(document.getElementById('btn-add-layer'));
    await sleep(40);
    check('新建覆盖层后出现层卡片', document.querySelectorAll('.layer-card').length === 1);

    await openRole('text.main');
    check('角色弹层打开', document.getElementById('modal-role').hidden === false);
    check('弹层显示受影响组件', /页头|表单|提示框/.test(document.querySelector('.affected-box').textContent));
    input(document.getElementById('role-hex'), '#7a7a7a');
    await sleep(40);
    check('弹层内实时对比度预览刷新', document.getElementById('role-chain').textContent.includes('对比度'));
    await saveRole();
    check('保存后弹层关闭', document.getElementById('modal-role').hidden === true);
    check('text.main 行变为覆盖标记', document.querySelector('[data-role="text.main"] .kind-literal') !== null);
    check('受影响组件出现橙色描边', document.querySelectorAll('#preview-working .comp-affected').length >= 3);
    check('对比度不达标产生 warning', !!document.querySelector('.issue-item.warning'));
    check('仅 warning 时导出仍可用', document.getElementById('btn-export').disabled === false);

    // 3. 制造 text.main <-> text.muted 引用循环
    await openRole('text.muted');
    pickRef('text.main');
    await saveRole();
    await openRole('text.main');
    pickRef('text.muted');
    await saveRole();
    check('循环被检出并显示引用链',
      !!document.querySelector('.issue-item.error') && document.querySelector('.issue-item.error').textContent.includes('text.main'));
    check('循环状态下导出按钮禁用', document.getElementById('btn-export').disabled === true);

    // 4. 带提醒保存草稿
    window.confirm = () => true;
    window.prompt = () => '冒烟草稿(含循环)';
    click(document.getElementById('btn-save-draft'));
    await sleep(40);
    check('草稿计数 +1', document.getElementById('draft-count').textContent === '1');
    click(document.getElementById('btn-drafts'));
    await sleep(40);
    check('草稿箱显示错误徽标', document.querySelector('.badge-err') !== null);
    click(document.querySelector('#modal-drafts .modal-cancel'));

    // 5. 撤销/重做(仅本次会话)
    click(document.getElementById('btn-undo')); await sleep(40);
    click(document.getElementById('btn-undo')); await sleep(60);
    check('撤销两次后循环错误消失', !document.querySelector('.issue-item.error'));
    check('撤销后导出按钮恢复', document.getElementById('btn-export').disabled === false);
    click(document.getElementById('btn-redo')); await sleep(50);
    check('重做恢复 text.muted 引用覆盖', !!document.querySelector('[data-role="text.muted"] .kind-ref'));
    click(document.getElementById('btn-undo')); await sleep(50);

    // 6. 锁定对照组; 再改工作区, 对照不动
    click(document.getElementById('btn-lock-baseline-2'));
    await sleep(40);
    check('对照组已锁定', document.getElementById('baseline-meta').textContent.includes('锁定于'));
    // 记录对照组锁定时的解析值(取代表性角色), 工作区后续修改不应改变它
    const baselineVars = () => ({
      strong: cssVar(document.getElementById('preview-baseline'), 'text.strong'),
      main: cssVar(document.getElementById('preview-baseline'), 'text.main'),
      base: cssVar(document.getElementById('preview-baseline'), 'surface.base')
    });
    const baselineSnapshot = baselineVars();
    await openRole('text.strong');
    input(document.getElementById('role-hex'), '#003366');
    await saveRole();
    check('工作区改动后对照组解析值不变', JSON.stringify(baselineVars()) === JSON.stringify(baselineSnapshot));
    check('差异面板出现强调文字行', document.getElementById('diff-list').textContent.includes('强调文字'));
    check('工作区组件带与对照不同标记', document.querySelectorAll('#preview-working .comp-diff').length >= 1);

    // 7. 批量替换: 先取消(不进栈), 再确认(可撤销)
    const layerId = document.querySelector('.layer-card').dataset.layer;
    click(document.querySelector('[data-act="batch"][data-id="' + layerId + '"]'));
    await sleep(40);
    const batchModal = document.getElementById('modal-batch');
    check('批量弹层预填当前层 JSON', batchModal.hidden === false &&
      document.getElementById('batch-input').value.includes('text.main'));
    input(document.getElementById('batch-input'), '{ 这不是合法 JSON');
    await sleep(40);
    check('非法 JSON 给出错误提示且确认禁用',
      document.getElementById('batch-parse-msg').textContent.includes('JSON') &&
      document.getElementById('batch-apply').disabled === true);
    input(document.getElementById('batch-input'), JSON.stringify({ 'unknown.role': '#ffffff' }));
    await sleep(40);
    check('未知角色被逐条忽略并提示', document.getElementById('batch-parse-msg').textContent.includes('未知角色'));
    input(document.getElementById('batch-input'), JSON.stringify({
      'accent.primary': '#0e5f2e',
      'text.main': '#7a7a7a'
    }));
    await sleep(40);
    check('合法输入出现差异表', document.getElementById('batch-preview').textContent.includes('新增'));
    click(document.querySelector('#modal-batch .modal-cancel'));
    await sleep(40);
    check('取消批量后层内容不变', batchModal.hidden === true &&
      document.querySelector('[data-role="text.main"] .kind-literal') !== null);

    click(document.querySelector('[data-act="batch"][data-id="' + layerId + '"]'));
    await sleep(40);
    input(document.getElementById('batch-input'), JSON.stringify({ 'accent.primary': '#0e5f2e' }));
    await sleep(40);
    click(document.getElementById('batch-apply'));
    await sleep(60);
    check('整层替换后 text.main 覆盖被删除',
      !document.querySelector('[data-role="text.main"] .kind-literal'));
    check('accent.primary 已覆盖', !!document.querySelector('[data-role="accent.primary"] .kind-literal'));
    click(document.getElementById('btn-undo')); await sleep(60);
    check('批量替换可撤销', !!document.querySelector('[data-role="text.main"] .kind-literal'));

    // 8. 三套主题切换
    const sel = document.getElementById('base-theme-select');
    sel.value = 'dark'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(60);
    check('切到暗色: 表面变量更新', cssVar(document.getElementById('preview-working'), 'surface.base') === '#0b1220');
    sel.value = 'high-contrast'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(60);
    check('切到高对比: 表面为纯黑', cssVar(document.getElementById('preview-working'), 'surface.base') === '#000000');
    sel.value = 'light'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(60);

    // 9. 问题定位
    await openRole('text.strong');
    input(document.getElementById('role-hex'), '#f2f4f7');
    await saveRole();
    const firstWarn = document.querySelector('.issue-item.warning');
    check('存在可点击的对比度问题', !!firstWarn);
    click(firstWarn);
    await sleep(250);
    check('点击问题后定位到调试页与组件',
      document.getElementById('tab-debug').classList.contains('active') &&
      document.querySelectorAll('#preview-working .comp-affected').length >= 1);

    // 10. 同色不同角色样例
    document.querySelector('.tab[data-tab="sample"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await sleep(60);
    click(document.getElementById('btn-load-sample'));
    await sleep(100);
    check('样例载入: 两角色同色 #b54708', document.getElementById('sample-status').textContent.includes('#b54708'));
    click(document.getElementById('btn-tweak-warning'));
    await sleep(100);
    check('只改警告文字后验证通过', document.getElementById('sample-status').innerHTML.includes('验证通过'));
    check('修改后警告色为新值',
      cssVar(document.getElementById('sample-after'), 'alert.warning.text') === '#7a2e0e');
    check('正文颜色前后一致, 不跟随修改',
      cssVar(document.getElementById('sample-after'), 'text.main') === '#b54708' &&
      cssVar(document.getElementById('sample-before'), 'text.main') === '#b54708');
    check('对照组警告色仍是旧值',
      cssVar(document.getElementById('sample-before'), 'alert.warning.text') === '#b54708');
    click(document.getElementById('btn-clear-sample'));
    await sleep(60);
    check('样例层可移除', document.getElementById('btn-load-sample').disabled === false);

    // 11. 导出 → 载入 → 核对
    document.querySelector('.tab[data-tab="roundtrip"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await sleep(60);
    click(document.getElementById('btn-roundtrip'));
    await sleep(100);
    check('往返核对全部一致', document.getElementById('roundtrip-status').textContent.includes('完全一致'));
    check('核对表 54 行(3 主题 × 18 角色)', document.querySelectorAll('#roundtrip-table tbody tr').length === 54);

    // 12. 持久化: 刷新后覆盖层仍在(阶段 C)。先输出 B 阶段结果, 再刷新。
    const failedB = results.filter((r) => !r.ok);
    console.log('SMOKE_RESULT ' + JSON.stringify({
      phase: 'B', total: results.length,
      passed: results.length - failedB.length,
      failed: failedB.length, failures: failedB
    }));
    await sleep(100);
    sessionStorage.setItem('smoke-phase', 'C');
    location.reload();
  }

  async function suiteC() {
    await sleep(200);
    check('刷新后覆盖层仍持久化', document.querySelectorAll('.layer-card').length >= 1);
    check('刷新后基础主题选择器可用', document.getElementById('base-theme-select').options.length === 3);
    renderReport();
  }

  function renderReport() {
    const failed = results.filter((r) => !r.ok);
    const report = {
      total: results.length,
      passed: results.length - failed.length,
      failed: failed.length,
      failures: failed
    };
    const el = document.createElement('div');
    el.id = 'smoke-report';
    el.setAttribute('data-pass', String(failed.length === 0));
    el.textContent = JSON.stringify(report);
    document.body.appendChild(el);
    window.__smokeResults = results;
    // headless --dump-dom 不会等待异步流程, 同时把结果打到 console 供日志捕获
    console.log('SMOKE_RESULT ' + JSON.stringify(report));
  }

  window.addEventListener('error', (e) => console.log('SMOKE_ERROR ' + (e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => console.log('SMOKE_REJECT ' + (e.reason && e.reason.message)));

  window.addEventListener('load', async () => {
    const phase = sessionStorage.getItem('smoke-phase');
    console.log('SMOKE_PHASE ' + (phase || 'A'));
    if (phase === 'C') return suiteC();
    if (phase === 'B') return suiteB();
    // 阶段 A: 清状态, 标记 B, 刷新得到干净页面
    localStorage.removeItem('theme-debugger-state-v1');
    sessionStorage.setItem('smoke-phase', 'B');
    location.reload();
  });
})();
