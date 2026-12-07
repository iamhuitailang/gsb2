import type { Completion } from '../engine/engine';
import type { Script } from '../engine/types';
import { describeBlock, lineLabel } from './explain';

interface Props {
  script: Script;
  completion: Completion;
}

export function CompletionPanel({ script, completion }: Props) {
  return (
    <section className="panel">
      <h2>
        完成态
        <span className={completion.allDone ? 'ok' : 'danger'}>
          {completion.done.length}/{completion.mandatoryLive} 必说完成
        </span>
      </h2>

      {completion.allDone ? (
        <p className="ok-text">在场的必说提示全部完成。</p>
      ) : (
        <ul className="missing-list">
          {completion.missing.map((m) => (
            <li key={m.lineId}>
              <strong>遗漏 {lineLabel(script, m.lineId)}</strong>
              <span className="reason">{describeBlock(script, m.reason)}</span>
            </li>
          ))}
        </ul>
      )}

      {completion.removedMandatory.length > 0 && (
        <p className="reason warn">
          另有必说句已移出本场（不参与统计，仍在回顾）：
          {completion.removedMandatory.map((id) => lineLabel(script, id)).join('、')}
        </p>
      )}
    </section>
  );
}
