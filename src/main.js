import './inspection.js';
import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const main=node('p',{id:'primary'},'正栏等待读取'); const side=node('p',{id:'secondary'},'附栏等待读取');
stage.append(main,side);
let chosen='A'; let runs=0;
// 单调递增的读取序号：只有最近一次读取可以写入界面，避免慢响应在切组后覆盖新样本
let sequence=0;
const primaryByGroup=new Map();
async function read(group,part) {
  const response=await fetch(`/api/read?group=${group}&part=${part}`);
  return {ok:response.ok,...await response.json()};
}
function showPrimary(primary) {
  primaryByGroup.set(primary.group, primary);
  main.textContent=`${primary.group} / R${primary.revision} / ${primary.value}`;
  main.dataset.group=primary.group;
}
function showSecondary(secondary) {
  side.textContent=`${secondary.group} / R${secondary.revision} / ${secondary.value}`;
  side.dataset.group=secondary.group;
  const primary=primaryByGroup.get(secondary.group);
  if(config.index===2&&secondary.empty) main.textContent='本段空值';
  if(config.index===4&&primary)main.textContent=`差值 ${secondary.value-primary.value} · R${primary.revision}/R${secondary.revision}`;
}
async function load(group) {
  const token=++sequence;
  // 两份记录同时发起，互不等待；各自返回后各自渲染
  const primaryPromise=read(group,'primary');
  const secondaryPromise=read(group,'secondary');
  let primary;
  try {
    primary=await primaryPromise;
  } catch {
    primary={ok:false};
  }
  if(token===sequence&&primary.ok) showPrimary(primary);
  let secondary;
  try {
    secondary=await secondaryPromise;
  } catch {
    secondary={ok:false};
  }
  if(token!==sequence) return;
  if (!secondary.ok) {
    // 外侧读取失败只标注附栏，主栏已读到的厚度保持不动
    side.textContent='附栏读取失败';
  } else {
    showSecondary(secondary);
  }
  report(`当前 ${chosen}，完成 ${++runs} 组`,{chosen,runs});
}
async function retrySecondary() {
  const group=main.dataset.group||chosen;
  const token=++sequence;
  // 重试只重新读取外侧，并核对返回的仍是当前原样件
  let secondary;
  try {
    secondary=await read(group,'secondary');
  } catch {
    secondary={ok:false};
  }
  if(token!==sequence) return;
  if(!secondary.ok||secondary.group!==group) {
    side.textContent='附栏读取失败';
    return;
  }
  showSecondary(secondary);
  report(`当前 ${chosen}，完成 ${runs} 组`,{chosen,runs});
}
button('run','读取本组',()=>load(chosen));
button('change','切到下一组',()=>{chosen=chosen==='A'?'B':'A';load(chosen);});
button('retry','重试附栏',retrySecondary);
report('等待开始',{chosen,runs});
