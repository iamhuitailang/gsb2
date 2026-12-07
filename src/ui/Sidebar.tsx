import { useState } from 'react';
import { SCRIPTS } from '../data/scripts';
import type { Rehearsal } from '../engine/types';

interface Props {
  rehearsals: Rehearsal[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onCreate: (scriptId: string, name: string) => void;
  onLoadSamples: () => void;
  onDelete: (id: string) => void;
}

export function Sidebar({
  rehearsals,
  activeId,
  onSelect,
  onCreate,
  onLoadSamples,
  onDelete,
}: Props) {
  const [scriptId, setScriptId] = useState(SCRIPTS[0].id);
  const [name, setName] = useState('');

  return (
    <aside className="sidebar">
      <h1>白板流程剧本 · 排演台</h1>

      <div className="new-box">
        <select value={scriptId} onChange={(e) => setScriptId(e.target.value)}>
          {SCRIPTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <input
          placeholder="演练名称（可留空）"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="btn primary wide"
          onClick={() => {
            onCreate(scriptId, name || `${SCRIPTS.find((s) => s.id === scriptId)!.title} ${rehearsals.length + 1}`);
            setName('');
          }}
        >
          新建演练
        </button>
        <button className="btn wide" onClick={onLoadSamples}>
          载入固定样本（含三句漏一例子）
        </button>
      </div>

      <nav className="rehearsal-list">
        {rehearsals.length === 0 && <p className="muted">暂无演练。</p>}
        {rehearsals.map((r) => {
          const script = SCRIPTS.find((s) => s.id === r.scriptId);
          return (
            <div
              key={r.id}
              className={`rehearsal-item ${r.id === activeId ? 'active' : ''}`}
            >
              <button className="rehearsal-link" onClick={() => onSelect(r.id)}>
                <span className="rehearsal-name">{r.name}</span>
                <span className="rehearsal-meta">
                  {script?.title} · {r.events.length} 步
                  {r.forkedFrom ? ' · 分叉' : ''}
                </span>
              </button>
              <button
                className="btn mini ghost del"
                title="删除该演练"
                onClick={() => onDelete(r.id)}
              >
                ×
              </button>
            </div>
          );
        })}
      </nav>
      <p className="persist-hint muted">改动自动保存在本浏览器，刷新可继续。</p>
    </aside>
  );
}
