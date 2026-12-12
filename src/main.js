import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const panel=node('section',{id:'panel',hidden:''});
stage.append(panel,node('p',{id:'tile-record'},'当前砖号 K-17'));
let current='A';
let active=false;
let previous;
let volume;
if(config.index===0) {
  previous=import('/reference/ticket-A.mjs');
  import('/reference/ticket-B.mjs').catch(()=>{});
} else if(config.index===1) {
  document.head.append(node('link',{rel:'stylesheet',href:'/reference/gauge.css'}));
} else if(config.index===3) {
  volume=['low','high'].map(name=>{
    const audio=new Audio(`/reference/${name}.wav`);
    audio.preload='auto'; return audio;
  });
} else if(config.index===4) {
  document.head.append(node('link',{rel:'preload',href:'/reference/review.woff2',as:'font',crossorigin:'anonymous'}));
  document.head.append(node('style',{},'@font-face{font-family:Inspection;src:url(/reference/review.woff2)}.proof{font:28px Inspection,monospace;width:8em}'));
}

// 地砖大样: 仅在展开时按当前方向取图, 每方向单飞去重, 同页复用已确认的图
const sampleImages={ narrow:'/reference/narrow.svg', wide:'/reference/wide.svg' };
const sampleReady=new Map();   // 方向 -> 已确认可用的 Image
const sampleLoading=new Map(); // 方向 -> 在途请求 Promise
let sampleView=null;           // 已渲染的 { orientation, image }
let sampleGeneration=0;        // 展开/切换的代际, 折叠后旧代际一律失效
function orientationOf() { return innerWidth < 600 ? 'narrow' : 'wide'; }
function orientationText(name) { return name==='narrow' ? '窄幅' : '宽幅'; }
function loadSample(name) {
  const cached=sampleReady.get(name);
  if(cached) return Promise.resolve(cached);
  const inflight=sampleLoading.get(name);
  if(inflight) return inflight;
  const request=new Promise((resolve,reject)=>{
    const image=new Image();
    image.alt=`样张${orientationText(name)}`;
    image.addEventListener('load',()=>{ sampleLoading.delete(name); image.id='sample'; sampleReady.set(name,image); resolve(image); });
    image.addEventListener('error',()=>{ sampleLoading.delete(name); reject(new Error(`样张 ${name} 读取失败`)); });
    image.src=sampleImages[name];
  });
  sampleLoading.set(name,request);
  return request;
}
function renderSampleSkeleton(orientation) {
  const label=sampleView ? orientationText(sampleView.orientation) : '样张加载中…';
  panel.replaceChildren(
    node('p',{id:'orientation'},label),
    node('div',{id:'sample-slot','aria-busy':'true'}, sampleView ? '' : '样张加载中…')
  );
  if(sampleView) panel.querySelector('#sample-slot').append(sampleView.image);
  panel.hidden=false;
  return orientation;
}
function showSample() {
  const generation=++sampleGeneration;
  const orientation=orientationOf();
  // 已确认的方向图与当前方向一致: 直接复用, 不产生任何请求
  if(sampleView?.orientation===orientation) { renderSampleSkeleton(orientation); return; }
  const cached=sampleReady.get(orientation);
  if(cached) {
    sampleView={ orientation, image:cached };
    renderSampleSkeleton(orientation);
    return;
  }
  // 新图未就绪: 保留旧图及其方向标的完整标识, 仅在槽位等待新图
  renderSampleSkeleton(orientation);
  loadSample(orientation).then(image=>{
    // 折叠或又一次展开/切换后, 迟到的图不再写入面板
    if(generation!==sampleGeneration || panel.hidden) return;
    sampleView={ orientation, image };
    const slot=node('div',{id:'sample-slot'});
    slot.append(image);
    panel.replaceChildren(node('p',{id:'orientation'},orientationText(orientation)),slot);
  }).catch(()=>{
    if(generation!==sampleGeneration || panel.hidden) return;
    panel.querySelector('#orientation').textContent=`${orientationText(orientation)}样张暂不可用`;
    const slot=panel.querySelector('#sample-slot');
    slot.removeAttribute('aria-busy');
    slot.textContent='样张读取失败';
  });
}

async function show() {
  if(config.index===0) {
    const source=await previous;
    panel.replaceChildren(node('p',{id:'sample','data-sample':'A'},source.text),node('p',{},source.samples[0].stamp));
  } else if(config.index===1) {
    panel.replaceChildren(node('p',{id:'sample',class:'short'},current==='A'?'短牙规形':'长牙规形'));
  } else if(config.index===2) {
    showSample();
  } else if(config.index===3) {
    const audio=volume[0];
    audio.controls=true; audio.id='sample'; panel.replaceChildren(audio);
    audio.play().catch(()=>{});
  } else {
    const digits=current==='A'?'483-6':'729-018-584-6';
    const shown=digits.slice(0,2)+digits.slice(3,4)+digits.slice(2,3)+digits.slice(4);
    panel.replaceChildren(node('p',{class:'proof',id:'sample'},shown));
  }
  if(config.index!==2) panel.hidden=false;
  report(`看 ${current}`,{active:Number(active),current});
}
button('run','打开专用对照',()=>{active=true;show();});
button('change','切换对照对象',()=>{current=current==='A'?'B':'A';if(active)show();else report(`看 ${current}`,{current});});
button('close','关闭对照',()=>{active=false;panel.hidden=true;sampleGeneration++;report('已关闭',{active:0,current});});
addEventListener('resize', () => { if(active) show(); });
report('概览',{active:0,current});
