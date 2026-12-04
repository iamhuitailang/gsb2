import type { Store } from './state';
import type { NameIssueKind } from '../a11y/name';
import { indexNodes } from '../a11y/tree';

const KIND_LABELS: Record<NameIssueKind, string> = {
  dangling: '引用失效（来源已删除）',
  'duplicate-source': '同名来源',
  cycle: '引用成环',
  'self-cycle': '绕回自己',
};

const KIND_ORDER: NameIssueKind[] = ['dangling', 'cycle', 'self-cycle', 'duplicate-source'];

export function renderIssues(store: Store): HTMLElement {
  const host = document.createElement('div');
  host.className = 'panel';
  const head = document.createElement('h2');
  head.textContent = '引用问题总览';
  host.append(head);
  const body = document.createElement('div');
  body.className = 'panel-body';
  host.append(body);

  const draw = (): void => {
    body.innerHTML = '';
    const issues = store.issues;
    const count = document.createElement('div');
    count.className = 'ref-flow';
    count.textContent = issues.length ? `共 ${issues.length} 个问题` : '当前没有引用问题';
    body.append(count);

    const index = indexNodes(store.tree);
    for (const kind of KIND_ORDER) {
      const group = issues.filter((i) => i.kind === kind);
      if (!group.length) continue;
      const title = document.createElement('div');
      title.style.fontWeight = '600';
      title.style.margin = '10px 0 4px';
      title.textContent = `${KIND_LABELS[kind]}（${group.length}）`;
      body.append(title);
      group.forEach((issue) => {
        const card = document.createElement('div');
        card.className = `issue-card issue-${issue.kind}`;
        card.textContent = issue.message;
        const actions = document.createElement('div');
        actions.className = 'actions';
        const owner = index.get(issue.ownerId);
        if (owner) {
          const jumpOwner = document.createElement('button');
          jumpOwner.className = 'tiny';
          jumpOwner.textContent = `跳到「${owner.title}」修复`;
          jumpOwner.onclick = () => store.select(issue.ownerId);
          actions.append(jumpOwner);
        }
        if (issue.targetId && index.has(issue.targetId)) {
          const jumpTarget = document.createElement('button');
          jumpTarget.className = 'tiny';
          jumpTarget.textContent = '查看来源';
          jumpTarget.onclick = () => store.select(issue.targetId!);
          actions.append(jumpTarget);
        }
        card.append(actions);
        body.append(card);
      });
    }
  };

  store.subscribe(draw);
  draw();
  return host;
}
