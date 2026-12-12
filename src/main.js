import './inspection.js';
import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const annotation=node('div',{id:'annotation'});
const anchor=node(config.index===3?'button':'p',{id:'anchor'},['基准色 K-17','读到 K-17 边注','参考线 K-17','确认当前齿孔 K-17','保持这一条回弹记录 K-17'][config.index]);
const secondary=node('p',{id:'secondary'},'另一栏参考线 K-17');
const sample=node('div',{id:'sample'},'样本号 K-17');
const footer=node('p',{id:'footer'},'确认区已固定');
stage.append(annotation,sample,anchor,secondary,footer);
anchor.addEventListener('click',()=>report('已标记 K-17',{marked:1}));
button('mark','标记当前项',()=>anchor.click());
let edition='A';
function openNotice() {
fetch('/api/notice?edition='+edition).then(r=>r.json()).then(data=>{
  const note=node('aside',{id:'surprise'},data.text);
  note.style.cssText='padding:18px;height:165px;background:#ddebf0;overflow:auto';
  annotation.hidden=false;
  annotation.append(note);
  annotation.dataset.edition=data.edition;
  if(config.index===0)sample.style.visibility='hidden';
  else if(config.index===1) {
    const artwork=node('div',{id:'rubbing','data-edition':data.edition},`拓片 ${data.edition} · ${data.width}×${data.height}`);
    artwork.style.cssText=`width:100%;aspect-ratio:${data.width}/${data.height};background:#a6bab9`;
    note.prepend(artwork);
    sample.style.position='relative'; sample.style.top='31px'; sample.style.background='#b4cbd5';
  } else if(config.index===2) secondary.style.marginTop='58px';
  else if(config.index===3) {
    const bounds=anchor.getBoundingClientRect(); footer.style.cssText=`position:fixed;top:${bounds.top}px;left:15px;width:calc(100% - 25px);height:52px;margin:0;background:white;padding:8px`;
  } else {
    const legend=node('p',{id:'legend2'},'背面量尺说明'); legend.style.cssText='position:absolute;top:0;background:#ddebf0';
    note.style.position='relative'; note.append(legend);
  }
  report('说明已到',{ready:1,revision:data.revision});
});
}
button('change','切换卷',()=>{edition=edition==='A'?'B':'A';openNotice();});
button('close','折叠说明',()=>{annotation.hidden=true;});
openNotice();
report('初始记录已显示',{ready:0,marked:0});
