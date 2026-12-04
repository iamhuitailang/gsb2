import type { Store } from './state';
import { diffLists, type ListSnapshot } from '../a11y/snapshot';
import { readingList } from '../a11y/visibility';

export function renderSnapshots(store: Store): HTMLElement {
  const host = document.createElement('div');
  host.className = 'panel';
  const head = document.createElement('h2');
  head.textContent = '阅读清单快照（复制两份对比改动）';
  host.append(head);
  const body = document.createElement('div');
  body.className = 'panel-body';
  host.append(body);

  const draw = (): void => {
    body.innerHTML = '';

    const controls = document.createElement('div');
    controls.className = 'toolbar';
    const snapBtn = document.createElement('button');
    snapBtn.className = 'primary';
    snapBtn.textContent = '拍一张当前清单快照';
    snapBtn.onclick = () => store.snapshot(`快照 ${store.snapshots.length + 1}`);
    const copyBtn = document.createElement('button');
    copyBtn.textContent = '复制当前阅读清单';
    copyBtn.onclick = () => void copyText(snapshotAsText(store));
    controls.append(snapBtn, copyBtn);
    body.append(controls);

    if (!store.snapshots.length) {
      const hint = document.createElement('div');
      hint.className = 'empty-hint';
      hint.textContent = '建议：先拍快照，再拖动/删除块，再拍一张做对比';
      body.append(hint);
      return;
    }

    store.snapshots.forEach((snap, i) => {
      const row = document.createElement('div');
      row.className = 'snap-row';
      const pickA = document.createElement('input');
      pickA.type = 'radio';
      pickA.name = 'compare-a';
      pickA.checked = store.compareA === i;
      pickA.onchange = () => {
        store.compareA = i;
        draw();
      };
      const pickB = document.createElement('input');
      pickB.type = 'radio';
      pickB.name = 'compare-b';
      pickB.checked = store.compareB === i;
      pickB.onchange = () => {
        store.compareB = i;
        draw();
      };
      const label = document.createElement('label');
      label.textContent = `${snap.label} · ${new Date(snap.createdAt).toLocaleTimeString()} · 阅读清单 ${snap.reading.length} 项`;
      const copy = document.createElement('button');
      copy.className = 'tiny';
      copy.textContent = '复制';
      copy.onclick = () => void copyText(snapshotEntryAsText(snap));
      const del = document.createElement('button');
      del.className = 'tiny danger';
      del.textContent = '删';
      del.onclick = () => store.removeSnapshot(i);
      row.append(pickA, document.createTextNode('A'), pickB, document.createTextNode('B'), label, copy, del);
      body.append(row);
    });

    const hint = document.createElement('div');
    hint.className = 'ref-flow';
    hint.textContent = '单选 A、B 各一份快照后展示差异；也可分别「复制」两份清单到外部对比。';
    body.append(hint);

    if (store.compareA !== null && store.compareB !== null && store.compareA !== store.compareB) {
      body.append(renderDiff(store.snapshots[store.compareA], store.snapshots[store.compareB]));
    }
  };

  store.subscribe(draw);
  draw();
  return host;
}

function renderDiff(a: ListSnapshot, b: ListSnapshot): HTMLElement {
  const wrap = document.createElement('div');
  wrap.style.marginTop = '10px';
  const title = document.createElement('div');
  title.style.fontWeight = '600';
  title.textContent = `阅读清单差异：${a.label} → ${b.label}`;
  wrap.append(title);

  const table = document.createElement('table');
  table.className = 'diff-table';
  table.innerHTML = '<thead><tr><th>状态</th><th>块</th><th>改动前朗读名</th><th>改动后朗读名</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const row of diffLists(a.reading, b.reading)) {
    const tr = document.createElement('tr');
    const status = document.createElement('td');
    status.className = `diff-${row.status}`;
    status.textContent =
      row.status === 'added' ? '新增' : row.status === 'removed' ? '删除' : row.status === 'moved' ? '移动' : '不变';
    const who = document.createElement('td');
    who.textContent = `${row.title}（${row.id}）`;
    const before = document.createElement('td');
    before.textContent = row.before ?? '—';
    const after = document.createElement('td');
    after.textContent = row.after ?? '—';
    tr.append(status, who, before, after);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

function snapshotAsText(store: Store): string {
  const lines: string[] = [];
  const names = store.names;
  readingList(store.tree).forEach((n, i) => {
    lines.push(`${i + 1}. ${names.get(n.id)?.spoken ?? n.title}  [${n.id}]`);
  });
  return lines.join('\n');
}

function snapshotEntryAsText(snap: ListSnapshot): string {
  const head = `# ${snap.label}（${new Date(snap.createdAt).toLocaleTimeString()}）线性阅读清单`;
  const rows = snap.reading.map((e, i) => `${i + 1}. ${e.spoken}  [${e.id}]`);
  return [head, ...rows].join('\n');
}

async function copyText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}
