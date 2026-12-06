/* 截图脚本：node tests/screenshot.js [输出路径]
   需先以 --remote-debugging-port=9222 启动 Chrome。 */
const OUT = process.argv[2] || "/tmp/pane-reader.png";

const res = await fetch("http://127.0.0.1:9222/json");
const tabs = await res.json();
const tab = tabs.find(t => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0;
const pend = new Map();
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
};
const send = (method, params = {}) => {
  const mid = ++id;
  return new Promise(r => { pend.set(mid, r); ws.send(JSON.stringify({ id: mid, method, params })); });
};
const ev = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.result.value;
const fs = await import("node:fs");

await send("Page.enable");
await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Storage.clearDataForOrigin", { origin: "http://localhost:8765", storageTypes: "local_storage" });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://localhost:8765/index.html?shot=1" });
await new Promise(r => setTimeout(r, 1400));

// 构造一个有代表性的布局：横拆后再纵拆，滚动到不同小节，并打开跟随锁定
await ev(`(() => {
  const leaves = Tree.collectLeaves(State.state.root);
  document.querySelector('.doc-scroll[data-leaf-id="'+leaves[0].id+'"]').scrollTop = 600;
  App.splitSelected('col');
})()`);
await new Promise(r => setTimeout(r, 400));
await ev(`(() => {
  const lock = document.getElementById('scroll-lock');
  lock.checked = true; lock.dispatchEvent(new Event('change'));
  const leaves = Tree.collectLeaves(State.state.root);
  const doc = document.querySelector('.doc-scroll[data-leaf-id="'+leaves[0].id+'"]');
  const h = doc.querySelector('h2[data-section-id="s-4"]');
  doc.scrollTop = h.offsetTop - doc.offsetTop;
  doc.dispatchEvent(new Event('scroll'));
})()`);
await new Promise(r => setTimeout(r, 700));

const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(OUT, Buffer.from(shot.result.data, "base64"));
console.log("截图已保存:", OUT);
ws.close();
