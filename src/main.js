import { syncCalibrationContext } from './inspection.js';
import { button, node, report, stage } from './ui.js';

const main=node('p',{id:'primary'},'正栏等待读取'); const side=node('p',{id:'secondary'},'附栏等待读取');
stage.append(main,side);
let chosen='A'; let runs=0;
// 读取批次号：每次发起读取加一。慢响应回来时，只有批次仍最新且组号仍是当前瓦块，才允许写入界面，
// 这样切到另一块瓦之后，上一块瓦晚到的正栏/附栏回包不会覆盖当前角阶。
let latestBatch=0;
async function read(group,part) {
  const response=await fetch(`/api/read?group=${group}&part=${part}`);
  return {ok:response.ok,...await response.json()};
}
function paintPrimary(data) {
  main.textContent=`${data.group} / R${data.revision} / ${data.value}`;
  main.dataset.group=data.group;
  syncCalibrationContext({group:data.group,revision:data.revision,primary:data.value});
}
function paintSecondary(data) {
  side.textContent=`${data.group} / R${data.revision} / ${data.value}`;
  side.dataset.group=data.group;
  syncCalibrationContext({group:data.group,revision:data.revision,secondary:data.value});
}
async function load(group) {
  const batch=++latestBatch;
  const stillCurrent=()=>batch===latestBatch&&group===chosen;
  // 同一瓦块的两份区域数据在同一个同步执行段内发起，两个请求的起点只差一次函数调用，远小于120ms；
  // 两份回包各自到达、各自校验归属后再渲染，互不等待。
  const primaryTask=read(group,'primary').catch(()=>({ok:false}));
  const secondaryTask=read(group,'secondary').catch(()=>({ok:false}));
  primaryTask.then(data=>{ if(stillCurrent()&&data.ok) paintPrimary(data); });
  secondaryTask.then(data=>{ if(stillCurrent()&&data.ok) paintSecondary(data); });
  await Promise.allSettled([primaryTask,secondaryTask]);
  // 即便这一组已被更新的切换取代，本次读取也按一次完成计数，状态条与刷新/重试节奏保持连续。
  report(`当前 ${chosen}，完成 ${++runs} 组`,{chosen,runs});
}
button('run','读取本组',()=>load(chosen));
button('change','切到下一组',()=>{chosen=chosen==='A'?'B':'A';load(chosen);});
button('retry','重试附栏',()=>load(chosen));
report('等待开始',{chosen,runs});
