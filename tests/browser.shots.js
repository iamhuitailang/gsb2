/* 额外状态截图：翻面剖面、底面探入、沿X切、单侧壁。node tests/browser.shots.js */
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const URL = "file://" + path.join(__dirname, "..", "index.html");
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, ["--headless=new","--disable-gpu","--no-sandbox","--remote-debugging-port=9355","--window-size=1500,1700","about:blank"], { stdio: "ignore" });
  try {
    let targets;
    for (let i=0;i<50;i++){ try{ targets=await (await fetch("http://127.0.0.1:9355/json")).json(); if(targets.length)break;}catch{} await sleep(100);}
    const ws = new WebSocket(targets.find(t=>t.type==="page").webSocketDebuggerUrl);
    await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
    let id=0; const pend=new Map(); const errs=[];
    ws.onmessage=ev=>{const m=JSON.parse(ev.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m.result);pend.delete(m.id);} if(m.method==="Runtime.exceptionThrown")errs.push(m.params.exceptionDetails.text);};
    const send=(method,params={})=>new Promise(res=>{const mid=++id;pend.set(mid,res);ws.send(JSON.stringify({id:mid,method,params}));});
    const ev=async e=>(await send("Runtime.evaluate",{expression:e,returnByValue:true})).result.value;
    const shot=async f=>{const r=await send("Page.captureScreenshot",{format:"png",clip:{x:980,y:120,width:520,height:760,scale:1}});fs.writeFileSync(f,Buffer.from(r.data,"base64"));};
    await send("Runtime.enable"); await send("Page.enable");
    await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:"light"}]});
    await send("Page.navigate",{url:URL}); await sleep(1100);

    /* 1) 翻面下板 → 空段分离 */
    await ev(`document.querySelectorAll('#stackList .stack-row')[1].querySelectorAll('button')[2].click(); 'ok'`);
    await sleep(200);
    await shot("/tmp/shot-flip.png");

    /* 2) 从底面探入（保持翻面） */
    await ev(`document.querySelector('#entryToggle button[data-entry="bottom"]').click(); 'ok'`);
    await sleep(200);
    await shot("/tmp/shot-bottom.png");

    /* 3) 恢复样例，沿X切，单侧壁位置 */
    await ev(`document.getElementById('btnSample').click(); 'ok'`);
    await sleep(200);
    await ev(`document.querySelector('#axisToggle button[data-axis="x"]').click(); 'ok'`);
    await ev(`state.probe={x:3.4,y:3}; state.pins[1].diameter=1.8; commit(); 'ok'`);
    await sleep(200);
    await shot("/tmp/shot-xaxis.png");

    console.log("exceptions:", JSON.stringify(errs));
    ws.close();
  } finally { chrome.kill(); }
})().catch(e=>{console.error(e);process.exit(1);});
