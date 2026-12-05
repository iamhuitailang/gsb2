import { launchChrome, CDP, chromePort } from './cdp.js';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const chrome = await launchChrome();
const cdp = await CDP.newPage(pathToFileURL(new URL('../index.html', import.meta.url).pathname).href);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
await cdp.waitFor('window.__app && document.querySelectorAll(".paper").length > 0', { timeout: 20000 });
await new Promise(r => setTimeout(r, 1000));
const before = new Set((await (await fetch(`http://127.0.0.1:${chromePort()}/json`)).json())
  .filter(t => t.type === 'page').map(t => t.id));
await cdp.eval("document.querySelector('#printBtn').click()");
let target;
for (let i = 0; i < 40; i++) {
  const all = (await (await fetch(`http://127.0.0.1:${chromePort()}/json`)).json()).filter(t => t.type === 'page');
  target = all.find(t => !before.has(t.id));
  if (target) break;
  await new Promise(r => setTimeout(r, 100));
}
console.log('print target url:', target.url, 'title:', target.title);
const pcdp = new CDP(target.webSocketDebuggerUrl);
await pcdp.ready;
await pcdp.send('Page.enable');
await pcdp.send('Runtime.enable');
await pcdp.waitFor('window.__printIntegrity', { timeout: 8000 });
await pcdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1300, deviceScaleFactor: 1, mobile: false });
await new Promise(r => setTimeout(r, 1000));
const banner = await pcdp.eval('document.querySelector("#bannerText").textContent');
console.log('banner:', banner);
const shot = await pcdp.send('Page.captureScreenshot', { format: 'png' });
writeFileSync('/tmp/handout-print2.png', Buffer.from(shot.data, 'base64'));
await pcdp.close();
await cdp.close();
await chrome.close();
console.log('saved');
