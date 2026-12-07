import { describe, expect, it } from 'vitest';
import {
  canSpeak,
  deriveCompletion,
  deriveState,
  retractionPreview,
} from './engine';
import { analyzeDivergence } from './divergence';
import { SCRIPTS } from '../data/scripts';
import type { Rehearsal, RehearsalEvent, Script, ScriptLine } from './types';

const main = SCRIPTS.find((s) => s.id === 'main')!;
const trap = SCRIPTS.find((s) => s.id === 'trap')!;

let seq = 0;
const ev = (type: RehearsalEvent['type'], lineId: string): RehearsalEvent => ({
  id: `e${seq++}`,
  type,
  lineId,
});

function makeScript(lines: ScriptLine[]): Script {
  return {
    id: 'x',
    title: 'x',
    description: '',
    characters: [],
    groups: [],
    lines,
  };
}

function rehearsal(events: RehearsalEvent[], scriptId = 'main'): Rehearsal {
  return {
    id: crypto.randomUUID(),
    scriptId,
    name: 'r',
    events,
    createdAt: 0,
  };
}

describe('触发与可抢先（需求1）', () => {
  it('开场句一开始就允许说，等待句未满足时不可说', () => {
    const s = deriveState(main, []);
    expect(canSpeak(s, 'L1')).toBe(true); // start
    expect(canSpeak(s, 'L2')).toBe(true); // start 可抢先
    expect(canSpeak(s, 'L9')).toBe(true); // start
    expect(canSpeak(s, 'L3')).toBe(false); // after L1
    expect(s.views.get('L3')!.block).toMatchObject({ kind: 'waiting-all' });
  });

  it('说完前置就放开下一句；不可重复句说后变 already', () => {
    const s = deriveState(main, [ev('speak', 'L1')]);
    expect(canSpeak(s, 'L3')).toBe(true);
    expect(s.views.get('L1')!.block).toMatchObject({ kind: 'already' });
    expect(canSpeak(s, 'L1')).toBe(false);
  });

  it('可重复句说过后仍可再说', () => {
    const s = deriveState(main, [
      ev('speak', 'L1'),
      ev('speak', 'L3'),
      ev('speak', 'L5'),
    ]);
    expect(s.views.get('L5')!.available).toBe(true); // repeatable
  });
});

describe('同类句接替（需求1 group）', () => {
  it('同组任一句被有效说出即满足 group 触发', () => {
    const script = makeScript([
      {
        id: 'A',
        characterId: '',
        text: 'a',
        trigger: { kind: 'start' },
        mandatory: false,
        repeatable: false,
        groupId: 'g',
      },
      {
        id: 'B',
        characterId: '',
        text: 'b',
        trigger: { kind: 'start' },
        mandatory: false,
        repeatable: false,
        groupId: 'g',
      },
      {
        id: 'C',
        characterId: '',
        text: 'c',
        trigger: { kind: 'group', groupId: 'g' },
        mandatory: false,
        repeatable: false,
      },
    ]);
    expect(canSpeak(deriveState(script, []), 'C')).toBe(false);
    expect(canSpeak(deriveState(script, [ev('speak', 'B')]), 'C')).toBe(true);
  });
});

describe('撤下改口与连带悬空（需求2）', () => {
  it('撤下前置会逐级让依赖它的后续失去依据', () => {
    const events = [ev('speak', 'L1'), ev('speak', 'L3'), ev('speak', 'L4')];
    const affected = retractionPreview(main, events, 'L1');
    expect(affected).toEqual(['L1', 'L3', 'L4']);
  });

  it('悬空句不计完成，也不再替别人触发；重新补说后恢复', () => {
    const events = [
      ev('speak', 'L1'),
      ev('speak', 'L3'),
      ev('speak', 'L4'),
      ev('retract', 'L1'),
    ];
    const s = deriveState(main, events);
    expect(s.views.get('L3')!.orphaned).toBe(true);
    expect(s.views.get('L4')!.orphaned).toBe(true);
    expect(s.views.get('L4')!.grounded).toBe(false);

    const healed = deriveState(main, [...events, ev('speak', 'L1')]);
    expect(healed.views.get('L4')!.grounded).toBe(true);
  });
});

