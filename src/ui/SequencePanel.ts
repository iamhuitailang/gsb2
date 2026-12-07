/**
 * 接续顺序面板：按文本段组织。
 * - 上半：该段全部碎片（带段内编号、字格、存疑标记），点击加入接续；
 * - 下半：手工接续链，可上移/下移/移除，校验漏片、重复、顺序；
 * - 拼字预览按接续链还原文字，存疑字高亮；
 * - 任一条目可在两个视图定位对应碎片。
 */
import { PaperDocument, SequenceIssue } from '../model/types';
import { reconstructText, validateSequence } from '../model/sequence';
import { COLORS } from './colors';

export interface SequencePanelHandlers {
  onAppend: (fragmentId: string, segmentId: string, ordinal: number) => void;
  onRemoveAt: (index: number) => void;
  onMove: (index: number, dir: -1 | 1) => void;
  onClear: (segmentId: string) => void;
  onLocate: (fragmentId: string | null) => void;
}

export class SequencePanel {
  constructor(
    private host: HTMLElement,
    private doc: PaperDocument,
    private handlers: SequencePanelHandlers,
  ) {
    this.render();
  }

  update(doc: PaperDocument): void {
    this.doc = doc;
    this.render();
  }

  private render(): void {
    this.host.innerHTML = '';
    const issues = validateSequence(this.doc);
    const reconstructed = reconstructText(this.doc);

    this.renderFragmentOverview();

    for (const seg of this.doc.segments) {
      const wrap = document.createElement('section');
      wrap.className = 'seq-segment';

      const head = document.createElement('h3');
      head.textContent = `段 ${seg.id}（阅读端：${seg.readingEnd === 'start' ? '段首 →' : '→ 段尾'}）`;
      wrap.appendChild(head);

      // 可用碎片。
      const avail = document.createElement('div');
      avail.className = 'seq-available';
      const availTitle = document.createElement('div');
      availTitle.className = 'seq-subtitle';
      availTitle.textContent = '该片在本段的编号（点击加入接续）';
      avail.appendChild(availTitle);

      const frags = this.doc.fragments
        .map((f) => ({
          f,
          content: f.contents.find((c) => c.segmentId === seg.id),
        }))
        .filter((x): x is { f: (typeof x)['f']; content: NonNullable<(typeof x)['content']> } => !!x.content)
        .sort((a, b) => a.content.ordinal - b.content.ordinal);

      for (const { f, content } of frags) {
        const chip = document.createElement('button');
        chip.className = 'frag-chip';
        chip.type = 'button';
        chip.innerHTML = '';
        const ord = document.createElement('span');
        ord.className = 'frag-ordinal';
        ord.textContent = `${content.ordinal}号`;
        chip.appendChild(ord);
        chip.appendChild(this.charStrip(content.cells.map((c) => ({ ch: c.char, doubtful: c.doubtful }))));
        const idTag = document.createElement('span');
        idTag.className = 'frag-idtag';
        idTag.textContent = f.id;
        chip.appendChild(idTag);
        chip.addEventListener('click', () =>
          this.handlers.onAppend(f.id, seg.id, content.ordinal),
        );
        chip.title = '加入接续链';
        avail.appendChild(chip);
      }
      wrap.appendChild(avail);

      // 接续链。
      const chainTitle = document.createElement('div');
      chainTitle.className = 'seq-subtitle';
      chainTitle.textContent = '手工接续顺序';
      wrap.appendChild(chainTitle);

      const chain = document.createElement('ol');
      chain.className = 'seq-chain';
      const entries = this.doc.sequence
        .map((e, i) => ({ e, i }))
        .filter((x) => x.e.segmentId === seg.id);

      if (entries.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'seq-empty';
        empty.textContent = '（尚未加入碎片）';
        chain.appendChild(empty);
      }

      // 全局下标 → 段内问题集合。
      const segIssues = issues.filter((x) => x.segmentId === seg.id);
      for (const { e, i } of entries) {
        const li = document.createElement('li');
        li.className = 'seq-entry';
        const issueHere = segIssues.filter((x) => x.entryIndices.includes(i));
        if (issueHere.some((x) => x.level === 'error')) li.classList.add('has-error');

        const frag = this.doc.fragments.find((f) => f.id === e.fragmentId);
        const content = frag?.contents.find((c) => c.segmentId === seg.id);

        const main = document.createElement('span');
        main.className = 'seq-entry-main';
        main.textContent = `${e.ordinal}号 · ${e.fragmentId}`;
        li.appendChild(main);
        if (content) {
          li.appendChild(
            this.charStrip(content.cells.map((c) => ({ ch: c.char, doubtful: c.doubtful }))),
          );
        }

        const btns = document.createElement('span');
        btns.className = 'seq-entry-btns';
        const mkBtn = (txt: string, title: string, fn: () => void): HTMLButtonElement => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = txt;
          b.title = title;
          b.addEventListener('click', fn);
          return b;
        };
        btns.appendChild(mkBtn('定位', '在原纸/桌面视图高亮此片', () => this.handlers.onLocate(e.fragmentId)));
        btns.appendChild(mkBtn('↑', '上移', () => this.handlers.onMove(i, -1)));
        btns.appendChild(mkBtn('↓', '下移', () => this.handlers.onMove(i, 1)));
        btns.appendChild(mkBtn('移除', '从接续链移除', () => this.handlers.onRemoveAt(i)));
        li.appendChild(btns);
        chain.appendChild(li);
      }
      wrap.appendChild(chain);

      // 问题列表。
      for (const issue of segIssues) {
        const msg = document.createElement('div');
        msg.className = `seq-issue ${issue.level}`;
        msg.textContent = `${issue.level === 'error' ? '✕' : '⚠'} ${issue.message}`;
        wrap.appendChild(msg);
      }

      // 拼字预览。
      const rec = reconstructed.find((r) => r.segmentId === seg.id);
      const preview = document.createElement('div');
      preview.className = 'seq-preview';
      const ptitle = document.createElement('span');
      ptitle.className = 'seq-subtitle';
      ptitle.textContent = '按接续拼字：';
      preview.appendChild(ptitle);
      const ptext = document.createElement('span');
      ptext.className = 'seq-preview-text';
      if (rec?.text) {
        ptext.textContent = rec.text;
        if (rec.hasDoubt) ptext.classList.add('has-doubt');
      } else {
        ptext.textContent = '（空）';
        ptext.classList.add('seq-empty');
      }
      preview.appendChild(ptext);
      wrap.appendChild(preview);

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'link-btn';
      clearBtn.textContent = '清空本段接续';
      clearBtn.addEventListener('click', () => this.handlers.onClear(seg.id));
      wrap.appendChild(clearBtn);

      this.host.appendChild(wrap);
    }

