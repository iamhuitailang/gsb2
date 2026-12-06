/* 窄屏折叠 + 合并对话框截图：node tests/screenshot-narrow.js */
const OUT = process.argv[2] || "/tmp/pane-narrow.png";
const res = await fetch("http://127.0.0.1:9222/json");
const tabs = await res.json();
const tab = tabs.find(t => t.type === "page");
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0;
const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const send = (method, params = {}) => { const mid = ++id; return new Promise(r => { pend.set(mid, r); ws.send(JSON.stringify({ id: mid, method, params })); }); };
const ev = async expression => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.result.value;
const fs = await import("node:fs");

await send("Page.enable");
await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Storage.clearDataForOrigin", { origin: "http://localhost:8765", storageTypes: "local_storage" });
// 先在宽屏拆出 4 窗格
await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://localhost:8765/index.html?shot=2" });
await new Promise(r => setTimeout(r, 1200));
await ev(`App.splitSelected('row')`);
await new Promise(r => setTimeout(r, 300));
await ev(`App.splitSelected('row')`);
await new Promise(r => setTimeout(r, 300));
// 切材料让标签颜色不同
await ev(`(() => {
  const leaves = Tree.collectLeaves(State.state.root);
  leaves[1].materialId = 'mat-qa'; leaves[2].materialId = 'mat-sec';
  State.persist(); Render.render();
})()`);
await new Promise(r => setTimeout(r, 300));
// 缩窄触发折叠
await send("Emulation.setDeviceMetricsOverride", { width: 420, height: 860, deviceScaleFactor: 1, mobile: false });
await new Promise(r => setTimeout(r, 700));
// 打开合并对话框
await ev(`document.getElementById('btn-merge').click()`);
await new Promise(r => setTimeout(r, 300));
const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(OUT, Buffer.from(shot.result.data, "base64"));
console.log("截图已保存:", OUT);
ws.close();
