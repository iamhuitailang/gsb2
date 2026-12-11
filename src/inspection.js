import { button, node, stage } from './ui.js';

const area = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(area);
// 修订校准依据是对照时才需要的资料：模块请求只在首次点击入口时发起，冷开零请求。
let notesPromise = null;
let guides = null;
const context = { group: '', revision: '', primary: null, secondary: null };

// 由当前瓦块的读取结果回灌，保证面板标注的就是屏幕上正在对照的那条记录。
export function syncCalibrationContext(patch) {
  Object.assign(context, patch);
  area.dataset.group = context.group || '';
  if (guides) drawPanel();
}

function contextLine() {
  if (!context.group) return '尚未读取当前瓦块记录；以下为修订校准记录目录，可按编号核对。';
  const values = [];
  if (context.primary != null) values.push(`正栏角阶 ${context.primary}`);
  if (context.secondary != null) values.push(`附栏说明 ${context.secondary}`);
  return `当前对照：${context.group} 瓦 · R${context.revision}${values.length ? ' · ' + values.join(' / ') : ''}，请按校准记录编号核对对应条目。`;
}

function drawPanel() {
  const list = node('ol');
  for (const note of guides.slice(0, 7)) {
    list.append(node('li', {}, note.label + ' · ' + note.figure));
  }
  area.replaceChildren(node('h2', {}, '修订校准依据'), node('p', { id: 'inspection-context' }, contextLine()), list);
}

button('inspection', '修订校准依据', async () => {
  if (!notesPromise) notesPromise = import('/reference/inspection-notes.mjs');
  const module = await notesPromise;
  guides = module.guides;
  drawPanel();
  area.hidden = false;
});
