import { useState } from 'react';
import type { Palette, RecipeCandidate, TargetResult } from '../domain/types';
import { rgbCss } from '../domain/color';
import { recipeIdentity } from '../domain/search';
import { RecipeDetail } from './RecipeDetail';

interface Props {
  palette: Palette;
  result: TargetResult;
  tolerance: number;
  /** 当前容差下相对上一基线新增的候选完整 id（targetId:identity） */
  newIds: Set<string>;
  /** 已放进对照面板的候选，key 为配方 identity */
  compareMap: Map<string, 0 | 1>;
  onAddToCompare: (paletteId: string, targetId: string, candidate: RecipeCandidate) => void;
}

function recipeSummary(palette: Palette, candidate: RecipeCandidate): string {
  const parts = palette.pigments
    .map((p) => `${p.name}×${candidate.recipe[p.id] ?? 0}`)
    .filter((_, i) => (candidate.recipe[palette.pigments[i].id] ?? 0) > 0);
  return parts.join(' + ') || '空配方';
}

export function TargetCard({ palette, result, tolerance, newIds, compareMap, onAddToCompare }: Props) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { target, candidates, distinctRatioCount, hasFeasible } = result;

  return (
    <div className="target-card">
      <div className="target-head">
        <span className="swatch large" style={{ background: rgbCss(target.color) }} />
        <div>
          <div className="name">{target.name}</div>
          <span className="rgb">
            目标 RGB({target.color.r},{target.color.g},{target.color.b}) · 容差 ≤ {tolerance}
          </span>
        </div>

        {distinctRatioCount > 1 && <span className="badge multi">多配方 · {distinctRatioCount} 种配比</span>}
        <span className={`badge ${hasFeasible ? 'ok' : 'bad'}`}>
          {hasFeasible ? '当前可配成' : candidates.length === 0 ? '容差内无解' : '有候选但缺料'}
        </span>
        <span className="badge spacer">候选 {candidates.length} 份</span>
      </div>

      {candidates.length === 0 ? (
        <div className="empty-note">
          在当前容差与颜料约束下没有任何配方落入范围 —— 可尝试放宽容差，或解锁/补充颜料。
        </div>
      ) : (
        <div className="recipe-list">
          {candidates.map((c) => {
            const identity = recipeIdentity(c);
            const key = identity;
            const isOpen = openKey === key;
            const isNew = newIds.has(target.id + ':' + identity);
            const compareSlot = compareMap.get(identity) ?? null;
            return (
              <div className="recipe-row" key={key}>
                <button
                  className={`recipe-summary${c.feasible ? '' : ' infeasible'}`}
                  onClick={() => setOpenKey(isOpen ? null : key)}
                >
                  <span className="chevron">{isOpen ? '▼' : '▶'}</span>
                  <span className="desc">
                    {recipeSummary(palette, c)}
                    {isNew && <span className="badge new" style={{ marginLeft: 8 }}>新增</span>}
                  </span>
                  {!c.feasible && <span className="badge bad">缺料</span>}
                  <span className="dist">ΔE {c.distance.toFixed(2)}</span>
                </button>

                {isOpen && (
                  <RecipeDetail
                    palette={palette}
                    candidate={c}
                    targetId={target.id}
                    compareSlot={compareSlot}
                    onAddToCompare={onAddToCompare}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
