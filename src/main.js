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
const glass=canvas.getContext('2d');
for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
  glass.fillStyle=`rgb(${80+8*x},${110+6*y},${120+(x*17+y*7)%84})`;
  glass.fillRect(x*128,y*128,128,128);
}
// 色块数量是静态值：按绘制公式在启动时统计一次即可，
// 不能在每次定位时 getImageData 扫描 2048×2048，否则连续找点会阻塞主线程。
const colors=new Set();
for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
  colors.add(((80+8*x)<<16)|((110+6*y)<<8)|(120+(x*17+y*7)%84));
}
let scan=colors.size; let turn=0;
const cross=node('span',{id:'cross'},'＋');
cross.style.cssText='position:fixed;color:red;z-index:1;pointer-events:none;transform:translate(-50%,-50%)';
const marks=node('ol',{id:'points'});
inner.append(canvas); panel.append(inner); stage.append(panel,cross,marks);

// 屏幕坐标 → 原图坐标。完整矩阵（含平移）求逆，配合 transform-origin:center 还原：
// 先由变换后包围盒中心和纯线性矩阵反推元素未变换时的视口原点，再把屏幕点经逆矩阵还原成本地坐标。
// 对平移、旋转、镜像、缩放以及无变换都成立，切换朝向后映射回同一个原字位。
let fullInverse=new DOMMatrix(), linear=new DOMMatrix(), originX=0, originY=0;
function syncView() {
  const matrix=new DOMMatrix(getComputedStyle(canvas).transform);
  fullInverse=matrix.inverse();
  linear=new DOMMatrix([matrix.a,matrix.b,matrix.c,matrix.d,0,0]);
}
syncView();
function locate(event) {
  const box=canvas.getBoundingClientRect();
  const ox=canvas.clientWidth/2, oy=canvas.clientHeight/2;
  const shifted=linear.transformPoint(new DOMPoint(ox,oy));
  originX=box.left+box.width/2-shifted.x;
  originY=box.top+box.height/2-shifted.y;
  const local=new DOMPoint(event.clientX-originX,event.clientY-originY).matrixTransform(fullInverse);
  const x=Math.round(local.x*canvas.width/canvas.clientWidth);
  const y=Math.round(local.y*canvas.height/canvas.clientHeight);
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
  syncView();
});
report('等待定位',{points:0,turn});