describe('互相等待的环（需求4）', () => {
  it('L7 与 L8 互相等待，给出可从现状追出的环', () => {
    const s = deriveState(main, []);
    expect(canSpeak(s, 'L7')).toBe(false);
    expect(canSpeak(s, 'L8')).toBe(false);
    const block7 = s.views.get('L7')!.block!;
    expect(block7.kind).toBe('cycle');
    expect(new Set(block7.kind === 'cycle' ? block7.path : [])).toEqual(
      new Set(['L7', 'L8']),
    );
    expect(s.cycles.length).toBeGreaterThan(0);
  });

  it('用开场的 L9 打破僵局后，L10 被放开', () => {
    const s = deriveState(main, [ev('speak', 'L9')]);
    expect(canSpeak(s, 'L10')).toBe(true); // anyOf L7/L9
  });
});

describe('分叉隔离与首次分歧（需求3）', () => {
  it('两条分支独立派生，定位第一次遗漏分歧，状态不串', () => {
    const shared = [ev('speak', 'L1'), ev('speak', 'L3')];
    const a = rehearsal([...shared, ev('speak', 'L4')]);
    const b = rehearsal([...shared, ev('retract', 'L3')]);

    const r = analyzeDivergence(main, a, b);
    expect(r.forkPrefixLength).toBe(2);
    expect(r.point).not.toBeNull();
    // B 撤了 L3，L4 失去依据成为 B 独有的遗漏
    expect(r.point!.onlyInB).toContain('L4');
    // A 仍保持完成，串状态的错误实现会让 A 也漏 L4
    const stateA = deriveState(main, a.events);
    expect(stateA.views.get('L4')!.grounded).toBe(true);
  });
});

describe('移除台词（需求4）', () => {
  it('移除的必说句进 removedMandatory，不参加新场次但留在回顾', () => {
    const events = [ev('speak', 'L1'), ev('remove', 'L3')];
    const s = deriveState(main, events);
    const v = s.views.get('L3')!;
    expect(v.removed).toBe(true);
    expect(v.available).toBe(false);
    const c = deriveCompletion(s);
    expect(c.removedMandatory).toContain('L3');
    expect(c.missing.map((m) => m.lineId)).not.toContain('L3');
  });

  it('恢复移除句后重新参与触发判断', () => {
    const s = deriveState(main, [ev('speak', 'L1'), ev('remove', 'L3'), ev('restore', 'L3')]);
    expect(s.views.get('L3')!.removed).toBe(false);
    expect(canSpeak(s, 'L3')).toBe(true);
  });
});

describe('固定例子：三句看似读完却漏必说（需求5）', () => {
  it('三句都念过、撤下末句改口后，恰好漏这一条必说', () => {
    // 正常念完三句：全部完成
    const full = deriveState(trap, [
      ev('speak', 'T1'),
      ev('speak', 'T2'),
      ev('speak', 'T3'),
    ]);
    expect(deriveCompletion(full).allDone).toBe(true);

    // 固定例子：三句都念过（回顾里都在），T3 被撤下改口却没重说
    const sample = deriveState(trap, [
      ev('speak', 'T1'),
      ev('speak', 'T2'),
      ev('speak', 'T3'),
      ev('retract', 'T3'),
    ]);
    const c = deriveCompletion(sample);
    expect(c.allDone).toBe(false);
    expect(c.done.sort()).toEqual(['T1', 'T2']);
    expect(c.missing.map((m) => m.lineId)).toEqual(['T3']);
    // T3 仍留在场次回顾里（曾经说过），只是不再算完成
    expect(sample.views.get('T3')!.everSpoken).toBe(true);
    expect(sample.views.get('T3')!.grounded).toBe(false);
    // 待说原因可从现状追出：等 T2 重新触发（T2 仍有效，所以现在可直接补说）
    expect(canSpeak(sample, 'T3')).toBe(true);
  });
});

describe('持久化结构（需求5）', () => {
  it('演练可序列化为 JSON 并还原，完成态与待说原因一致', () => {
    const events = [ev('speak', 'L1'), ev('speak', 'L3')];
    const r = rehearsal(events);
    const json = JSON.stringify(r);
    const back: Rehearsal = JSON.parse(json);
    const before = deriveCompletion(deriveState(main, r.events));
    const after = deriveCompletion(deriveState(main, back.events));
    expect(after).toEqual(before);
    expect(after.missing.map((m) => ({ id: m.lineId, reason: m.reason.kind }))).toEqual(
      before.missing.map((m) => ({ id: m.lineId, reason: m.reason.kind })),
    );
  });
});
