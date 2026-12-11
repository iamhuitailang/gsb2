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
// 单元格配色在绘制前就已知，唯一色数由绘制循环一次算出（结果与回读像素一致）。
// 指针移动时不再 getImageData 回读整张 2048² 位图（每次约 16MB 同步拷贝），定位点才不会断续。
const palette=new Set();
for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
  const color=`rgb(${80+8*x},${110+6*y},${120+(x*17+y*7)%84})`;
  glass.fillStyle=color;
  glass.fillRect(x*128,y*128,128,128);
  palette.add(color);
}
const scan=palette.size;
const cross=node('span',{id:'cross'},'＋');
cross.style.cssText='position:fixed;color:red;z-index:1;pointer-events:none;transform:translate(-50%,-50%)';
const marks=node('ol',{id:'points'});
inner.append(canvas); panel.append(inner); stage.append(panel,cross,marks);
let turn=0;
const identity=new DOMMatrixReadOnly();
let transformKey=null;
let inverse=identity;
// 画纸的变换只在“切换视图”里改写；按行内变换缓存逆矩阵，连续移动时不再重复读取计算样式。
// 逆矩阵只含线性部分：平移量 (e,f) 已经体现在变换后的包围盒中心上，再放进逆矩阵会被扣两次。
function currentInverse() {
  const transform=canvas.style.transform||'none';
  if(transform!==transformKey){
    const resolved=getComputedStyle(canvas).transform;
    const m=resolved&&resolved!=='none'?new DOMMatrixReadOnly(resolved):identity;
    inverse=new DOMMatrixReadOnly([m.a,m.b,m.c,m.d,0,0]).inverse();
    transformKey=transform;
  }
  return inverse;
}
function locate(event) {
  // transform 以 transform-origin:center 为原点，画纸四角对称，所以变换后包围盒的中心始终是布局中心经变换的像，
  // 并随容器横向滚动同步移动——同一个交点滚动前后读出的原图坐标因此不变。
  // 指针相对包围盒中心的偏移乘线性逆矩阵，就还原成画纸未变换时的本地偏移，
  // 再按源图尺寸换算成原图坐标；镜像、旋转、缩放以及版面四边都由同一公式覆盖。
  const box=canvas.getBoundingClientRect();
  const width=canvas.offsetWidth||canvas.width;
  const height=canvas.offsetHeight||canvas.height;
  const local=currentInverse().transformPoint(new DOMPoint(
    event.clientX-(box.left+box.width/2),
    event.clientY-(box.top+box.height/2)
  ));
  const x=Math.round(local.x*canvas.width/width+canvas.width/2);
  const y=Math.round(local.y*canvas.height/height+canvas.height/2);
  return [x,y];
}
function place(event) {
  cross.style.left=event.clientX+'px';
  cross.style.top=event.clientY+'px';
}
canvas.addEventListener('pointermove',event=>{
  const [x,y]=locate(event);
  place(event);
  report(`${x}, ${y}`,{x,y,scan,turn});
});
panel.addEventListener('pointerdown',event=>{
  const [x,y]=locate(event);
  // 轻点可能没有 pointermove，落点记录与十字线仍要对齐到本次指针位置。
  place(event);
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