    if (issues.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'seq-issue ok';
      ok.textContent = '✓ 接续顺序校验通过：无漏片、无重复、编号递增';
      this.host.appendChild(ok);
    }
  }

  /** 碎片总览：列出全部碎片（含不含任何字格的空白片），可在视图中定位。 */
  private renderFragmentOverview(): void {
    const wrap = document.createElement('section');
    wrap.className = 'seq-segment overview';

    const head = document.createElement('h3');
    head.textContent = `碎片总览（共 ${this.doc.fragments.length} 片）`;
    wrap.appendChild(head);

    const note = document.createElement('div');
    note.className = 'seq-subtitle';
    note.textContent = '不含文字的空白片也列在这里，避免核对时漏掉';
    wrap.appendChild(note);

    for (const f of this.doc.fragments) {
      const row = document.createElement('div');
      row.className = 'overview-row';

      const tag = document.createElement('span');
      tag.className = 'frag-idtag overview-id';
      tag.textContent = f.id;
      row.appendChild(tag);

      if (f.contents.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'overview-empty';
        empty.textContent = '空白片（无文字）';
        row.appendChild(empty);
      } else {
        for (const c of f.contents) {
          const mark = document.createElement('span');
          mark.className = 'overview-seg';
          mark.textContent = `${c.segmentId}·${c.ordinal}号`;
          row.appendChild(mark);
          row.appendChild(
            this.charStrip(c.cells.map((x) => ({ ch: x.char, doubtful: x.doubtful }))),
          );
        }
      }

      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'link-btn overview-locate';
      locate.textContent = '定位';
      locate.addEventListener('click', () => this.handlers.onLocate(f.id));
      row.appendChild(locate);

      wrap.appendChild(row);
    }
    this.host.appendChild(wrap);
  }

  private charStrip(cells: { ch: string; doubtful: boolean }[]): HTMLElement {
    const strip = document.createElement('span');
    strip.className = 'char-strip';
    for (const c of cells) {
      const s = document.createElement('span');
      s.className = c.doubtful ? 'char-cell doubtful' : 'char-cell';
      s.textContent = c.ch;
      s.title = c.doubtful ? '该字被裁线切到（存疑）' : '';
      s.style.borderColor = c.doubtful ? COLORS.doubtful : COLORS.cellStroke;
      strip.appendChild(s);
    }
    return strip;
  }
}

export type { SequenceIssue };
