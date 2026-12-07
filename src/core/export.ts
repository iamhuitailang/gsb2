/**
 * 导出：带编号走位稿（Markdown，人读）+ 数据包（JSON，机读）。
 * 导出前强制跑 runExportChecks；有 error 时调用方可选择中止。
 */
import { actsReferencingString, runExportChecks } from './actions.js';
import { findCrossings, stringPolyline } from './geometry.js';
import { REFERENCE_SAMPLE, type ReferenceRig } from './data.js';
import type { BoardData, ViewSide } from './types.js';

export interface ExportResult {
  markdown: string;
  json: string;
  /** 导出检查问题；hasErrors=true 时不建议分发排练稿 */
  hasErrors: boolean;
}

const SIDE_NAME: Record<ViewSide, string> = { back: '后台（提线人视角）', front: '前台（观众视角）' };

function attachmentLabel(data: BoardData, id: string): string {
  return data.attachments.find((a) => a.id === id)?.label ?? id;
}

function slotOrdinal(data: BoardData, slotId: string): number {
  const slot = data.barSlots.find((b) => b.id === slotId);
  return slot ? slot.index + 1 : -1;
}

/** 对照样例文字块：明确写出镜像关系，供排练时核对 */
function renderReference(rig: ReferenceRig): string {
  const lines: string[] = [];
  lines.push(`### 对照样例：${rig.label}`);
  lines.push('');
  lines.push('| 后台杆位（提线人左手起数） | 所接挂点（观众视角） | 前台镜像位置 |');
  lines.push('| --- | --- | --- |');
  for (const w of rig.wiring) {
    const slot = rig.slots.find((s) => s.index === w.slotIndex)!;
    const attach = rig.attachments.find((a) => a.id === w.attachmentId)!;
    const mirrorX = -slot.x;
    lines.push(
      `| 第 ${w.slotIndex + 1} 根（x=${slot.x}） | ${attach.label}（x=${attach.x}） | 镜像 x=${mirrorX}，即观众${mirrorX < 0 ? '左手' : mirrorX > 0 ? '右手' : '正中'}侧 |`,
    );
  }
  const second = rig.wiring.find((w) => w.slotIndex === 1)!;
  const secondAttach = rig.attachments.find((a) => a.id === second.attachmentId)!;
  lines.push('');
  lines.push(
    `> 核对口令：后台从左数第 2 根，前台落在观众${secondAttach.audienceSide === 'right' ? '右手' : secondAttach.audienceSide === 'left' ? '左手' : '正中'}侧「${secondAttach.label}」。两张图同一根绳编号相同，缩放/平移不改变对应关系。`,
  );
  return lines.join('\n');
}

