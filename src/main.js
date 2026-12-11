import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const panel=node('div',{id:'panel'});
panel.style.cssText='width:min(100%,432px);height:312px;overflow:auto;position:relative;background:#e9f1f3';
const inner=node('div',{id:'inner'});
inner.style.cssText='width:520px;height:320px;position:relative';
const canvas=node('canvas',{id:'plate',width:2048,height:2048});
canvas.style.cssText='position:absolute;width:300px;height:300px;transform-origin:center;touch-action:none';
const transforms=['translateX(140px)','scaleX(-1)','rotate(90deg)','scale(.5)','translateX(-72px)'];
canvas.style.transform=transforms[config.index];
const glass=canvas.getContext('2d',{willReadFrequently:true});
for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
  glass.fillStyle=`rgb(${80+8*x},${110+6*y},${120+(x*17+y*7)%84})`;
  glass.fillRect(x*128,y*128,128,128);
}
const cross=node('span',{id:'cross'},'＋');
cross.style.cssText='position:fixed;color:red;z-index:1;pointer-events:none;transform:translate(-50%,-50%)';
const marks=node('ol',{id:'points'});
inner.append(canvas); panel.append(inner); stage.append(panel,cross,marks);
let scan=0; let turn=0;
function locate(event) {
  const image=glass.getImageData(0,0,2048,2048);
  const cells=new Map();
  for(let i=0;i<image.data.length;i+=4) {
    const color=(image.data[i]<<16)|(image.data[i+1]<<8)|image.data[i+2];
    cells.set(color,(cells.get(color)??0)+1);
  }
  scan=cells.size;
  const area=panel.getBoundingClientRect();
  const x=Math.round((event.clientX-area.left)*2048/300);
  const y=Math.round((event.clientY-area.top)*2048/300);
  return [x,y];
}
canvas.addEventListener('pointermove',event=>{
  const [x,y]=locate(event);
  cross.style.left=event.clientX+'px'; cross.style.top=event.clientY+'px';
  report(`${x}, ${y}`,{x,y,scan,turn});
});
panel.addEventListener('pointerdown',event=>{
  const [x,y]=locate(event);
  marks.append(node('li',{'data-point':`${x},${y}`},`${x}, ${y}`));
  report(`记录 ${x}, ${y}`,{x,y,points:marks.children.length,turn});
});
button('change','切换视图',()=>{
  if(config.index===0)panel.scrollLeft=84;
  else if(config.index===4)panel.style.width='211px';
  else canvas.style.transform=turn % 2 ? transforms[config.index] : 'none';
  turn++;
});
report('等待定位',{points:0,turn});
