const shapes = Array.from({length: 60000}, (_, id) => ({id, left:(id*17)%640, top:(id*29)%360,
  dx:id%5-2, dy:id%7-3, depth:(id%97)-48, width:17+id%42, height:15+id%43}));
const wrap = (position, size) => ((position % size) + size) % size;
function project(shape, frame) {
  return {id:shape.id, left:wrap(shape.left+frame*shape.dx, 640), top:wrap(shape.top+frame*shape.dy, 360),
    width:shape.width, height:shape.height, depth:shape.depth};
}
function covers(x, y, projected) {
  const px = x - projected.left, py = y - projected.top;
  if (px < 0 || py < 0 || px > projected.width || py > projected.height) return false;
  return px * projected.height + py * projected.width <= projected.width * projected.height;
}
export function hit(frame, x, y, hidden = -1) {
  const result = [];
  for (const shape of shapes) {
    if (shape.id === hidden) continue;
    const projected = project(shape, frame);
    if (covers(x,y,projected)) result.push(projected);
  }
  result.sort((a,b) => b.depth-a.depth || a.id-b.id);
  return result.map(shape=>shape.id);
}
const form = document.querySelector('form');
const output = document.querySelector('#stack');
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const number = id => document.querySelector(id).valueAsNumber;
form.addEventListener('submit', event => {
  event.preventDefault();
  const frame = number('#frame');
  const x = number('#x'), y = number('#y');
  const stack = hit(frame,x,y,document.querySelector('#hide').checked ? number('#hidden') : -1);
  ctx.clearRect(0,0,640,360);
  for (const id of [...stack].reverse()) {
    const shape=project(shapes[id],frame);
    ctx.fillStyle=`hsl(${id%221} 30% 36% / .32)`;
    ctx.beginPath(); ctx.moveTo(shape.left,shape.top); ctx.lineTo(shape.left+shape.width,shape.top);
    ctx.lineTo(shape.left,shape.top+shape.height); ctx.fill();
  }
  output.textContent=stack.join(',');
});
