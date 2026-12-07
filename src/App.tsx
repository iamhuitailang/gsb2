import { useMemo } from 'react';
import { useRehearsals } from './state/useRehearsals';
import { deriveCompletion, deriveState } from './engine/engine';
import { getScript, SCRIPTS } from './data/scripts';
import { SAMPLE_REHEARSALS } from './data/sampleRehearsals';
import type { Rehearsal } from './engine/types';
import { Sidebar } from './ui/Sidebar';
import { LineCard } from './ui/LineCard';
import { CompletionPanel } from './ui/CompletionPanel';
import { EventLog } from './ui/EventLog';
import { DivergencePanel } from './ui/DivergencePanel';
import { describeBlock } from './ui/explain';

export default function App() {
  const store = useRehearsals();
  const { active } = store;

  const script = active ? getScript(active.scriptId) : null;
  const state = useMemo(
    () => (active && script ? deriveState(script, active.events) : null),
    [active, script],
  );
  const completion = useMemo(() => (state ? deriveCompletion(state) : null), [state]);

  const handleLoadSamples = () => {
    const loaded: Rehearsal[] = SAMPLE_REHEARSALS.map((s, i) => ({
      id: crypto.randomUUID(),
      scriptId: s.scriptId,
      name: s.name,
      events: s.events.map((e) => ({ ...e, id: crypto.randomUUID() })),
      createdAt: Date.now() + i,
    }));
    store.loadMany(loaded);
    if (loaded[0]) store.setActiveId(loaded[0].id);
  };

  const handleForkHere = (prefixLength: number) => {
    if (!active) return;
    store.fork(active.id, prefixLength, `${active.name} · 分叉@${prefixLength}`);
  };

  return (
    <div className="layout">
      <Sidebar
        rehearsals={store.rehearsals}
        activeId={store.activeId}
        onSelect={store.setActiveId}
        onCreate={store.create}
        onLoadSamples={handleLoadSamples}
        onDelete={store.remove}
      />

      <main className="main">
        {!active || !script || !state || !completion ? (
          <div className="empty">
            <h2>开始一次排演</h2>
            <p>
              左侧新建演练，或直接「载入固定样本」。每句台词可设置触发条件、是否可重复、可接替的同类句；
              所有现场状态都由事件流重放得到，分叉之间互不串状态。
            </p>
            <div className="script-intro">
              {SCRIPTS.map((s) => (
                <div key={s.id} className="panel">
                  <h3>{s.title}</h3>
                  <p className="muted">{s.description}</p>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            <header className="main-head">
              <h2>{active.name}</h2>
              <p className="muted">{script.description}</p>
              {active.forkedFrom && (
                <p className="reason">
                  从「{active.forkedFrom.label}」的第 {active.forkedFrom.eventIndex + 1} 步分叉而来，
                  仅复制此前事件，之后独立演进。
                </p>
              )}
            </header>

            <div className="grid">
              <div className="col-lines">
                <h3 className="section-title">台词与触发（{state.cycles.length > 0 ? `检测到 ${state.cycles.length} 处互相等待` : '无死锁'}）</h3>
                {script.lines.map((line) => (
                  <LineCard
                    key={line.id}
                    script={script}
                    rehearsal={active}
                    view={state.views.get(line.id)!}
                    onSpeak={(id) => store.speak(active.id, id)}
                    onRetract={(id) => store.appendEvent(active.id, 'retract', id)}
                    onRemove={(id) => store.appendEvent(active.id, 'remove', id)}
                    onRestore={(id) => store.appendEvent(active.id, 'restore', id)}
                  />
                ))}
              </div>

              <div className="col-side">
                <CompletionPanel script={script} completion={completion} />

                {state.cycles.length > 0 && (
                  <section className="panel cycle-panel">
                    <h2>互相等待 · 可追出的原因</h2>
                    {state.cycles.map((c, i) => (
                      <p key={i} className="reason warn">
                        {describeBlock(script, { kind: 'cycle', path: c })}
                      </p>
                    ))}
                  </section>
                )}

                <EventLog
                  script={script}
                  rehearsal={active}
                  onRollback={(keep) => store.rollback(active.id, keep)}
                  onForkHere={handleForkHere}
                />

                <DivergencePanel script={script} rehearsals={store.rehearsals} />
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
