import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const SOURCE = 2048;      // 源图坐标尺寸
const LAYOUT = 300;      // canvas 在页面上的布局尺寸
const SCALE = SOURCE / LAYOUT;

const panel = node('div', { id: 'panel' });
panel.style.cssText = 'width:min(100%,432px);height:312px;overflow:auto;position:relative;background:#e9f1f3';
const inner = node('div', { id: 'inner' });
inner.style.cssText = 'width:520px;height:320px;position:relative';
const canvas = node('canvas', { id: 'plate', width: SOURCE, height: SOURCE });
canvas.style.cssText = 'position:absolute;width:300px;height:300px;transform-origin:center;touch-action:none';
const transforms = ['translateX(140px)', 'scaleX(-1)', 'rotate(90deg)', 'scale(.5)', 'translateX(-72px)'];
canvas.style.transform = transforms[config.index];
const glass = canvas.getContext('2d', { willReadFrequently: true });
for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
  glass.fillStyle = `rgb(${80 + 8 * x},${110 + 6 * y},${120 + (x * 17 + y * 7) % 84})`;
  glass.fillRect(x * 128, y * 128, 128, 128);
}
const cross = node('span', { id: 'cross' }, '＋');
cross.style.cssText = 'position:fixed;color:red;z-index:1;pointer-events:none;transform:translate(-50%,-50%);display:none';
const marks = node('ol', { id: 'points' });
inner.append(canvas); panel.append(inner); stage.append(panel, cross, marks);

let turn = 0;

// 色块统计只在启动时扫描一次，指针事件中不再读取整幅图像
const frame = glass.getImageData(0, 0, SOURCE, SOURCE);
const colors = new Set();
for (let i = 0; i < frame.data.length; i += 4) {
  colors.add((frame.data[i] << 16) | (frame.data[i + 1] << 8) | frame.data[i + 2]);
}
const scan = colors.size;

// 几何缓存：客户端坐标 -> canvas 布局坐标的逆变换，以及面板视口
let inverse = new DOMMatrix();
let viewport = { left: 0, top: 0, right: 0, bottom: 0 };

function refreshGeometry() {
  // 布局盒（不含 CSS 变换）在客户端坐标中的位置。
  // offset 链给出面板内容坐标（不含面板自身滚动），因此要减去 panel.scrollLeft/Top；
  // 链在面板处停止，面板的视口位置由 getBoundingClientRect 给出。
  let contentX = 0;
  let contentY = 0;
  for (let el = canvas; el && el !== panel; el = el.offsetParent) {
    contentX += el.offsetLeft;
    contentY += el.offsetTop;
  }
  const panelRect = panel.getBoundingClientRect();
  const layoutX = panelRect.left + contentX - panel.scrollLeft;
  const layoutY = panelRect.top + contentY - panel.scrollTop;

  const origin = getComputedStyle(canvas).transformOrigin.split(' ').map(parseFloat);
  const raw = getComputedStyle(canvas).transform;
  const matrix = raw === 'none' ? new DOMMatrix() : new DOMMatrix(raw);
  // 完整渲染矩阵：先移到 transform-origin，应用 transform，再移回
  const render = new DOMMatrix()
    .translate(layoutX + origin[0], layoutY + origin[1])
    .multiply(matrix)
    .translate(-origin[0], -origin[1]);
  inverse = render.inverse();
  viewport = { left: panelRect.left, top: panelRect.top, right: panelRect.right, bottom: panelRect.bottom };
}

function locate(event) {
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
  // 窗口内部边缘可落点：0 与 LAYOUT 两个边界都算有效
  if (point.x < 0 || point.x > LAYOUT || point.y < 0 || point.y > LAYOUT) return null;
  if (event.clientX < viewport.left || event.clientX > viewport.right ||
      event.clientY < viewport.top || event.clientY > viewport.bottom) return null;
  return [Math.round(point.x * SCALE), Math.round(point.y * SCALE)];
}

function handleMove(event) {
  const point = locate(event);
  if (!point) {
    cross.style.display = 'none';
    report('窗口外：此处不能标记', { turn });
    return;
  }
  const [x, y] = point;
  cross.style.left = event.clientX + 'px';
  cross.style.top = event.clientY + 'px';
  cross.style.display = '';
  report(`${x}, ${y}`, { x, y, scan, turn });
}

function handleDown(event) {
  const point = locate(event);
  if (!point) return; // 窗口外不能新增记号
  const [x, y] = point;
  marks.append(node('li', { 'data-point': `${x},${y}` }, `${x}, ${y}`));
  report(`记录 ${x}, ${y}`, { x, y, points: marks.children.length, turn });
}

panel.addEventListener('pointermove', handleMove);
panel.addEventListener('pointerdown', handleDown);
panel.addEventListener('pointerleave', () => { cross.style.display = 'none'; });

new ResizeObserver(refreshGeometry).observe(panel);
panel.addEventListener('scroll', refreshGeometry);
window.addEventListener('resize', refreshGeometry);
refreshGeometry();

button('change', '切换视图', () => {
  if (config.index === 0) panel.scrollLeft = 84;
  else if (config.index === 4) panel.style.width = '211px';
  else canvas.style.transform = turn % 2 ? transforms[config.index] : 'none';
  turn++;
  refreshGeometry();
});
report('等待定位', { points: 0, turn });
