import type { Action, RopeEnd } from './types.js';

/**
 * 记号文法（写在面板和演示里的那串记号）：
 *   拿起   P<绳>.<端>            例：PR1.A
 *   过孔   →<杆>-<环>·<绳>.<端>  例：→P1-3·R1.A   （只穿过，不占锁紧位）
 *   系紧   ⬢<杆>-<环>·<绳>.<端>  例：⬢P2-3·R1.A   （占用该环唯一锁紧位）
 *   放松   ◯<杆>-<环>·<绳>       例：◯P2-3·R1     （让出锁紧位，路径保留）
 * 动作前/后系点关系由引擎快照另外呈现，记号本身只描述动作。
 */
export function notationOf(action: Action): string {
  const rope = action.ropeId;
  const end = action.end ? `.${action.end}` : '';
  const target =
    action.poleId !== undefined && action.ringNo !== undefined
      ? `${action.poleId}-${action.ringNo}`
      : '';
  switch (action.type) {
    case 'pickup':
      return `P${rope}${end}`;
    case 'pass':
      return `→${target}·${rope}${end}`;
    case 'tie':
      return `⬢${target}·${rope}${end}`;
    case 'loosen':
      return `◯${target}·${rope}`;
  }
}

export function describeAction(action: Action): string {
  const target =
    action.poleId !== undefined && action.ringNo !== undefined
      ? `${action.poleId} 杆第 ${action.ringNo} 环`
      : '';
  const who = `${action.ropeId}${action.end ? ` 的 ${action.end} 端` : ''}`;
  switch (action.type) {
    case 'pickup':
      return `拿起 ${who}`;
    case 'pass':
      return `${who} 穿过 ${target}（借道，不占锁紧位）`;
    case 'tie':
      return `${who} 在 ${target} 系紧（占用锁紧位）`;
    case 'loosen':
      return `在 ${target} 放松 ${action.ropeId}（让出锁紧位）`;
  }
}

export function endLabel(end: RopeEnd): string {
  return end === 'A' ? 'A 端（头端）' : 'B 端（尾端）';
}
