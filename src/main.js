import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const panel=node('section',{id:'panel',hidden:''});
stage.append(node('p',{},'当前记录号 K-17'),panel);
let current='A';
let active=false;
let sequence=0;
let lastReady=null;
const cache=new Map();
const inFlight=new Map();
let volume;
const images=['narrow','wide'].map(name=>`/reference/${name}.svg`);
if(config.index===1) {
  document.head.append(node('link',{rel:'stylesheet',href:'/reference/gauge.css'}));
} else if(config.index===2) {
  for(const url of images) { const image=new Image(); image.src=url; }
} else if(config.index===3) {
  volume=['low','high'].map(name=>{
    const audio=new Audio(`/reference/${name}.wav`);
    audio.preload='auto'; return audio;
  });
} else if(config.index===4) {
  document.head.append(node('link',{rel:'preload',href:'/reference/review.woff2',as:'font',crossorigin:'anonymous'}));
  document.head.append(node('style',{},'@font-face{font-family:Inspection;src:url(/reference/review.woff2)}.proof{font:28px Inspection,monospace;width:8em}'));
}
function load(version) {
  if(version==='A') return import('/reference/ticket-A.mjs');
  return import('/reference/ticket-B.mjs');
}
function imprint(version) {
  if(cache.has(version)) return Promise.resolve(cache.get(version));
  if(!inFlight.has(version)) {
    const request=load(version).then(source=>{
      cache.set(version,source);
      inFlight.delete(version);
      return source;
    },error=>{
      inFlight.delete(version);
      throw error;
    });
    inFlight.set(version,request);
  }
  return inFlight.get(version);
}
function readyNodes(version,source) {
  const sample=source.samples[0];
  return [
    node('p',{id:'sample','data-sample':version,'data-state':'ready'},`${source.text} · 印样实物编号 ${sample.code}`),
    node('p',{id:'seal','data-stamp':sample.stamp},sample.stamp)
  ];
}
function renderPending(version,kind) {
  const banner=node('p',{id:'pending','class':kind,'data-state':kind,'data-target':version},
    kind==='loading'?`${version}版压印资料读取中…`:`${version}版压印资料读取失败，可再次打开或切换重试`);
  const kept=lastReady?readyNodes(lastReady.version,lastReady.source):[];
  panel.replaceChildren(banner,...kept);
  panel.hidden=false;
}
function renderReady(version,source) {
  panel.replaceChildren(...readyNodes(version,source));
  panel.hidden=false;
}
function stale(token,version) {
  return token!==sequence||!active||current!==version;
}
async function showImprint() {
  const version=current;
  const token=++sequence;
  const cached=cache.get(version);
  if(cached) {
    renderReady(version,cached);
    lastReady={version,source:cached};
    report(`看 ${version}`,{active:1,current:version,state:'ready'});
    return;
  }
  renderPending(version,'loading');
  report(`等待 ${version}`,{active:1,current:version,state:'loading'});
  try {
    const source=await imprint(version);
    if(stale(token,version))return;
    renderReady(version,source);
    lastReady={version,source};
    report(`看 ${version}`,{active:1,current:version,state:'ready'});
  } catch(error) {
    if(stale(token,version))return;
    renderPending(version,'error');
    report(`${version}版读取失败`,{active:1,current:version,state:'error'});
  }
}
async function show() {
  if(config.index===0) {
    await showImprint();
    return;
  }
  if(config.index===1) {
    panel.replaceChildren(node('p',{id:'sample',class:'short'},current==='A'?'短牙规形':'长牙规形'));
  } else if(config.index===2) {
    const image=node('img',{id:'sample',src:images[0],alt:'样张窄幅',width:'280',height:'90'});
    panel.replaceChildren(image);
  } else if(config.index===3) {
    const audio=volume[0];
    audio.controls=true; audio.id='sample'; panel.replaceChildren(audio);
    audio.play().catch(()=>{});
  } else {
    const digits=current==='A'?'483-6':'729-018-584-6';
    const shown=digits.slice(0,2)+digits.slice(3,4)+digits.slice(2,3)+digits.slice(4);
    panel.replaceChildren(node('p',{class:'proof',id:'sample'},shown));
  }
  panel.hidden=false;
  report(`看 ${current}`,{active:Number(active),current});
}
button('run','打开专用对照',()=>{active=true;show();});
button('change','切换对照对象',()=>{current=current==='A'?'B':'A';if(active)show();else report(`看 ${current}`,{active:0,current,state:'overview'});});
button('close','关闭对照',()=>{
  active=false;
  sequence++;
  lastReady=null;
  panel.hidden=true;
  panel.replaceChildren();
  report('已关闭',{active:0,current,state:'closed'});
});
report('概览',{active:0,current,state:'overview'});
