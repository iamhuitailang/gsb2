import type { Palette, RecipeCandidate } from '../domain/types';
import { rgbCss } from '../domain/color';

interface Props {
  palette: Palette;
  targetId: string;
  candidate: RecipeCandidate;
  onAddToCompare: (paletteId: string, targetId: string, candidate: RecipeCandidate) => void;
  compareSlot: 0 | 1 | null;
}

function signed(v: number, digits = 1): string {
  return (v >= 0 ? '+' : '') + v.toFixed(digits);
}

export function RecipeDetail({ palette, targetId, candidate, onAddToCompare, compareSlot }: Props) {
  const { recipe, mixed, channelDelta, totalDose, shortfalls } = candidate;

  return (
    <div className="recipe-detail">
      <table className="detail-table">
        <thead>
          <tr>
            <th>颜料</th>
            <th>本配方用量</th>
            <th>可用库存</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {palette.pigments.map((p) => {
            const needed = recipe[p.id] ?? 0;
            const available = p.locked ? 0 : p.stock;
            const over = needed > available;
            return (
              <tr key={p.id}>
                <td>
                  <span className="swatch small" style={{ background: rgbCss(p.color) }} /> {p.name}
                  {p.locked && '（锁定中）'}
                  {p.fixedDose !== null && `（固定 ${p.fixedDose}）`}
                </td>
                <td className={over ? 'over' : ''}>{needed} 份</td>
                <td>{available} 份</td>
                <td className={over ? 'over' : ''}>
                  {over
                    ? `缺 ${needed - available} 份${p.locked ? '（颜料锁定）' : ''}`
                    : needed === 0
                      ? '未使用'
                      : '足量'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="delta-line">
        <span>
          混出色 <span className="swatch small" style={{ background: rgbCss(mixed, 1) }} />
          {' '}
          RGB({mixed.r.toFixed(1)}, {mixed.g.toFixed(1)}, {mixed.b.toFixed(1)})
        </span>
        <span>总剂量 {totalDose} 份</span>
        <span>
          通道差 ΔR {signed(channelDelta.r)} / ΔG {signed(channelDelta.g)} / ΔB {signed(channelDelta.b)}
        </span>
        <span>总色差 ΔE = {candidate.distance.toFixed(2)}</span>
      </div>

      <div className="detail-actions">
        <button className="btn primary" onClick={() => onAddToCompare(palette.id, targetId, candidate)}>
          {compareSlot !== null ? `已在对照槽 ${compareSlot + 1}（点击更换）` : '放入对照面板'}
        </button>
        {Object.keys(shortfalls).length > 0 && (
          <span className="badge bad">当前库存配不成，仅作候选展示</span>
        )}
      </div>
    </div>
  );
}
