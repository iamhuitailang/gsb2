/* 通过 CDP 驱动 headless Chrome，在真实页面执行 browser-smoke.js。
 * 运行：node test/run-browser-smoke.js
 * 前置：python3 -m http.server 8765 已在仓库根目录启动。 */
"use strict";
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9222;
const TARGET = "http://127.0.0.1:8765/index.html";

function getJSON(path0) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: path0 }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => resolve(JSON.parse(d)));
    }).on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userDir = fs.mkdtempSync("/tmp/chrome-smoke-");
  const chrome = spawn(CHROME, [
    "--headless=new", `--remote-debugging-port=${PORT}`,
    "--disable-gpu", "--no-first-run", "--user-data-dir=" + userDir,
    "about:blank",
  ], { stdio: "ignore" });

  try {
    let version;
    for (let i = 0; i < 40; i++) {
      try { version = await getJSON("/json/version"); break; } catch { await sleep(250); }
    }
    if (!version) throw new Error("Chrome DevTools 未就绪");

    // 复用首个标签页（新版 Chrome 限制 GET /json/new）
    let tabs = [];
    for (let i = 0; i < 40; i++) {
      tabs = await getJSON("/json/list");
      if (tabs.length) break;
      await sleep(250);
    }
    const tab = tabs.find((t) => t.type === "page");
    if (!tab) throw new Error("没有可用标签页");
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0;
    const pending = new Map();
    const consoleLogs = [];
    const pageErrors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
      if (msg.method === "Runtime.consoleAPICalled") {
        consoleLogs.push(msg.params.args.map((a) => a.value).join(" "));
      }
      if (msg.method === "Runtime.exceptionThrown") {
        pageErrors.push(msg.params.exceptionDetails.exception?.description ||
          msg.params.exceptionDetails.text);
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: TARGET });
    // 等待页面 load
    await sleep(1500);

    // 先确认页面基础环境正常
    const probe = await send("Runtime.evaluate", {
      expression: "JSON.stringify({hasApp: !!window.__app, rows: document.querySelectorAll('.treerow').length})",
      returnByValue: true,
    });
    console.log("页面探针 =", probe.result?.value,
      probe.exceptionDetails ? probe.exceptionDetails.text : "");

    const smokeSrc = fs.readFileSync(path.join(__dirname, "browser-smoke.js"), "utf8");
    const expr = `(async () => { ${smokeSrc} })()`;
    const result = await send("Runtime.evaluate", {
      expression: expr, awaitPromise: true, returnByValue: true,
    });

    console.log("--- 页面 console 输出 ---");
    consoleLogs.forEach((l) => console.log(l));
    if (pageErrors.length) {
      console.log("--- 页面未捕获异常 ---");
      pageErrors.forEach((e) => console.log(e));
    }
    if (result.exceptionDetails) {
      console.log("--- 脚本执行异常 ---");
      console.log(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    } else {
      console.log("脚本返回 =", JSON.stringify(result.result));
    }
    const pass = consoleLogs.some((l) => l.startsWith("BROWSER_SMOKE ALL_PASS")) &&
      pageErrors.length === 0 && !result.exceptionDetails;
    console.log(pass ? "\n✅ 浏览器冒烟通过" : "\n❌ 浏览器冒烟失败");
    process.exit(pass ? 0 : 1);
  } finally {
    chrome.kill();
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  }
})().catch((e) => { console.error(e); process.exit(1); });
