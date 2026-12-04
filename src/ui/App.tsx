import { useEffect, useMemo, useRef, useState } from 'react';
import { PALETTE_A, PALETTE_B } from '../domain/seed';
import { searchAllTargets, diffNewCandidates, recipeIdentity } from '../domain/search';
import type { Palette, RecipeCandidate, TargetResult } from '../domain/types';
import { PalettePanel } from './PalettePanel';
import { TargetCard } from './TargetCard';
import { ComparePanel, type CompareEntry } from './ComparePanel';

const DEFAULT_TOLERANCE = 24;

/** 深拷贝种子数据，保证重置时回到初始情形 */
function clonePalettes(): Palette[] {
  return structuredClone([PALETTE_A, PALETTE_B]);
}

export function App() {
  const [palettes, setPalettes] = useState<Palette[]>(clonePalettes);
  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE);
  const [compareSlots, setCompareSlots] = useState<(CompareEntry | null)[]>([null, null]);
  /** 每次全部重置时递增，用于强制重挂载卡片、收起所有展开态 */
  const [resetKey, setResetKey] = useState(0);

  /**
   * 候选结果全部由当前颜料状态 + 容差派生（useMemo），
   * 不写入任何 state —— 锁定/改库存后选择框天然不可能残留旧候选。
   */
  const resultsByPalette = useMemo(
    () => palettes.map((p) => searchAllTargets(p, tolerance)),
    [palettes, tolerance],
  );

  // 上一次结果基线，仅用于"放宽容差后新增了哪些"的高亮
  const baselineRef = useRef<{ tolerance: number; results: TargetResult[][] }>({
    tolerance: DEFAULT_TOLERANCE,
    results: resultsByPalette,
  });
  const [newIdsByPalette, setNewIdsByPalette] = useState<Set<string>[]>([new Set(), new Set()]);
  const toleranceRef = useRef(DEFAULT_TOLERANCE);

  useEffect(() => {
    const prev = baselineRef.current;
    if (tolerance > toleranceRef.current) {
      // 只有主动放宽容差才计算"新增"
      setNewIdsByPalette(
        resultsByPalette.map((results, i) => diffNewCandidates(prev.results[i] ?? null, results)),
      );
    } else {
      // 收窄容差、锁定、改库存等操作不打新增标记
      setNewIdsByPalette(resultsByPalette.map(() => new Set<string>()));
    }
    baselineRef.current = { tolerance, results: resultsByPalette };
    toleranceRef.current = tolerance;
  }, [resultsByPalette, tolerance]);

  // ---- 颜料状态编辑 ----
  const mutatePigment = (
    paletteId: string,
    pigmentId: string,
    fn: (p: Palette['pigments'][number]) => Palette['pigments'][number],
  ) => {
    setPalettes((prev) =>
      prev.map((palette) =>
        palette.id !== paletteId
          ? palette
          : {
              ...palette,
              pigments: palette.pigments.map((p) => (p.id === pigmentId ? fn(p) : p)),
            },
      ),
    );
  };

  const toggleLock = (paletteId: string, pigmentId: string) =>
    mutatePigment(paletteId, pigmentId, (p) => ({ ...p, locked: !p.locked }));

  const changeStock = (paletteId: string, pigmentId: string, stock: number) =>
    mutatePigment(paletteId, pigmentId, (p) => ({ ...p, stock }));

  const changeFixed = (paletteId: string, pigmentId: string, fixedDose: number | null) =>
    mutatePigment(paletteId, pigmentId, (p) => ({ ...p, fixedDose }));

  // ---- 对照面板 ----
  const addToCompare = (paletteId: string, targetId: string, candidate: RecipeCandidate) => {
    const palette = palettes.find((p) => p.id === paletteId)!;
    const target = palette.targets.find((t) => t.id === targetId)!;
    const entry: CompareEntry = { palette, targetId, targetName: target.name, candidate };
    setCompareSlots(([a, b]) => {
      // 同一配方已在槽内则轮换，否则优先填空槽、再覆盖槽 1
      const same = (e: CompareEntry | null) =>
        e !== null &&
        e.palette.id === paletteId &&
        recipeIdentity(e.candidate) === recipeIdentity(candidate);
      if (same(a)) return [entry, b];
      if (same(b)) return [a, entry];
      if (a === null) return [entry, b];
      return [a, entry];
    });
  };

  const clearSlot = (slot: 0 | 1) =>
    setCompareSlots((slots) => slots.map((e, i) => (i === slot ? null : e)));

  const compareMap = useMemo(() => {
    const m = new Map<string, 0 | 1>();
    compareSlots.forEach((entry, i) => {
      if (entry) m.set(recipeIdentity(entry.candidate), i as 0 | 1);
    });
    return m;
  }, [compareSlots]);

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>颜料配方上下限对照台</h1>
          <div className="subtitle">
            加权平均混色：等比拆分剂量颜色不变，但配比已变 —— 容差、库存与锁定共同决定哪些配方当前真能配成
          </div>
        </div>
        <div className="tolerance-control">
          <div className="row">
            <span>容差 ΔE</span>
            <input
              type="range"
              min={0}
              max={300}
              value={tolerance}
              onChange={(e) => setTolerance(Number(e.target.value))}
            />
            <span className="tolerance-value">{tolerance}</span>
            <button
              className="btn"
              onClick={() => {
                setPalettes(clonePalettes());
                setTolerance(DEFAULT_TOLERANCE);
                setCompareSlots([null, null]);
                setResetKey((k) => k + 1);
              }}
            >
              全部重置
            </button>
          </div>
          <div className="legend" style={{ marginTop: 6 }}>
            <span className="badge multi">多配方</span> 容差内存在多种不同配比
            <span className="badge new">新增</span> 放宽容差后新落入范围
            <span className="badge bad">缺料</span> 颜色达标但库存/锁定不满足
          </div>
        </div>
      </header>

      <div className="palettes">
        {palettes.map((palette, i) => (
          <div key={palette.id} className="palette-column">
            <PalettePanel
              palette={palette}
              onToggleLock={toggleLock}
              onStockChange={changeStock}
              onFixedChange={changeFixed}
            />
            <div className="targets">
              {resultsByPalette[i].map((result) => (
                <TargetCard
                  key={`${resetKey}-${result.target.id}`}
                  palette={palette}
                  result={result}
                  tolerance={tolerance}
                  newIds={newIdsByPalette[i]}
                  compareMap={compareMap}
                  onAddToCompare={addToCompare}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <ComparePanel slots={compareSlots} onClear={clearSlot} />
    </div>
  );
}
