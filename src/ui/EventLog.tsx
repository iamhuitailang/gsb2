import type { Rehearsal, RehearsalEvent, Script } from '../engine/types';
import { charName, lineLabel } from './explain';

interface Props {
  script: Script;
  rehearsal: Rehearsal;
  onRollback: (keep: number) => void;
  onForkHere: (prefixLength: number) => void;
}

const EVENT_TEXT: Record<RehearsalEvent['type'], string> = {
  speak: '说出',
  retract: '撤下',
  remove: '移出本场',
  restore: '恢复进场',
};

export function EventLog({ script, rehearsal, onRollback, onForkHere }: Props) {
  return (
    <section className="panel">
      <h2>场次回顾（事件流 · 唯一事实来源）</h2>
      {rehearsal.events.length === 0 ? (
        <p className="muted">还没有动作。左侧点「说这句」开始排演。</p>
      ) : (
        <ol className="event-log">
          {rehearsal.events.map((e, i) => {
            const line = script.lines.find((l) => l.id === e.lineId);
            return (
              <li key={e.id} className={`ev ev-${e.type}`}>
                <span className="ev-index">#{i + 1}</span>
                <span className="ev-type">{EVENT_TEXT[e.type]}</span>
                <span className="ev-line">
                  {line ? `[${charName(script, line.characterId)}] ` : ''}
                  {lineLabel(script, e.lineId)}
                </span>
                <span className="ev-actions">
                  <button
                    className="btn mini"
                    title="从这一步之后另开一条分叉"
                    onClick={() => onForkHere(i + 1)}
                  >
                    在此分叉
                  </button>
                  <button
                    className="btn mini ghost"
                    title="回退到本动作之前"
                    onClick={() => onRollback(i)}
                  >
                    回退到此
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
