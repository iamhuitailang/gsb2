import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const panel=node('div',{id:'panel'});
panel.style.cssText='width:min(100%,432px);height:312px;overflow:auto;position:relative;background:#e9f1f3';
const inner=node('div',{id:'inner'});
inner.style.cssText='width:520px;height:320px;position:relative';
const canvas=node('canvas',{id:'plate',width:2048,height:2048});
canvas.style.cssText='position:absolute;width:300px;height:300px;transform-origin:center;touch-action:none';
// 布局原点锚点:零尺寸、无变换,固定在画布的布局 (0,0)。getBoundingClientRect 不受画布 transform 影响,
// 用它取得随滚动/布局变化自动更新的视口布局原点,作为逆变换基准
const anchor=node('span',{id:'layout-anchor'});
anchor.style.cssText='position:absolute;left:0;top:0;width:0;height:0;pointer-events:none';
const transforms=['translateX(140px)','scaleX(-1)','rotate(90deg)','scale(.5)','translateX(-72px)'];
// 标记层与画布同位置、同变换,标记只存一份原图(纸张)坐标,正反面切换后自动落在同一纸上位置
const layer=node('div',{id:'mark-layer'});
layer.style.cssText='position:absolute;left:0;top:0;width:300px;height:300px;transform-origin:center;pointer-events:none';
function applyView(transform) {
  canvas.style.transform=transform;
  layer.style.transform=transform;
}
applyView(transforms[config.index]);
const glass=canvas.getContext('2d',{willReadFrequently:true});
for(let y=0;y<16;y++) for(let x=0;x<16;x++) {
  glass.fillStyle=`rgb(${80+8*x},${110+6*y},${120+(x*17+y*7)%84})`;
  glass.fillRect(x*128,y*128,128,128);
}
const cross=node('span',{id:'cross'},'＋');
cross.style.cssText='position:fixed;color:red;z-index:1;pointer-events:none;transform:translate(-50%,-50%)';
const marks=node('ol',{id:'points'});
inner.append(anchor,canvas,layer); panel.append(inner); stage.append(panel,cross,marks);

// 颜色扫描只做一次,指针移动时不再读取全图像素,避免长任务阻塞主线程
let scan=0; let turn=0;
{
  const image=glass.getImageData(0,0,2048,2048);
  const cells=new Map();
  for(let i=0;i<image.data.length;i+=4) {
    const color=(image.data[i]<<16)|(image.data[i+1]<<8)|(image.data[i+2]);
    cells.set(color,(cells.get(color)??0)+1);
  }
  scan=cells.size;
}

// 指针坐标 -> 2048 原图坐标。按 CSS 变换完整公式(含 transform-origin)求逆,
// 镜像、旋转、缩放、平移和滚动都由浏览器矩阵统一处理:
//   正向 client = o + M · (p − o),其中 o 为视口内固定变换原点(布局原点 + origin 150,150)
//   故局部 local = o + M⁻¹ · (client − o) − 布局原点
const SOURCE=2048;
const BOX=300;
const ORIGIN=BOX/2;
// 逆矩阵只随 transform 变化,可缓存;布局原点受滚动、列表增删、容器改尺寸影响,每次实时读取
let inverse=new DOMMatrix(getComputedStyle(canvas).transform).inverse();
function refreshMap() {
  inverse=new DOMMatrix(getComputedStyle(canvas).transform).inverse();
}
panel.addEventListener('scroll',refreshMap,{passive:true});
window.addEventListener('resize',refreshMap);
function locate(event) {
  const base=anchor.getBoundingClientRect();
  const originX=base.left+ORIGIN;
  const originY=base.top+ORIGIN;
  const back=inverse.transformPoint(new DOMPoint(event.clientX-originX,event.clientY-originY));
  const localX=originX+back.x-base.left;
  const localY=originY+back.y-base.top;
  const x=Math.round(Math.min(Math.max(localX,0),BOX)*SOURCE/BOX);
  const y=Math.round(Math.min(Math.max(localY,0),BOX)*SOURCE/BOX);
  return [x,y];
}

// 标记以原图坐标为唯一键,同一纸上位置正反面只有一份
const placed=new Map();
function addMark(x,y) {
  const key=`${x},${y}`;
  if(placed.has(key)) return placed.get(key);
  const dot=node('span',{class:'mark','data-point':key});
  dot.style.cssText='position:absolute;width:14px;height:14px;border:2px solid red;border-radius:50%;background:rgba(255,255,255,.35);transform:translate(-50%,-50%)';
  dot.style.left=(x*300/SOURCE)+'px';
  dot.style.top=(y*300/SOURCE)+'px';
  layer.append(dot);
  const item=node('li',{'data-point':key},`${x}, ${y}`);
  marks.append(item);
  placed.set(key,{dot,item});
  return placed.get(key);
}

canvas.addEventListener('pointermove',event=>{
  const [x,y]=locate(event);
  cross.style.left=event.clientX+'px'; cross.style.top=event.clientY+'px';
  report(`${x}, ${y}`,{x,y,scan,turn});
});
panel.addEventListener('pointerdown',event=>{
  const [x,y]=locate(event);
  addMark(x,y);
  report(`记录 ${x}, ${y}`,{x,y,points:marks.children.length,turn});
});
button('change','切换视图',()=>{
  if(config.index===0)panel.scrollLeft=84;
  else if(config.index===4)panel.style.width='211px';
  else applyView(turn % 2 ? transforms[config.index] : 'none');
  turn++;
  refreshMap();
});
report('等待定位',{points:0,turn});
