/* 无依赖 CDP 驱动: 打开页面、收集 console、执行点击序列并断言关键文案。 */
const http = require('http');

function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get('http://localhost:9222' + path, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

function putJson(path) {
  return new Promise((resolve, reject) => {
    const req = http.request('http://localhost:9222' + path, { method: 'PUT' }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    req.end();
  });
}

async function newPage(url) {
  const target = await putJson('/json/new?' + encodeURIComponent(url));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) {
      events.push(msg);
    }
  };
  function send(method, params = {}) {
    const mid = ++id;
    ws.send(JSON.stringify({ id: mid, method, params }));
    return new Promise((resolve) => pending.set(mid, resolve));
  }
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await new Promise((r) => setTimeout(r, 800));
  return {
    ws, send, events,
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result && r.result.result ? r.result.result.value : undefined;
    },
    close() { ws.close(); },
  };
}

(async () => {
  const page = await newPage('http://localhost:8765/index.html?smoke=' + Date.now());
  const failures = [];
  const check = (name, cond) => {
    console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name);
    if (!cond) failures.push(name);
  };

  // 从干净的本机存储开始, 保证可重复
  await page.send('Runtime.enable');
  await page.eval('localStorage.clear()');
  await page.send('Page.reload');

  // 轮询等待首屏渲染完成, 避免新标签初始化时序抖动
  await page.eval('new Promise((res) => {' +
    'const t0 = Date.now();' +
    '(function wait() {' +
    '  if (document.querySelector("[data-act=demo-lock-default]")) return res();' +
    '  if (Date.now() - t0 > 5000) return res();' +
    '  setTimeout(wait, 50);' +
    '})();})');
  check('首屏渲染样例标题', await page.eval('document.body.innerText.includes("固定样例")'));
  check('容差显示 0.25', await page.eval('document.getElementById("tolerance-input").value') === '0.25');
  check('样例方案表有默认标记', await page.eval('document.body.innerText.includes("默认")'));

  // ① 锁定默认配对
  await page.eval('document.querySelector("[data-act=demo-lock-default]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('锁定后出现锁定标签', await page.eval('document.body.innerText.includes("已锁定")'));

  // ② 更正 A1 到 13
  await page.eval('document.querySelector("[data-act=demo-correct-13]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('更正后出现待复核横幅', await page.eval('document.body.innerText.includes("待复核")'));
  check('显示 0.80s 超容差原因', await page.eval('document.body.innerText.includes("0.80")'));
  check('A1 显示 13.00s', await page.eval('document.body.innerText.includes("13.00s")'));

  // 切到配对核对页
  await page.eval('document.querySelector("[data-tab=pairs]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('配对页有复核池', await page.eval('document.body.innerText.includes("待复核（原决定保留")'));

  // 数据层精确断言: 复核冻结的记录不会出现在自由边里
  const dataCheck = await page.eval(`(() => {
    const s = JSON.parse(localStorage.getItem('relay-check-state-v1'));
    const E = window.RelayEngine;
    const a = E.recompute(s);
    return {
      review: a.reviewPairs.map(r=>r.key),
      freeDemo: a.freeEdges.filter(e=>e.teamId==='demo').map(e=>e.key),
      binding: a.bindingPairs.filter(p=>p.teamId==='demo').map(p=>p.key),
    };
  })()`);
  check('数据层: 复核池含原锁定', dataCheck.review.includes('rec-demo-A-1|rec-demo-B-1'));
  check('数据层: demo 自由边为空（记录冻结）', dataCheck.freeDemo.length === 0);
  check('数据层: 另一笔锁定不受影响', dataCheck.binding.includes('rec-demo-A-2|rec-demo-B-2'));

  // 复核保留
  await page.eval('document.querySelector("[data-act=review-reaffirm]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('保留后仍显示待复核', await page.eval('document.body.innerText.includes("待复核")'));
  check('复核意见已登记', await page.eval('document.body.innerText.includes("人工复核后保留原决定")'));

  // 圈数页
  await page.eval('document.querySelector("[data-tab=laps]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('圈数页有编辑中预览', await page.eval('document.body.innerText.includes("编辑中预览")'));
  check('复核圈可追两笔记录', await page.eval('document.body.innerText.includes("rec-demo-A-1") && document.body.innerText.includes("rec-demo-B-1")'));

  // 交接页更正
  await page.eval('document.querySelector("[data-tab=handovers]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('交接页列出红队交接', await page.eval('document.body.innerText.includes("red-h1")'));

  // 确认版生成
  await page.eval('document.querySelector("[data-tab=confirmed]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  await page.eval('document.querySelector("[data-act=make-snapshot]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  check('确认版生成成功', await page.eval('document.body.innerText.includes("确认版圈数")'));
  const snap = await page.eval('JSON.parse(localStorage.getItem("relay-check-state-v1")).confirmedSnapshot');
  check('快照含复核项', snap.review.length === 1);
  check('快照每圈有两笔引用（复核圈也有）', snap.laps.every((l) => l.a && l.b));

  // 刷新后恢复
  await page.send('Page.reload');
  await page.eval('new Promise(r=>setTimeout(r,400))');
  const afterReload = await page.eval('JSON.parse(localStorage.getItem("relay-check-state-v1"))');
  check('刷新后更正仍在', afterReload.records.find((r) => r.id === 'rec-demo-A-1').correction.to === 13);
  check('刷新后确认版仍在', afterReload.confirmedSnapshot !== null);
  check('刷新后锁定仍在', Object.keys(afterReload.decisions).length >= 2);

  // 撤销更正 -> 复核消失
  await page.eval('document.querySelector("[data-tab=demo]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  await page.eval('document.querySelector("[data-act=demo-undo]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  const recovered = await page.eval(`(() => {
    const s = JSON.parse(localStorage.getItem('relay-check-state-v1'));
    return window.RelayEngine.recompute(s).reviewPairs.length;
  })()`);
  check('撤销更正后复核项清零', recovered === 0);

  // 交接时间更正 -> 跑者归属影响
  await page.eval('document.querySelector("[data-tab=handovers]").click()');
  await page.eval('new Promise(r=>setTimeout(r,100))');
  await page.eval(`(() => {
    document.getElementById('hcorr-red-h1').value = '15';
    document.getElementById('hreason-red-h1').value = '交接记晚了';
    document.querySelector('[data-act=correct-handover][data-id=red-h1]').click();
  })()`);
  await page.eval('new Promise(r=>setTimeout(r,100))');
  const handoverImpact = await page.eval(`(() => {
    const s = JSON.parse(localStorage.getItem('relay-check-state-v1'));
    const a = window.RelayEngine.recompute(s);
    const imp = window.RelayEngine.impactOfChanges(s, a);
    return {
      corrected: s.teams.find(t=>t.id==='red').handovers[0].time,
      runnerHits: imp.affectedRunners.map(x=>x.fromRunner+'->'+x.toRunner+'@lap'+x.lapNo),
    };
  })()`);
  check('交接时间已更正为 15', handoverImpact.corrected === 15);
  check('报告跑者归属变化（红-甲→红-乙）', handoverImpact.runnerHits.includes('红-甲->红-乙@lap2'));
  check('界面显示跑者变化标签', await page.eval('document.body.innerText.includes("红-甲 → 红-乙") || document.body.innerText.includes("红-甲->红-乙")'));

  // 确认版导出 -> 只读复核导入
  const exported = await page.eval(`(() => {
    const s = JSON.parse(localStorage.getItem('relay-check-state-v1'));
    return s.confirmedSnapshot;
  })()`);
  check('导出的快照结构完整', exported && exported.type === 'relay-confirm-snapshot' && Array.isArray(exported.laps));
  // 模拟文件导入: 直接走 validateSnapshot + reviewer 视图的等价路径
  await page.eval(`(() => {
    const snap = JSON.parse(localStorage.getItem('relay-check-state-v1')).confirmedSnapshot;
    window.__testSnap = window.RelayEngine.validateSnapshot(snap);
  })()`);
  check('快照通过导入校验', (await page.eval('window.__testSnap.type')) === 'relay-confirm-snapshot');
  await page.eval(`(() => { try { window.RelayEngine.validateSnapshot({foo:1}); window.__bad=false; } catch(e){ window.__bad=true; } })()`);
  check('非法快照被拒绝', await page.eval('window.__bad') === true);

  const consoleErrors = page.events
    .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
    .map((e) => e.params.args.map((a) => a.value).join(' '));
  check('无 console 错误', consoleErrors.length === 0);
  if (consoleErrors.length) console.log('CONSOLE:', consoleErrors);

  page.close();
  console.log(failures.length ? '\n' + failures.length + ' 项失败' : '\n全部通过');
  process.exit(failures.length ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
