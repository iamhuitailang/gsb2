// 可一键载入的固定样本。
// 关键样本「三句看似读完却漏一条必说」：三句都念过（回顾里都在），
// 但最后一句被临时撤下改口、没再重说，散场时恰好漏这一条必说提示。

import type { RehearsalEvent } from '../engine/types';

let n = 0;
const ev = (type: RehearsalEvent['type'], lineId: string): RehearsalEvent => ({
  id: `sample-${n++}`,
  type,
  lineId,
});

export interface SampleRehearsal {
  /** 载入到哪个剧本 */
  scriptId: string;
  name: string;
  note: string;
  events: RehearsalEvent[];
}

export const SAMPLE_REHEARSALS: SampleRehearsal[] = [
  {
    scriptId: 'trap',
    name: '固定例子：三句读完却漏一条',
    note: 'T1→T2→T3 都念过，随后撤下 T3 想改口却没重说。回顾里三句都在，但 T3 这条必说未完成。',
    events: [
      ev('speak', 'T1'),
      ev('speak', 'T2'),
      ev('speak', 'T3'),
      ev('retract', 'T3'),
    ],
  },
  {
    scriptId: 'main',
    name: '主剧本：撤开场白引发连锁悬空',
    note: 'L1→L3→L4 依次说完后撤掉 L1，依赖它的 L3、L4 连环悬空，可在此基础上分叉两种补救。',
    events: [
      ev('speak', 'L1'),
      ev('speak', 'L3'),
      ev('speak', 'L4'),
      ev('retract', 'L1'),
    ],
  },
];
