import type { LineView } from '../engine/engine';
import { retractionPreview } from '../engine/engine';
import type { Rehearsal, Script } from '../engine/types';
import { charName, describeBlock, describeTrigger, lineLabel } from './explain';

interface Props {
  script: Script;
  rehearsal: Rehearsal;
  view: LineView;
  onSpeak: (lineId: string) => void;
  onRetract: (lineId: string) => void;
  onRemove: (lineId: string) => void;
  onRestore: (lineId: string) => void;
}

export function LineCard({
  script,
  rehearsal,
  view,
  onSpeak,
  onRetract,
  onRemove,
  onRestore,
}: Props) {
  const { line } = view;
  const char = script.characters.find((c) => c.id === line.characterId);
  const affected =
    view.grounded || view.activeCount > 0
      ? retractionPreview(script, rehearsal.events, line.id)
      : [];
  const dependents = affected.filter((id) => id !== line.id);

  const status: { text: string; cls: string } = view.removed
    ? { text: '已移除（仅回顾）', cls: 'st-removed' }
    : view.orphaned
      ? { text: '悬空·依据已失', cls: 'st-orphan' }
      : view.grounded
        ? { text: line.repeatable && view.activeCount > 1 ? `已说×${view.activeCount}` : '已完成', cls: 'st-done' }
        : view.available
          ? { text: '允许说', cls: 'st-avail' }
          : { text: '待说', cls: 'st-wait' };

  return (
    <div className={`card ${view.removed ? 'card-removed' : ''} ${view.orphaned ? 'card-orphan' : ''}`}>
      <div className="card-head">
        <span className="chip" style={{ background: char?.color ?? '#64748b' }}>
          {charName(script, line.characterId)}
        </span>
        <span className="line-id">{line.id}</span>
        {line.mandatory && <span className="badge badge-mandatory">必说</span>}
        {line.repeatable && <span className="badge">可重复</span>}
        {line.groupId && (
          <span className="badge">
            组·{script.groups.find((g) => g.id === line.groupId)?.label}
          </span>
        )}
        <span className={`status ${status.cls}`}>{status.text}</span>
      </div>

      <p className="line-text">{line.text}</p>
      <p className="trigger">触发：{describeTrigger(script, line)}</p>

      {!view.removed && view.block && view.block.kind !== 'already' && (
        <p className="reason">待说原因：{describeBlock(script, view.block)}</p>
      )}
      {view.orphaned && (
        <p className="reason warn">
          这句曾经说过，但它依赖的句子被撤下，已悬空不计完成，也不再替别人触发。
        </p>
      )}
      {dependents.length > 0 && (
        <p className="reason warn">
          撤下本句将连带悬空：{dependents.map((id) => lineLabel(script, id)).join('、')}
        </p>
      )}

      <div className="actions">
        <button
          className="btn primary"
          disabled={!view.available}
          onClick={() => onSpeak(line.id)}
        >
          说这句
        </button>
        <button
          className="btn"
          disabled={view.activeCount === 0 || view.removed}
          onClick={() => onRetract(line.id)}
        >
          撤下（改口）
        </button>
        {view.removed ? (
          <button className="btn" onClick={() => onRestore(line.id)}>
            恢复进新场次
          </button>
        ) : (
          <button className="btn ghost" onClick={() => onRemove(line.id)}>
            移除出本场
          </button>
        )}
      </div>
    </div>
  );
}
