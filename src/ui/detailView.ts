import type { Store } from '../ui/state';
import { VISIBILITY_LABELS, type Visibility } from '../a11y/types';
import { indexNodes } from '../a11y/tree';

const VISIBILITIES: Visibility[] = ['normal', 'decorative', 'srOnly', 'hidden'];

export function renderDetail(store: Store): HTMLElement {
  const host = document.createElement('div');
  host.className = 'panel';

  const head = document.createElement('h2');
  head.textContent = '块详情与朗读名';
  host.append(head);
  const body = document.createElement('div');
  body.className = 'panel-body';
  host.append(body);

  const draw = (): void => {
    body.innerHTML = '';
    const selected = store.selected;
    if (!selected) {
      const hint = document.createElement('div');
      hint.className = 'empty-hint';
      hint.textContent = '在左侧选择一个块查看详情';
      body.append(hint);
      return;
    }
    const { node, depth } = selected;
    const resolved = store.names.get(node.id)!;
    const index = indexNodes(store.tree);

    // 标题与文字
    body.append(textField('结构名称（title）', node.title, (v) => store.setTitle(node.id, v)));
    body.append(textField('承载文字（可被其他块引用为来源）', node.text, (v) => store.setText(node.id, v)));

    // 可见性
    const visField = document.createElement('div');
    visField.className = 'field';
    visField.append(label('可见性类型'));
    const select = document.createElement('select');
    for (const v of VISIBILITIES) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = VISIBILITY_LABELS[v];
      opt.selected = v === node.visibility;
      select.append(opt);
    }
    select.onchange = () => store.setVisibility(node.id, select.value as Visibility);
    visField.append(select);
    const visInfo = store.visibility.get(node.id)!;
    const explain = document.createElement('div');
    explain.className = 'ref-flow';
    explain.textContent = visInfo.hiddenBy
      ? `当前读屏：被祖先「${visInfo.hiddenBy.title}」遮住；视觉：${visInfo.visuallyVisible ? '可见' : '不可见'}`
      : `当前读屏：${visInfo.inReadingOrder ? '收录' : '跳过本块'}；视觉：${visInfo.visuallyVisible ? '可见' : '不可见'}（树深 ${depth + 1} 层）`;
    visField.append(explain);
    body.append(visField);

    // 朗读名拼接
    const nameField = document.createElement('div');
    nameField.className = 'field';
    nameField.append(label('朗读名称引用（按顺序拼接，可点片段跳回来源）'));
    if (!resolved.segments.length) {
      const fallback = document.createElement('div');
      fallback.className = 'ref-flow';
      fallback.textContent = `无引用，读屏朗读自身文字：「${resolved.spoken}」`;
      nameField.append(fallback);
    } else {
      resolved.segments.forEach((seg, i) => {
        const chip = document.createElement('span');
        chip.className = `seg-chip${seg.ok ? '' : ' broken'}`;
        const order = document.createElement('strong');
        order.textContent = `${i + 1}.`;
        chip.append(order, document.createTextNode(seg.text));

        const up = document.createElement('button');
        up.className = 'tiny';
        up.textContent = '↑';
        up.title = '前移，改变拼接顺序';
        up.disabled = i === 0;
        up.onclick = () => store.moveRef(node.id, i, -1);
        const down = document.createElement('button');
        down.className = 'tiny';
        down.textContent = '↓';
        down.title = '后移，改变拼接顺序';
        down.disabled = i === resolved.segments.length - 1;
        down.onclick = () => store.moveRef(node.id, i, 1);
        chip.append(up, down);

        if (seg.ok) {
          const jump = document.createElement('button');
          jump.className = 'tiny';
          jump.textContent = '跳转';
          jump.title = `跳到来源 ${seg.sourceId}`;
          jump.onclick = () => store.select(seg.sourceId);
          chip.append(jump);
        }
        const del = document.createElement('button');
        del.className = 'tiny';
        del.textContent = '×';
        del.title = '移除该引用';
        del.onclick = () => store.removeRefAt(node.id, i);
        chip.append(del);
        nameField.append(chip);
        if (i < resolved.segments.length - 1) nameField.append(document.createTextNode(' + '));
      });
      const spoken = document.createElement('div');
      spoken.style.marginTop = '6px';
      spoken.innerHTML = `拼出的朗读名：<strong>${escapeHtml(resolved.spoken)}</strong>`;
      nameField.append(spoken);
    }

    // 新增引用
    const addRow = document.createElement('div');
    addRow.style.display = 'flex';
    addRow.style.gap = '6px';
    const refSelect = document.createElement('select');
    refSelect.style.flex = '1';
    const placeholder = document.createElement('option');
    placeholder.textContent = '选择一个文字来源…';
    placeholder.value = '';
    refSelect.append(placeholder);
    for (const flat of store.flat) {
      if (flat.node.id === node.id) continue;
      const opt = document.createElement('option');
      opt.value = flat.node.id;
      opt.textContent = `${'　'.repeat(flat.depth)}${flat.node.title}：「${flat.node.text}」`;
      refSelect.append(opt);
    }
    const addBtn = document.createElement('button');
    addBtn.textContent = '加为引用';
    addBtn.onclick = () => {
      if (refSelect.value) {
        store.addRef(node.id, refSelect.value);
      }
    };
    addRow.append(refSelect, addBtn);
    nameField.append(addRow);
    body.append(nameField);

    // 本块的问题
    const issueHead = document.createElement('div');
    {
      const issues = resolved.issues;
      if (!issues.length) {
        const ok = document.createElement('div');
        ok.className = 'ref-flow';
        ok.style.color = 'var(--ok)';
        ok.textContent = '本块没有引用问题';
        issueHead.append(ok);
      } else {
        issues.forEach((issue) => {
        const card = document.createElement('div');
        card.className = `issue-card issue-${issue.kind}`;
        card.textContent = issue.message;
        if (issue.targetId && index.has(issue.targetId)) {
          const actions = document.createElement('div');
          actions.className = 'actions';
          const jump = document.createElement('button');
          jump.className = 'tiny';
          jump.textContent = '跳回来源';
          jump.onclick = () => store.select(issue.targetId!);
          actions.append(jump);
          card.append(actions);
        }
        if (issue.kind === 'dangling') {
          const actions = card.querySelector('.actions') ?? document.createElement('div');
          actions.className = 'actions';
          const dropRef = document.createElement('button');
          dropRef.className = 'tiny danger';
          dropRef.textContent = '移除失效引用';
          dropRef.onclick = () => {
            const idx = node.nameRefs.indexOf(issue.targetId!);
            if (idx >= 0) store.removeRefAt(node.id, idx);
          };
          actions.append(dropRef);
          if (!card.contains(actions)) card.append(actions);
        }
        issueHead.append(card);
        });
      }
    }
    body.append(issueHead);

    // 结构操作
    const ops = document.createElement('div');
    ops.className = 'toolbar';
    ops.style.marginTop = '14px';
    const addChild = document.createElement('button');
    addChild.textContent = '+ 加子块';
    addChild.onclick = () => store.addChild(node.id);
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = '真正删除此块（连子树）';
    del.onclick = () => {
      const fresh = store.delete(node.id);
      const dangling = fresh.filter((i) => i.kind === 'dangling');
      if (dangling.length) {
        toast(
          `删除后 ${dangling.length} 处引用失效：${dangling.map((i) => index.get(i.ownerId)?.title ?? i.ownerId).join('、')}。可在「引用问题」里点跳转修复。`,
        );
      }
    };
    ops.append(addChild, del);
    body.append(ops);
  };

  store.subscribe(draw);
  draw();
  return host;
}

function textField(labelText: string, value: string, onInput: (v: string) => void): HTMLElement {
  const field = document.createElement('div');
  field.className = 'field';
  field.append(label(labelText));
  const input = document.createElement('input');
  input.value = value;
  input.oninput = () => onInput(input.value);
  field.append(input);
  return field;
}

function label(text: string): HTMLLabelElement {
  const el = document.createElement('label');
  el.textContent = text;
  return el;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

let toastTimer: number | undefined;
function toast(message: string): void {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  document.body.append(el);
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.remove(), 6000);
}
