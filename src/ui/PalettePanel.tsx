import type { Palette, Pigment } from '../domain/types';
import { rgbCss } from '../domain/color';

interface Props {
  palette: Palette;
  onToggleLock: (paletteId: string, pigmentId: string) => void;
  onStockChange: (paletteId: string, pigmentId: string, stock: number) => void;
  onFixedChange: (paletteId: string, pigmentId: string, fixedDose: number | null) => void;
}

export function PalettePanel({ palette, onToggleLock, onStockChange, onFixedChange }: Props) {
  return (
    <section className="palette-panel">
      <h2>{palette.title}</h2>

      <span className="section-label">颜料（离散剂量档 0..最大档）</span>
      <div className="pigment-grid">
        {palette.pigments.map((p) => (
          <PigmentRow
            key={p.id}
            paletteId={palette.id}
            pigment={p}
            onToggleLock={onToggleLock}
            onStockChange={onStockChange}
            onFixedChange={onFixedChange}
          />
        ))}
      </div>
    </section>
  );
}

function PigmentRow({
  paletteId,
  pigment,
  onToggleLock,
  onStockChange,
  onFixedChange,
}: {
  paletteId: string;
  pigment: Pigment;
  onToggleLock: Props['onToggleLock'];
  onStockChange: Props['onStockChange'];
  onFixedChange: Props['onFixedChange'];
}) {
  const levels = Array.from({ length: pigment.maxDose + 1 }, (_, i) => i);
  return (
    <div className={`pigment-row${pigment.locked ? ' locked' : ''}`}>
      <span className="swatch" style={{ background: rgbCss(pigment.color) }} title={rgbCss(pigment.color)} />
      <div className="pigment-name">
        {pigment.name}
        <span className="meta">
          {pigment.id} · RGB({pigment.color.r},{pigment.color.g},{pigment.color.b})
        </span>
      </div>

      <div className="pigment-controls">
        <label>固定</label>
        <select
          value={pigment.fixedDose === null ? '' : String(pigment.fixedDose)}
          disabled={pigment.locked}
          onChange={(e) =>
            onFixedChange(
              paletteId,
              pigment.id,
              e.target.value === '' ? null : Number(e.target.value),
            )
          }
        >
          <option value="">自动</option>
          {levels.map((d) => (
            <option key={d} value={d}>
              {d} 份
            </option>
          ))}
        </select>
      </div>

      <div className="pigment-controls">
        <label>库存</label>
        <input
          type="number"
          min={0}
          max={99}
          value={pigment.stock}
          disabled={pigment.locked}
          onChange={(e) => onStockChange(paletteId, pigment.id, Math.max(0, Number(e.target.value) || 0))}
        />
      </div>

      <button
        className={`btn lock-btn${pigment.locked ? ' on' : ''}`}
        onClick={() => onToggleLock(paletteId, pigment.id)}
        title={pigment.locked ? '解锁该颜料' : '临时锁定，锁定后不可参与配方'}
      >
        {pigment.locked ? '已锁定' : '锁定'}
      </button>
    </div>
  );
}