export function buildExport(data: BoardData): ExportResult {
  const issues = runExportChecks(data);
  const hasErrors = issues.some((i) => i.level === 'error');
  const crossings = findCrossings(data);
  const md: string[] = [];

  md.push(`# 排练走位稿 —— ${data.puppetName}`);
  md.push('');
  md.push(`生成时间：${new Date().toISOString()}`);
  md.push('');
  md.push('## 0. 编号总表（台前台后通用，绳号不随视角变化）');
  md.push('');
  md.push('| 绳号 | 杆位（左起） | 挂点 | 经转向环 | 状态 |');
  md.push('| --- | --- | --- | --- | --- |');
  for (const s of [...data.strings].sort((a, b) => a.number - b.number)) {
    md.push(
      `| #${s.number} | 第 ${slotOrdinal(data, s.fromSlotId)} 位 | ${attachmentLabel(data, s.toAttachmentId)} | ${s.route.map((h) => h.ringId).join('、') || '—'} | ${s.active ? '使用中' : '**停用**'} |`,
    );
  }
  md.push('');

  md.push('## 1. 视角对应（后台 ⇄ 前台）');
  md.push('');
  md.push('- 两张图使用同一套绳号；前台为后台的纵轴镜像（x 取反）。');
  md.push('- 后台的「左」= 观众的「右」。在任一张图选中绳/挂点，另一张图同步高亮同一 id。');
  md.push('');

  md.push('## 2. 交叉与转向环（勿把交叉当成连接）');
  md.push('');
  if (crossings.length === 0) {
    md.push('- 本稿无绳间交叉。');
  } else {
    md.push('| 交叉的两根绳（仅几何相交，未连接） | 交点（后台坐标 x, y） |');
    md.push('| --- | --- |');
    for (const c of crossings) {
      const na = data.strings.find((s) => s.id === c.stringA)?.number;
      const nb = data.strings.find((s) => s.id === c.stringB)?.number;
      md.push(`| #${na} ✕ #${nb} | (${c.at.x.toFixed(1)}, ${c.at.y.toFixed(1)}) |`);
    }
  }
  const ringStrings = data.strings.filter((s) => s.route.length > 0);
  md.push('');
  if (ringStrings.length > 0) {
    md.push('转向环（绳身实体节点，环两侧是同一根绳）：');
    for (const s of ringStrings) {
      md.push(`- #${s.number} 绳依次经过：${s.route.map((h) => h.ringId).join(' → ')} → ${attachmentLabel(data, s.toAttachmentId)}`);
    }
  }
  md.push('');
  md.push('图例小样：交叉 = 一条线在交点处画跳线弧、无节点；转向环 = 绳身上画空心圆环并连续穿过。');
  md.push('');

  if (data.ghosts.length > 0) {
    md.push('## 3. 换线残影（旧挂点提示）');
    md.push('');
    for (const g of data.ghosts) {
      md.push(
        `- #${g.stringNumber}：旧挂点「${attachmentLabel(data, g.oldAttachmentId)}」→ 现挂点「${attachmentLabel(data, g.newAttachmentId)}」。${g.note}`,
      );
    }
    md.push('');
  }

  md.push(`## ${data.ghosts.length > 0 ? 4 : 3}. 各动作固定时刻线长（cm，按绳号）`);
  md.push('');
  for (const act of data.acts) {
    md.push(`### ${act.name} —— ${act.description}`);
    const ids = [...data.strings].sort((a, b) => a.number - b.number).map((s) => s.id);
    md.push('');
    md.push('| 时刻 t(s) | ' + ids.map((id) => `#${data.strings.find((s) => s.id === id)!.number}`).join(' | ') + ' |');
    md.push('| --- |' + ids.map(() => ' --- |').join(''));
    for (const kf of [...act.keyframes].sort((a, b) => a.t - b.t)) {
      md.push(`| ${kf.t} | ` + ids.map((id) => (kf.lengths[id] === undefined ? '—' : String(kf.lengths[id]))).join(' | ') + ' |');
    }
    const inactiveRefs = data.strings
      .filter((s) => !s.active && actsReferencingString(data, s.id).some((a) => a.id === act.id))
      .map((s) => `#${s.number}`);
    if (inactiveRefs.length > 0) md.push(`\n> ⚠ 该动作仍引用停用绳：${inactiveRefs.join('、')}`);
    md.push('');
  }

  md.push(`## ${data.ghosts.length > 0 ? 5 : 4}. ${renderReference(REFERENCE_SAMPLE).replace(/^###/, '').split('\n')[0]!.trim()}`);
  md.push('');
  md.push(renderReference(REFERENCE_SAMPLE).split('\n').slice(1).join('\n').trim());
  md.push('');

  if (issues.length > 0) {
    md.push('## 导出检查');
    md.push('');
    for (const i of issues) md.push(`- [${i.level === 'error' ? '错误' : '警告'}] ${i.message}`);
    md.push('');
  }

  // 附：每根绳的折线路径（后台坐标），方便舞监在纸面复算长度
  md.push('## 附：绳身路径（后台坐标，cm）');
  md.push('');
  for (const s of [...data.strings].sort((a, b) => a.number - b.number)) {
    const pts = stringPolyline(data, s).map((p) => `(${p.x},${p.y})`).join(' → ');
    md.push(`- #${s.number}${s.active ? '' : '（停用）'}：${pts}`);
  }
  md.push('');

  const json = JSON.stringify(
    {
      puppetName: data.puppetName,
      exportedAt: new Date().toISOString(),
      viewRule: 'front = mirror of back across vertical axis; string numbers are stable ids',
      sideName: SIDE_NAME,
      data,
      crossings,
      exportIssues: issues,
      referenceSample: REFERENCE_SAMPLE,
    },
    null,
    2,
  );

  return { markdown: md.join('\n'), json, hasErrors };
}
