import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const wrap=node('div',{class:'scrollbox'});
const list=node('ol',{id:'records'});
wrap.append(list); stage.append(wrap);
const rows=[];
let marks=0;
let markedId=null;
const markLabel=node('p',{id:'marked-id'},'暂无样点标记');
stage.append(markLabel);
let resumed=0;
let last=0;
let rejected=0;
let finished=0;
function draw(force=false) {
  const show=force?rows:rows.slice(-140);
  list.replaceChildren(...show.map(row=>node('li',{'data-id':row.id,'data-rev':row.revision},`${row.id} ${row.text} ${row.value}`)));
  const height=list.getBoundingClientRect().height;
  report(`接收 ${rows.length}，异常 ${rejected}`,{count:rows.length,rejected,finished,marks,last,height});
}
async function read() {
  const response=await fetch('/api/feed?resume='+resumed);
  const reader=response.body.getReader();
  let tail='';
  try {
    for(;;) {
      const {value,done}=await reader.read();
      if(done)break;
      const part=new TextDecoder().decode(value);
      const lines=(tail+part).split('\n'); tail=lines.pop();
      for(const line of lines) {
        if(!line)continue;
        const row=JSON.parse(line);
        rows.push(row); last=row.id;
      }
      draw();
    }
    if(config.index!==0 && tail) { const row=JSON.parse(tail); rows.push(row);last=row.id; }
  } catch (error) { rejected++; }
  finished++;
  draw(true);
}
button('run','开始接收',()=>read());
button('resume','断开后续读',()=>{resumed=1;read();});
button('mark','标记当前样点',()=>{marks++;markedId=last;markLabel.textContent='标记样点 '+markedId;draw();});
report('等待接收',{count:0,rejected,finished,marks,last});
