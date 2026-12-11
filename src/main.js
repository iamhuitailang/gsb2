import { config } from './config.js';
import { button, node, report, stage } from './ui.js';
import { summarizeDirection } from './direction.js';

const fixtures = [
  [10,12,null,17,18,19,null,25],
  [4,6,-1,'zero',5,3,-2,'zero',8],
  [0,10,10,20,25,30],
  [358,359,1,2,null],
  [[2,8],[5,13],[13,16],[18,22],[24,23],[25,25]],
];
const input = fixtures[config.index];
// 虚拟滚动：滚动盒里只挂载可视区附近的行，DOM 节点数与总条数无关，
// 整批上万条也不会触发覆盖整棵列表的样式/布局任务。
// 行高 = 行高 24px（16px × 1.5）+ 上下 padding 4px + 下边框 1px，改动
// page.html 里 li 的字号/内边距/边框时需要同步调整。
const ROW_HEIGHT = 29;
const OVERSCAN = 10;            // 可视区上下各多渲染的行数，避免滚动留白
function samples(size) {
  return Array.from({length:size},(_,i)=>{
    const value=input[i%input.length];
    if(config.index!==4)return value;
    const offset=Math.floor(i/input.length)*31;
    return value.map(bound=>bound+offset);
  });
}

const view = node('div', { class: 'scrollbox' });
// spacer 撑出完整滚动高度，viewport 绝对定位、只承载当前窗口内的行。
const spacer = node('div', { id: 'rows-spacer' });
spacer.style.position = 'relative';
const table = node('ol', { id: 'rows' });
table.style.cssText = 'position:absolute;inset:0;margin:0;padding-left:32px;list-style:none';
spacer.append(table);
view.append(spacer);
stage.append(node('h2', {id:'summary'},'待重算'),view);

let marks = 0;
let current = [];              // 当前一轮重算的全部样品（数据层，不逐行建 DOM）
function visibleRange() {
  const scrollTop = view.scrollTop;
  const viewHeight = view.clientHeight || 380;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(current.length, Math.ceil((scrollTop + viewHeight) / ROW_HEIGHT) + OVERSCAN);
  return [first, last];
}
function renderWindow() {
  const [first, last] = visibleRange();
  const fragment = document.createDocumentFragment();
  for (let i = first; i < last; i++) {
    const sample = current[i];
    const row = node('li', {'data-id':i+1},`${i+1}　${String(sample)}　${config.title}`);
    row.style.cssText = `position:absolute;top:${i * ROW_HEIGHT}px;height:${ROW_HEIGHT}px;width:100%`;
    row.append(node('span',{class:'chip'},sample===null?'缺测':'在案'));
    fragment.append(row);
  }
  table.replaceChildren(fragment);
}
view.addEventListener('scroll', renderWindow);

function recalculate(size) {
  const values = samples(size);
  const result = summarizeDirection(values);
  document.querySelector('#summary').textContent = JSON.stringify(result);
  current = values;
  spacer.style.height = `${values.length * ROW_HEIGHT}px`;
  view.scrollTop = 0;
  renderWindow();              // 只渲染首屏，节点数恒定，无长任务
  const text = result.unique ? `已重算 ${size} 条` : `已重算 ${size} 条（无唯一方向）`;
  report(text, {
    result: JSON.stringify(result),
    count: size,
    valid: result.count,
    visible: table.getBoundingClientRect().height,
    marks,
  });
}
button('run','重算整批',()=>recalculate(13800));
button('sample','重算小样',()=>recalculate(input.length));
button('mark','标记',()=>report(`标记 ${++marks}`,{marks}));
// 暴露纯汇总规则，便于在页面上下文直接验证跨零度、相反方向、缺测等边界。
globalThis.summarizeDirection = summarizeDirection;
report('可选小样或整批',{count:0,marks:0});
