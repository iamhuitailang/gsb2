/* CDP 冒烟测试：加载页面、收集 console/异常、驱动关键交互、截图。node tests/browser.smoke.js */
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const URL = "file://" + path.join(__dirname, "..", "index.html");
const PORT = 9333;

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-sandbox",
    `--remote-debugging-port=${PORT}`, "--window-size=1500,1700",
    "about:blank"
  ], { stdio: "ignore" });

  try {
    /* 等待 devtools 接口就绪 */
    let targets;
    for (let i = 0; i < 50; i++) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
        if (targets.length) break;
      } catch {}
      await sleep(100);
    }
    const page = targets.find(t => t.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0;
    const pending = new Map();
    const consoleErrors = [];
    const exceptions = [];
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error")
        consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(" "));
      if (msg.method === "Runtime.exceptionThrown")
        exceptions.push(msg.params.exceptionDetails.text + " " + (msg.params.exceptionDetails.exception?.description || ""));
    };
    const send = (method, params = {}) => new Promise(res => {
      const mid = ++id; pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evalJs = async expr => {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error("eval error: " + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: URL });
    await sleep(1200);

    const results = {};

    /* 初始：样例细销 6 格、粗销 4 格 WALL */
    results.initial = await evalJs(`(() => {
      const all = computeAll(state);
      return {
        depth1: all.pins[0].depth, status1: all.pins[0].status,
        depth2: all.pins[1].depth, status2: all.pins[1].status,
        segs: all.segments.length,
        probeXInput: document.getElementById('probeX').value,
        pin1Input: document.getElementById('pin1D').value
      };
    })()`);

    /* 翻面下板：细销应变 4 格 FACE */
    results.afterFlip = await evalJs(`(() => {
      document.querySelectorAll('#stackList .stack-row')[1].querySelectorAll('button')[2].click();
      const all = computeAll(state);
      return { depth1: all.pins[0].depth, status1: all.pins[0].status, segs: all.segments.length };
    })()`);

    /* 存方案 + 翻回，做对照 */
    results.scheme = await evalJs(`(() => {
      document.getElementById('schemeName').value = '下板翻面';
      document.getElementById('btnSaveScheme').click();
      const savedCount = state.saved.length;
      /* 翻回正向 */
      document.querySelectorAll('#stackList .stack-row')[1].querySelectorAll('button')[2].click();
      state.view.compareId = state.saved[0].id; render();
      const rows = [...document.querySelectorAll('#compareBody tr')].map(tr =>
        [...tr.querySelectorAll('td')].slice(1).map(td => td.textContent.trim()));
      return { savedCount, compareRows: rows, compareVisible: !document.getElementById('compareWrap').classList.contains('hidden') };
    })()`);

    /* 导出 → 导入 往返（改个探针位置，导出，再载入验证恢复） */
    results.roundtrip = await evalJs(`(async () => {
      state.probe.x = 4.5; state.probe.y = 2.5; state.view.sectionAxis = 'x'; state.entry = 'bottom'; commit();
      const json = JSON.stringify(state);
      const obj = JSON.parse(json);
      validateImport(obj);
      state = obj; render();
      return { x: state.probe.x, y: state.probe.y, axis: state.view.sectionAxis, entry: state.entry };
    })()`);

    /* 切回顶面、恢复样例干净状态，供截图 */
    await evalJs(`document.getElementById('btnSample').click(); 'ok'`);
    await sleep(200);

    /* 截图：暗色（当前 headless 默认可能是 dark）与强制亮色 */
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await evalJs(`document.documentElement.removeAttribute('data-theme'); 'ok'`);
    await sleep(300);
    let shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync("/tmp/teach-light.png", Buffer.from(shot.data, "base64"));

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await sleep(300);
    shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync("/tmp/teach-dark.png", Buffer.from(shot.data, "base64"));

    results.consoleErrors = consoleErrors;
    results.exceptions = exceptions;
    console.log(JSON.stringify(results, null, 2));

    ws.close();
  } finally {
    chrome.kill();
  }
})().catch(e => { console.error("SMOKE FAIL:", e); process.exit(1); });
