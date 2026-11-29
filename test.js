/* Node 验证脚本: 用含内部脚注与交叉引用的样例, 验证外发版导出。
 * 运行: node test.js
 */
'use strict';

const { buildSampleDoc } = require('./sample-doc.js');
const Core = require('./core.js');

let failures = 0;
function check(name, cond, detail) {
  const ok = !!cond;
  console.log((ok ? '✓' : '✗') + ' ' + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures++;
}

/* ---- 场景: 默认样例含 2 处悬空引用 (公开段落引用内部脚注 fn-1b、内部章节 sec-4) ---- */
{
  const doc = buildSampleDoc();
  const ext = Core.buildExternal(doc, {});
  check('样例检出公开段落对内部脚注的引用', ext.warnings.some(w => w.targetId === 'fn-1b'));
  check('样例检出公开段落对内部章节的引用', ext.warnings.some(w => w.targetId === 'sec-4'));
  check('警告包含引用位置 (所在段落)', ext.warnings.every(w => w.blockId));
}

/* ---- 处理引用: fn-1b 改为公开指向, sec-4 的引用从外发版移除 ---- */
const doc = buildSampleDoc();
let ext = Core.buildExternal(doc, {});
const wFn = ext.warnings.find(w => w.targetId === 'fn-1b');
const wSec = ext.warnings.find(w => w.targetId === 'sec-4');
Core.findFootnote(doc, 'fn-1b').scope = 'public';           // 改为公开指向
const decisions = { [wSec.refKey]: 'remove' };               // 从外发版移除
ext = Core.buildExternal(doc, decisions);
check('处理后无未处理引用', ext.warnings.length === 0);

/* ---- 章节编号连续 (内部章节 sec-4 被剔除后, sec-5 应重编号为 4) ---- */
const topNums = ext.sections.filter(s => s.number && !s.number.includes('.')).map(s => s.number);
check('顶层章节编号连续', topNums.join(',') === '1,2,3,4', topNums.join(','));
const subNums = ext.sections.filter(s => s.number && s.number.split('.').length === 2).map(s => s.number);
check('子章节编号连续', subNums.join(',') === '2.1,2.2', subNums.join(','));

/* ---- 导出与重新打开 ---- */
const html = Core.generateExport(doc, decisions, '2026-11-30T00:00:00.000Z');
const payload = Core.parseExport(html);
check('导出的外发版可重新打开', !!payload);
check('重新打开后标题正确', payload && payload.title === doc.title);

/* ---- 内部内容零泄漏: 搜索/复制只能得到外发内容 ---- */
const scopes = Core.resolveScopes(doc);
let leaked = [];
Core.walkSections(doc, sec => {
  (sec.blocks || []).forEach(b => {
    if (scopes.get(b.id) === 'internal' && html.includes(b.text.slice(0, 20))) leaked.push(b.id);
  });
  (sec.footnotes || []).forEach(f => {
    if (scopes.get(f.id) === 'internal' && html.includes(f.text.slice(0, 20))) leaked.push(f.id);
  });
  if (sec.id !== doc.id && scopes.get(sec.id) === 'internal' && html.includes(sec.title + '</h')) leaked.push(sec.id);
});
check('内部段落/旁注/脚注/章节标题零泄漏', leaked.length === 0, leaked.join(','));

/* ---- 公开内容完整保留 ---- */
let missing = [];
Core.walkSections(doc, sec => {
  (sec.blocks || []).forEach(b => {
    if (scopes.get(b.id) === 'public') {
      // 取引用标记之前的一段纯文本核对
      const plain = b.text.split('[[')[0].trim().slice(0, 15);
      if (plain && !html.includes(plain)) missing.push(b.id);
    }
  });
});
check('公开段落全部出现在外发版', missing.length === 0, missing.join(','));

/* ---- 脚注: fn-1b 转公开后连续重编号, 内部脚注 fn-4a 不出现 ---- */
check('外发版脚注连续编号', payload.footnotes.map(f => f.num).join(',') ===
  Array.from({ length: payload.footnotes.length }, (_, i) => i + 1).join(','));
check('内部脚注 fn-4a 不在外发版', !html.includes('串口恢复流程'));
check('转公开的 fn-1b 在外发版', html.includes('质量报告 Q-118'));

/* ---- 章节整体切换: 预览随动/固定项, 撤销恢复上一份有效范围 ---- */
{
  const d2 = buildSampleDoc();
  const pv = Core.previewSectionScope(d2, 'sec-2', 'internal');
  check('预览列出随动子段', pv.affected.some(a => a.id === 'p-2-1-1'));
  check('预览列出已有单独设置的子段', pv.pinned.some(p => p.id === 'p-2-2-2'));

  // 应用批量切换
  const sec2 = Core.findSection(d2, 'sec-2');
  const prevScope = sec2.scope;
  sec2.scope = 'internal';
  let s = Core.resolveScopes(d2);
  check('批量切换后子段随动为内部', s.get('p-2-1-1') === 'internal');
  check('已有单独设置的子段不受影响', s.get('p-2-2-2') === 'internal' && d2.children
    .find(c => c.id === 'sec-2').children.find(c => c.id === 'sec-2-2')
    .blocks.find(b => b.id === 'p-2-2-2').scope === 'internal');

  // 撤销批量改动 → 恢复上一份有效范围
  sec2.scope = prevScope;
  s = Core.resolveScopes(d2);
  check('撤销后恢复上一份有效公开范围', s.get('p-2-1-1') === 'public' && s.get('sec-2-1') === 'public');
}

/* ---- 冻结后编辑内部稿, 可比较差异 ---- */
{
  const d3 = buildSampleDoc();
  const frozen = Core.buildExternal(d3, {}).lines;
  Core.findSection(d3, 'sec-4').scope = 'public'; // 内部章节改为公开
  const now = Core.buildExternal(d3, {}).lines;
  const diff = Core.diffLines(frozen, now);
  check('冻结后可检出外发版差异', diff.some(d => d.type === 'add' && d.text.includes('维护')));
}

console.log(failures === 0 ? '\n全部验证通过' : '\n' + failures + ' 项失败');
process.exit(failures === 0 ? 0 : 1);
