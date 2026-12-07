import { useCallback, useEffect, useMemo, useState } from 'react';
import { deriveState, newEventId } from '../engine/engine';
import { loadRehearsals, saveRehearsals } from '../engine/storage';
import { getScript } from '../data/scripts';
import type { Rehearsal, RehearsalEvent } from '../engine/types';

export function useRehearsals() {
  const [rehearsals, setRehearsals] = useState<Rehearsal[]>(() => loadRehearsals());
  const [activeId, setActiveId] = useState<string | null>(
    () => loadRehearsals()[0]?.id ?? null,
  );

  // 每次变化都落盘：刷新后可继续（完成态与待说原因由事件流重放派生）
  useEffect(() => {
    saveRehearsals(rehearsals);
  }, [rehearsals]);

  const active = useMemo(
    () => rehearsals.find((r) => r.id === activeId) ?? null,
    [rehearsals, activeId],
  );

  const create = useCallback((scriptId: string, name: string): string => {
    const id = crypto.randomUUID();
    const r: Rehearsal = {
      id,
      scriptId,
      name,
      events: [],
      createdAt: Date.now(),
    };
    setRehearsals((prev) => [...prev, r]);
    setActiveId(id);
    return id;
  }, []);

  const loadMany = useCallback((list: Rehearsal[]) => {
    setRehearsals((prev) => {
      const ids = new Set(prev.map((r) => r.id));
      const fresh = list.map((r) =>
        ids.has(r.id) ? { ...r, id: crypto.randomUUID() } : r,
      );
      return [...prev, ...fresh];
    });
  }, []);

  const remove = useCallback((id: string) => {
    setRehearsals((prev) => prev.filter((r) => r.id !== id));
    setActiveId((cur) => (cur === id ? null : cur));
  }, []);

  const rename = useCallback((id: string, name: string) => {
    setRehearsals((prev) => prev.map((r) => (r.id === id ? { ...r, name } : r)));
  }, []);

  /** 在当前场次的某一步分叉：复制前 prefixLength 个事件，独立成新场次 */
  const fork = useCallback(
    (sourceId: string, prefixLength: number, name: string): string | null => {
      const source = rehearsals.find((r) => r.id === sourceId);
      if (!source) return null;
      const id = crypto.randomUUID();
      const copy: Rehearsal = {
        id,
        scriptId: source.scriptId,
        name,
        events: source.events.slice(0, prefixLength),
        createdAt: Date.now(),
        forkedFrom: {
          rehearsalId: source.id,
          eventIndex: prefixLength - 1,
          label: source.name,
        },
      };
      setRehearsals((prev) => [...prev, copy]);
      setActiveId(id);
      return id;
    },
    [rehearsals],
  );

  const appendEvent = useCallback(
    (rehearsalId: string, type: RehearsalEvent['type'], lineId: string) => {
      setRehearsals((prev) =>
        prev.map((r) =>
          r.id === rehearsalId
            ? { ...r, events: [...r.events, { id: newEventId(), type, lineId }] }
            : r,
        ),
      );
    },
    [],
  );

  /** 回退到第 keep 个事件（撤销最近动作），用于排演时逐步回退 */
  const rollback = useCallback((rehearsalId: string, keep: number) => {
    setRehearsals((prev) =>
      prev.map((r) =>
        r.id === rehearsalId ? { ...r, events: r.events.slice(0, keep) } : r,
      ),
    );
  }, []);

  /** 说话前做一次引擎合法性校验，只记录当前确实允许说的句子 */
  const speak = useCallback(
    (rehearsalId: string, lineId: string) => {
      const r = rehearsals.find((x) => x.id === rehearsalId);
      if (!r) return;
      const state = deriveState(getScript(r.scriptId), r.events);
      if (!state.views.get(lineId)?.available) return;
      appendEvent(rehearsalId, 'speak', lineId);
    },
    [rehearsals, appendEvent],
  );

  return {
    rehearsals,
    active,
    activeId,
    setActiveId,
    create,
    loadMany,
    remove,
    rename,
    fork,
    speak,
    appendEvent,
    rollback,
  };
}
