import './inspection.js';
import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const main=node('p',{id:'primary'},'正栏等待读取'); const side=node('p',{id:'secondary'},'附栏等待读取');
stage.append(main,side);
let chosen='A'; let runs=0;
async function read(group,part) {
  const response=await fetch(`/api/read?group=${group}&part=${part}`);
  return {ok:response.ok,...await response.json()};
}
async function load(group) {
  const primary=await read(group,'primary');
  main.textContent=`${primary.group} / R${primary.revision} / ${primary.value}`;
  main.dataset.group=primary.group;
  const secondary=await read(group,'secondary');
  if (!secondary.ok) {
    side.textContent='附栏读取失败';
    if (config.index===0 || config.index===3) main.textContent='同步失败，等待重试';
  } else {
    side.textContent=`${secondary.group} / R${secondary.revision} / ${secondary.value}`;
    side.dataset.group=secondary.group;
    if(config.index===2&&secondary.empty) main.textContent='本段空值';
    if(config.index===4)main.textContent=`差值 ${secondary.value-primary.value} · R${primary.revision}/R${secondary.revision}`;
  }
  report(`当前 ${chosen}，完成 ${++runs} 组`,{chosen,runs});
}
button('run','读取本组',()=>load(chosen));
button('change','切到下一组',()=>{chosen=chosen==='A'?'B':'A';load(chosen);});
button('retry','重试附栏',()=>load(chosen));
report('等待开始',{chosen,runs});
