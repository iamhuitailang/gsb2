import './inspection.js';
import { config } from './config.js';
import { button, field, node, report, stage } from './ui.js';

const key='inspection-book';
const book=JSON.parse(localStorage.getItem(key) || 'null') ?? {
  values:{A:'原-A',B:'原-B'}, confirmed:{A:'原-A',B:'原-B'}, history:[], void:{},
  source:Array.from({length:6600},(_,i)=>[i+1,`现有样本 ${i+1} 槽位 ${i*17%281} 保留本册固定值`]),
};
const query=new URL(location.href).searchParams;
const input=field('edit','当前点的备注');
const table=node('pre',{id:'book'});
stage.append(table);
let selected=query.get('group') || 'A';
let prior='';
let draft='';
function render() {
  const data={selected, values:book.values, confirmed:book.confirmed, void:book.void, history:book.history};
  table.textContent=JSON.stringify(data,null,2);
  report(`当前 ${selected}，已确认 ${book.confirmed[selected]??'空'}`,{selected,marked:0});
}
function store() { localStorage.setItem(key,JSON.stringify(book)); render(); }
input.addEventListener('input',()=>{
  prior=draft;
  draft=input.value;
  book.values[config.index===2?'A':selected]=draft;
  store();
});
button('run','确认当前点',()=>{
  const slot=config.index===2?'A':selected;
  const value=input.value || book.values[slot];
  book.confirmed[slot]=value;
  book.values[slot]=value;
  delete book.void[slot];
  book.history.push({slot,value});
  store();
});
button('change','切到另一点',()=>{selected=selected==='A'?'B':'A';input.value=book.values[selected]??'';render();});
button('cancel','作废当前点',()=>{book.void[selected]=true;delete book.values[selected];store();});
button('undo','撤销本窗最近修改',()=>{
  if(config.index===4) {
    book.confirmed[selected]=prior;
    book.values[selected]=prior;
  } else book.values[selected]=prior;
  input.value=prior; store();
});
if(config.index===3) {
  window.addEventListener('pagehide',()=>{
    book.confirmed[selected]=book.values[selected];
    localStorage.setItem(key,JSON.stringify(book));
  });
}
input.value=book.values[selected]??'';
render();
