import { useMemo, useState } from 'react';
import { analyzeDivergence } from '../engine/divergence';
import type { Rehearsal, Script } from '../engine/types';
import { lineLabel } from './explain';

interface Props {
  script: Script;
  rehearsals: Rehearsal[];
}

function evText(script: Script, e: Rehearsal['events'][number] | null): string {
  if (!e) return '（此分支到此为止）';
  return `${e.type === 'speak' ? '说' : e.type === 'retract' ? '撤' : e.type === 'remove' ? '移除' : '恢复'} ${lineLabel(script, e.lineId)}`;
}

export function DivergencePanel({ script, rehearsals }: Props) {
  const sameScript = rehearsals.filter((r) => r.scriptId === script.id);
  const [aId, setAId] = useState('');
  const [bId, setBId] = useState('');

  const a = sameScript.find((r) => r.id === aId) ?? null;
  const b = sameScript.find((r) => r.id === bId) ?? null;
  const result = useMemo(
    () => (a && b && a.id !== b.id ? analyzeDivergence(script, a, b) : null),
    [script, a, b],
  );

  return (
    <section className="panel">
      <h2>分叉对比 · 定位第一次遗漏分歧</h2>
      {sameScript.length < 2 ? (
        <p className="muted">同一剧本需要至少两条演练（可用场次回顾里的「在此分叉」生成）。</p>
      ) : (
        <>
          <div className="fork-select">
            <label>
              分支 A
              <select value={aId} onChange={(e) => setAId(e.target.value)}>
                <option value="">选择…</option>
                {sameScript.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}（{r.events.length} 步）
                  </option>
                ))}
              </select>
            </label>
            <label>
              分支 B
              <select value={bId} onChange={(e) => setBId(e.target.value)}>
                <option value="">选择…</option>
                {sameScript.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}（{r.events.length} 步）
                  </option>
                ))}
              </select>
            </label>
          </div>

          {result && (
            <div className="fork-result">
              <p>
                两条分支前 <strong>{result.forkPrefixLength}</strong> 个动作完全相同，之后分叉。
              </p>
              {result.point ? (
                <>
                  <p className="danger">
                    第一次导致遗漏分歧的动作：分叉后第 {result.point.stepFromFork} 步
                  </p>
                  <ul className="diverge">
                    <li>A：{evText(script, result.point.eventA)}</li>
                    <li>B：{evText(script, result.point.eventB)}</li>
                  </ul>
                  {result.point.onlyInA.length > 0 && (
                    <p className="reason warn">
                      此刻仅 A 遗漏：{result.point.onlyInA.map((id) => lineLabel(script, id)).join('、')}
                    </p>
                  )}
                  {result.point.onlyInB.length > 0 && (
                    <p className="reason warn">
                      此刻仅 B 遗漏：{result.point.onlyInB.map((id) => lineLabel(script, id)).join('、')}
                    </p>
                  )}
                </>
              ) : (
                <p className="ok-text">两条分支的遗漏集合始终一致，没有出现分歧。</p>
              )}
              <div className="final-compare">
                <p>A 最终遗漏：{result.finalMissingA.map((id) => lineLabel(script, id)).join('、') || '无'}</p>
                <p>B 最终遗漏：{result.finalMissingB.map((id) => lineLabel(script, id)).join('、') || '无'}</p>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
