/* 刷新持久化验证:phase=set 写入两个设备的草稿与选中编号后跳转,重载后 phase=verify 校验恢复。 */
(function () {
  'use strict';
  var results = [];
  function check(name, cond, extra) { results.push({ name: name, ok: !!cond, extra: extra || '' }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function svgClick(sel) {
    var el = document.querySelector(sel);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  }
  function cells(id) {
    var trs = document.querySelectorAll('#snapTbody tr');
    for (var i = 0; i < trs.length; i++) {
      if (trs[i].children[0].textContent === '#' + id) {
        return Array.prototype.map.call(trs[i].children, function (td) { return td.textContent.trim(); });
      }
    }
    return null;
  }
  function finish() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    var pre = document.createElement('pre');
    pre.id = 'result';
    pre.textContent = results.map(function (r) {
      return (r.ok ? 'PASS' : 'FAIL') + ' | ' + r.name + (r.extra ? ' | ' + r.extra : '');
    }).join('\n');
    document.body.appendChild(pre);
    document.title = 'RELOAD-' + (passed === results.length ? 'OK' : 'FAIL') + ' ' + passed + '/' + results.length;
  }

  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(location.search.indexOf('phase=set') >= 0 ? runSet : runVerify, 300);
  });

  async function runSet() {
    // 装配工位 A:#2 填合格并定位;#4 填待确认 + 备注
    var r2 = document.querySelector('#row-2 input[type="radio"][value="ok"]');
    r2.click();
    var r4 = document.querySelector('#row-4 input[type="radio"][value="pending"]');
    r4.click();
    var note = document.querySelector('#row-4 .note-input');
    note.value = '定位销有轻微旷量';
    note.dispatchEvent(new Event('input', { bubbles: true }));
    svgClick('.marker[data-item="2"]');
    await sleep(60);

    // 切到检测工位 B:#5 填不合格并定位
    document.querySelector('#deviceTabs button[data-device="inspection"]').click();
    await sleep(80);
    document.querySelector('#row-5 input[type="radio"][value="ng"]').click();
    svgClick('.marker[data-item="5"]');
    await sleep(60);

    var raw = localStorage.getItem('inspection-demo-v1');
    check('set:本地存档已写入', !!raw);
    var parsed = JSON.parse(raw);
    check('set:记住最后停留的设备为 B', parsed.currentDeviceId === 'inspection');
    check('set:A 的 #2 草稿为合格', parsed.devices.assembly.items['2'].draftValue === 'ok');
    check('set:A 的选中编号为 2', parsed.devices.assembly.selectedId === '2');
    check('set:B 的 #5 草稿为不合格', parsed.devices.inspection.items['5'].draftValue === 'ng');
    check('set:B 的选中编号为 5', parsed.devices.inspection.selectedId === '5');
    finish();
    // 跳转到验证页,模拟用户关掉页面后重新打开
    setTimeout(function () { location.href = 'reload.html?phase=verify'; }, 200);
  }

  async function runVerify() {
    await sleep(150); // 等启动时的选中恢复动画
    var parsed = JSON.parse(localStorage.getItem('inspection-demo-v1'));

    check('重载后停留在 B', parsed.currentDeviceId === 'inspection');
    check('重载后 B 的 #5 恢复为不合格草稿', cells('5')[2].indexOf('不合格 @v1') === 0, JSON.stringify(cells('5')));
    check('重载后 B 自动定位到原编号 #5',
      document.querySelector('#row-5').classList.contains('selected'));
    check('重载后图上 #5 也是选中态',
      document.querySelector('.marker[data-item="5"]').getAttribute('class').indexOf('selected') >= 0);
    check('刷新后 inflight 归零,没有卡在保存中',
      parsed.devices.inspection.items['5'].inflight === 0);

    // 切回 A,各自草稿与选中编号独立恢复
    document.querySelector('#deviceTabs button[data-device="assembly"]').click();
    await sleep(120);
    check('切回 A:#2 草稿恢复为合格', cells('2')[2].indexOf('合格 @v1') === 0, JSON.stringify(cells('2')));
    var c4 = cells('4');
    check('切回 A:#4 草稿与备注都恢复', c4[2].indexOf('待确认 @v2') === 0 && c4[2].indexOf('定位销有轻微旷量') >= 0,
      JSON.stringify(c4));
    check('切回 A:自动定位到 A 自己的原编号 #2',
      document.querySelector('#row-2').classList.contains('selected'));
    check('两个设备的草稿互不串号:A#2=合格,而 B#2 仍是未填写的空记录',
      parsed.devices.assembly.items['2'].draftValue === 'ok' &&
      parsed.devices.inspection.items['2'].draftValue === null &&
      parsed.devices.inspection.items['2'].draftVer === 0);
    finish();
  }
})();
