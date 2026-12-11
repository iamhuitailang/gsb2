import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const panel=node('section',{id:'panel',hidden:''});
stage.append(node('p',{},'当前记录号 K-17'),panel);
let current='A';
let active=false;
let previous;
let volume;
const images=['narrow','wide'].map(name=>`/reference/${name}.svg`);
const gaugeVariants={
  A:{name:'短牙规形',className:'short'},
  B:{name:'长牙规形',className:'long'},
};
let gaugeLink=null;
let gaugeLoading=null;
let showToken=0;
if(config.index===0) {
  previous=import('/reference/ticket-A.mjs');
  import('/reference/ticket-B.mjs').catch(()=>{});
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
function ensureGaugeStyles() {
  if(gaugeLink) return gaugeLoading;
  const link=node('link',{rel:'stylesheet',href:'/reference/gauge.css'});
  const loading=new Promise((resolve,reject)=>{
    link.addEventListener('load',()=>resolve(link),{once:true});
    link.addEventListener('error',()=>{
      link.remove();
      if(gaugeLink===link){gaugeLink=null;gaugeLoading=null;}
      reject(new Error('gauge stylesheet failed'));
    },{once:true});
  });
  gaugeLink=link;
  gaugeLoading=loading;
  document.head.append(link);
  return loading;
}
async function show() {
  const token=++showToken;
  if(config.index===0) {
    const source=await previous;
    if(token!==showToken||!active)return;
    panel.replaceChildren(node('p',{id:'sample','data-sample':'A'},source.text),node('p',{},source.samples[0].stamp));
  } else if(config.index===1) {
    const variant=gaugeVariants[current];
    try {
      await ensureGaugeStyles();
    } catch(error) {
      if(token===showToken&&active)report('规形样式不可用',{active:Number(active),current});
      return;
    }
    if(token!==showToken||!active)return;
    panel.replaceChildren(node('p',{id:'sample',class:variant.className},variant.name));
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
  if(token!==showToken||!active)return;
  panel.hidden=false;
  report(`看 ${current}`,{active:Number(active),current});
}
button('run','打开专用对照',()=>{active=true;show();});
button('change','切换对照对象',()=>{current=current==='A'?'B':'A';if(active)show();else report(`看 ${current}`,{current});});
button('close','关闭对照',()=>{active=false;showToken++;panel.hidden=true;report('已关闭',{active:0,current});});
report('概览',{active:0,current});
