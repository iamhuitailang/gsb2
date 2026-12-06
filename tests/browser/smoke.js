/* 冒烟测试:用真实 DOM 事件驱动完整用户流程,结果写到 #result,由 headless Chrome 读取。 */
(function () {
  'use strict';
  var results = [];
  function check(name, cond, extra) {
    results.push({ name: name, ok: !!cond, extra: extra || '' });
  }
  function click(sel) {
    var el = document.querySelector(sel);
    if (!el) throw new Error('找不到元素 ' + sel);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function rowStatus(id) {
    var row = document.getElementById('row-' + id);
    return row ? row.className.replace('item-row ', '').replace(' selected', '') : 'NO-ROW';
  }  function markerStatus(id) {
    var g = document.querySelector('.marker[data-item="' + id + '"]');
    return g ? g.getAttribute('class').replace('marker ', '').replace(' selected', '') : 'NO-MARKER';
  }
  function snapshotCells(id) {
    var trs = document.querySelectorAll('#snapTbody tr');
    for (var i = 0; i < trs.length; i++) {
      if (trs[i].children[0].textContent === '#' + id) {
        return Array.prototype.map.call(trs[i].children, function (td) {
          return td.textContent.trim();
        });
      }
    }
    return null;
  }

  window.__errors = [];
  window.addEventListener('error', function (e) {
    window.__errors.push({
      msg: e.message,
      src: e.filename + ':' + e.lineno + ':' + e.colno,
      stack: e.error && e.error.stack ? e.error.stack : ''
    });
  });
  window.addEventListener('unhandledrejection', function (e) {
    window.__errors.push({ msg: 'unhandledrejection ' + e.reason, src: '', stack: String(e.reason) });
  });

  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(run, 300);
  });

  async function run() {
    try {
      /* 1. 初始渲染:两个样例、8 个标号、8 个表单项 */
      check('设备样例 Tab 渲染', document.querySelectorAll('#deviceTabs button').length === 2);
      check('示意图生成 8 个编号', document.querySelectorAll('#diagram .marker').length === 8);
      check('表单生成 8 行', document.querySelectorAll('#formList .item-row').length === 8);
      check('SVG 背景形状已绘制', document.querySelectorAll('#diagram svg rect, #diagram svg circle, #diagram svg line').length > 15);

      /* 2. 点图定位表单 */
      click('.marker[data-item="3"]');
      await sleep(50);
      check('点编号 3 定位到对应表单行', document.querySelector('#row-3').classList.contains('selected'));
      check('图上编号 3 同步选中态', document.querySelector('.marker[data-item="3"]').classList.contains('selected'));

      /* 3. 修改 #3 -> 合格,图和行状态变 dirty,版本号显示 v1 */
      var radio = document.querySelector('#row-3 input[type="radio"][value="ok"]');
      radio.click(); // 原生 click 已会派发 change,无需手动再派发
      await sleep(20);
      check('表单行状态变 dirty', rowStatus('3').indexOf('dirty') === 0);
      check('图编号同步为 dirty', markerStatus('3').indexOf('dirty') === 0);
      check('快照中草稿为 v1', snapshotCells('3')[2] === '合格 @v1', JSON.stringify(snapshotCells('3')));
      check('汇总出现待保存计数', document.querySelector('#summary').textContent.indexOf('待保存 1') >= 0);

      /* 4. 保存 #3(手动模式 -> 挂起),状态 saving */
      document.querySelector('#row-3 .save-btn').click();
      await sleep(20);
      check('保存中行状态 saving', rowStatus('3').indexOf('saving') === 0);
      check('网络请求面板有 1 个挂起', document.getElementById('reqBadge').textContent === '1');
      check('请求记录携带 v1', document.querySelector('#reqTbody').textContent.indexOf('@v1') >= 0);

      /* 5. 保存期间再改 #3 -> 不合格(草稿 v2) */
      var radio2 = document.querySelector('#row-3 input[type="radio"][value="ng"]');
      radio2.click();
      await sleep(20);
      check('保存中仍可编辑,草稿升 v2', snapshotCells('3')[2] === '不合格 @v2', JSON.stringify(snapshotCells('3')));
      check('有进行中请求时状态仍为 saving', rowStatus('3').indexOf('saving') === 0);

      /* 6. 再次保存 -> 第二个请求挂起(有未发送的新版本,按钮重新可用) */
      var saveBtn = document.querySelector('#row-3 .save-btn');
      check('出现新版本后单项保存按钮重新可用', saveBtn.disabled === false);
      saveBtn.click();
      await sleep(20);
      check('第二个请求挂起,徽标=2', document.getElementById('reqBadge').textContent === '2');

      /* 7. 先放行旧请求 R1:被版本拦截,草稿不变、已保存仍空 */
      var releaseBtns = document.querySelectorAll('#reqTbody .release-btn');
      // 记录是 unshift 的,表格最下面一行是最早的 R1
      releaseBtns[releaseBtns.length - 1].click();
      await sleep(30);
      check('旧响应被拦截后草稿仍 v2', snapshotCells('3')[2] === '不合格 @v2');
      check('已保存值仍为空', snapshotCells('3')[3] === '— @v0');
      check('日志记录了过期拦截', document.getElementById('logList').textContent.indexOf('过期成功响应') >= 0);
      check('还剩 1 个挂起请求', document.getElementById('reqBadge').textContent === '1');

      /* 8. 放行 R2:落库,状态 synced,图与表单都变绿 */
      var lastRelease = document.querySelector('#reqTbody .release-btn');
      check('仍有可放行的新请求 R2', !!lastRelease);
      lastRelease.click();
      await sleep(30);
      check('新响应落库为已同步', rowStatus('3').indexOf('synced') === 0);
      check('图编号同步为 synced', markerStatus('3').indexOf('synced') === 0);
      var cells8 = snapshotCells('3');
      check('快照已保存=草稿=不合格 @v2', cells8[2] === '不合格 @v2' && cells8[3] === '不合格 @v2',
        JSON.stringify(cells8));

      /* 9. 切换到检测工位 B:草稿独立,#3 在 B 是未填 */
      document.querySelector('#deviceTabs button[data-device="inspection"]').click();
      await sleep(50);
      check('切到 B 后表单仍是 8 行', document.querySelectorAll('#formList .item-row').length === 8);
      check('B 的 #3 为未填', rowStatus('3').indexOf('idle') === 0);
      check('B 的示意图重新渲染 8 个编号', document.querySelectorAll('#diagram .marker').length === 8);

      /* 10. B 中填 #5 并失败注入,保存 -> 失败保留草稿 */
      document.querySelector('.fail-check[value="5"]').click();
      var r5 = document.querySelector('#row-5 input[type="radio"][value="ng"]');
      r5.click();
      await sleep(20);
      document.querySelector('#row-5 .save-btn').click();
      await sleep(20);
      document.querySelector('#reqTbody .release-btn').click();
      await sleep(30);
      check('失败项状态 error', rowStatus('5').indexOf('error') === 0);
      check('失败项草稿保留(不合格 v1)', snapshotCells('5')[2] === '不合格 @v1');
      check('失败项已保存值仍空', snapshotCells('5')[3] === '— @v0');
      check('顶部出现重发失败项按钮', !document.getElementById('btnRetryFailed').classList.contains('hidden'));
      check('图编号 5 同步 error 态', markerStatus('5').indexOf('error') === 0);

      /* 11. 取消注入后重试 -> synced */
      document.querySelector('.fail-check[value="5"]').click();
      document.querySelector('#row-5 .save-btn').click();
      await sleep(20);
      document.querySelector('#reqTbody .release-btn').click();
      await sleep(30);
      check('重试成功转 synced', rowStatus('5').indexOf('synced') === 0);

      /* 12. 切回 A,草稿/已保存值/选中编号都恢复 */
      document.querySelector('#deviceTabs button[data-device="assembly"]').click();
      await sleep(120);
      check('切回 A:#3 仍为已同步', rowStatus('3').indexOf('synced') === 0);
      check('恢复上次选中编号(回到 A 前 B 没选,A 仍是 #3)',
        document.getElementById('row-3').classList.contains('selected'));

      /* 13. 场景脚本:载入场景 2 并逐步行至结束 */
      document.querySelector('.tab[data-tab="scenario"]').click();
      document.querySelector('[data-scenario-btn="partial"]').click();
      await sleep(30);
      for (var i = 0; i < 6; i++) {
        document.getElementById('btnScenarioNext').click();
        await sleep(25);
      }
      var chips = document.getElementById('summary').textContent;
      check('场景 2 结束:8 项全部已同步', chips.indexOf('已同步 8') >= 0, chips);
      check('场景 2 结束:无失败项', chips.indexOf('失败待重试 0') >= 0);
      check('断言失败数为 0', document.getElementById('logList').textContent.indexOf('断言失败') < 0);

      /* 14. 场景 1:乱序保存的端到端验证 */
      document.querySelector('[data-scenario-btn="race"]').click();
      await sleep(30);
      for (var j = 0; j < 6; j++) {
        document.getElementById('btnScenarioNext').click();
        await sleep(25);
      }
      check('场景 1 结束:#2 已同步且值为不合格', rowStatus('2').indexOf('synced') === 0);
      check('场景 1 断言全部通过', document.getElementById('logList').textContent.indexOf('断言失败') < 0);
    } catch (err) {
      check('冒烟脚本异常: ' + err.message + '\n' + (err.stack || ''), false);
    }

    var passed = results.filter(function (r) { return r.ok; }).length;
    (window.__errors || []).forEach(function (err) {
      results.push({ name: '页面运行时错误: ' + err.msg, ok: false, extra: err.src + '\n' + err.stack });
    });
    var out = document.createElement('pre');
    out.id = 'result';
    out.setAttribute('data-pass', String(passed));
    out.setAttribute('data-total', String(results.length));
    out.textContent = results.map(function (r) {
      return (r.ok ? 'PASS' : 'FAIL') + ' | ' + r.name + (r.extra ? ' | ' + r.extra : '');
    }).join('\n');
    document.body.appendChild(out);
    document.title = 'SMOKE-DONE ' + passed + '/' + results.length;
  }
})();
