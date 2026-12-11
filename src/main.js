import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const fixtures = [
  [10,12,null,17,18,19,null,25],
  [4,6,-1,'zero',5,3,-2,'zero',8],
  [0,10,10,20,25,30],
  [358,359,1,2,null],
  [[2,8],[5,13],[13,16],[18,22],[24,23],[25,25]],
];
const view = node('div', { class: 'scrollbox' });
const table = node('ol', { id:'rows' });
view.append(table); stage.append(node('h2', {id:'summary'},'待重算'),view);
let marks=0;
let run=0;
const input=fixtures[config.index];
const yieldToMain=()=>new Promise(resolve=>{
  const timer=setTimeout(resolve,64);
  requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
});
function samples(size) {
  return Array.from({length:size},(_,i)=>{
    const value=input[i%input.length];
    if(config.index!==4)return value;
    const offset=Math.floor(i/input.length)*31;
    return value.map(bound=>bound+offset);
  });
}
function segmentSummary(values) {
  let segments=0,count=0,start=0,first=null,last=null;
  const close=end=>{
    if(!start)return;
    if(!first)first=[start,end];
    last=[start,end];
    start=0;
  };
  values.forEach((value,i)=>{
    if(Number.isFinite(value)){count++;if(!start){start=i+1;segments++;}}
    else close(i);
  });
  close(values.length);
  return {segments,count,first,last};
}
function summarize(values) {
  const valid=values.filter(Number.isFinite);
  if (config.index===0) return segmentSummary(values);
  if (config.index===1) {
    const total=valid.reduce((sum,x)=>sum+x,0);
    return {segments:1,first:total,last:total};
  }
  if (config.index===2) return [0,10,20].map(start=>valid.filter(x=>x>=start&&x<=start+10).length);
  if (config.index===3) return {direction:valid.reduce((sum,x)=>sum+x,0)/valid.length,count:valid.length};
  return {length:values.reduce((sum,pair)=>sum+Math.max(0,pair[1]-pair[0]),0),invalid:0,first:values[0][0],last:values.at(-1)[1]};
}
async function recalculate(size) {
  const token=++run;
  const values=samples(size);
  const result=summarize(values);
  document.querySelector('#summary').textContent=JSON.stringify(result);
  table.replaceChildren();
  const chunk=400;
  for(let from=0;from<size&&token===run;from+=chunk){
    const fragment=document.createDocumentFragment();
    for(let i=from;i<Math.min(from+chunk,size);i++){
      const sample=values[i];
      const row=node('li',{'data-id':i+1},`${i+1}　${String(sample)}　${config.title}`);
      row.append(node('span',{class:'chip'},sample===null?'缺测':'在案'));
      fragment.append(row);
    }
    table.append(fragment);
    await yieldToMain();
  }
  if(token!==run)return;
  report(`已重算 ${size} 条`,{result:JSON.stringify(result),count:size,visible:table.getBoundingClientRect().height,marks});
}
button('run','重算整批',()=>recalculate(13800));
button('sample','重算小样',()=>recalculate(input.length));
button('mark','标记',()=>report(`标记 ${++marks}`,{marks}));
report('可选小样或整批',{count:0,marks:0});
