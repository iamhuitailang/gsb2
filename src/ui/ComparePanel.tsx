import type { Palette, RecipeCandidate } from '../domain/types';
import { colorDistance, rgbCss } from '../domain/color';

export interface CompareEntry {
  palette: Palette;
  targetId: string;
  targetName: string;
  candidate: RecipeCandidate;
}

interface Props {
  slots: (CompareEntry | null)[];
  onClear: (slot: 0 | 1) => void;
}

export function ComparePanel({ slots, onClear }: Props) {
  const [a, b] = slots;
  const both = a !== null && b !== null;
  const mixedDistance = both ? colorDistance(a.candidate.mixed, b.candidate.mixed) : null;

  return (
    <section className="compare-panel">
      <h2>配方数值对照</h2>
      <div className="compare-slots">
        {slots.map((entry, i) => (
          <div className="compare-slot" key={i}>
            <h3>对照槽 {i + 1}</h3>
            {entry === null ? (
              <div className="compare-empty">在任意目标下展开一份配方，点「放入对照面板」。</div>
            ) : (
              <SlotBody entry={entry} onClear={() => onClear(i as 0 | 1)} />
            )}
          </div>
        ))}
      </div>

      {both && (
        <div className="compare-metrics">
          <span>
            两混出色之间 ΔE = <strong>{mixedDistance!.toFixed(2)}</strong>
          </span>
          <span>
            目标色差差：{a.candidate.distance.toFixed(2)} vs {b.candidate.distance.toFixed(2)}（相差{' '}
            {Math.abs(a.candidate.distance - b.candidate.distance).toFixed(2)}）
          </span>
          <span>
            总剂量：{a.candidate.totalDose} 份 vs {b.candidate.totalDose} 份
          </span>
          <span>
            可行性：
            {a.candidate.feasible ? '甲可配成' : '甲缺料'} · {b.candidate.feasible ? '乙可配成' : '乙缺料'}
          </span>
        </div>
      )}
    </section>
  );
}

function SlotBody({ entry, onClear }: { entry: CompareEntry; onClear: () => void }) {
  const { palette, targetName, candidate } = entry;
  return (
    <div>
      <div className="delta-line" style={{ marginBottom: 8 }}>
        <span>
          <span className="swatch small" style={{ background: rgbCss(candidate.mixed, 1) }} />
          <strong>{palette.title}</strong> · {targetName}
        </span>
        <button className="btn" onClick={onClear}>
          移出
        </button>
      </div>
      <table className="detail-table">
        <tbody>
          {palette.pigments.map((p) => (
            <tr key={p.id}>
              <td>
                <span className="swatch small" style={{ background: rgbCss(p.color) }} /> {p.name}
              </td>
              <td>{candidate.recipe[p.id] ?? 0} 份</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="delta-line" style={{ marginTop: 8 }}>
        <span>
          RGB({candidate.mixed.r.toFixed(1)}, {candidate.mixed.g.toFixed(1)}, {candidate.mixed.b.toFixed(1)})
        </span>
        <span>
          ΔR {candidate.channelDelta.r.toFixed(1)} / ΔG {candidate.channelDelta.g.toFixed(1)} / ΔB{' '}
          {candidate.channelDelta.b.toFixed(1)}
        </span>
        <span>ΔE {candidate.distance.toFixed(2)}</span>
      </div>
    </div>
  );
}
