/**
 * 前端状态：图纸数据 + 双视图选中联动 + 各自的平移缩放 + 撤销栈。
 * 选中一律存稳定 id；两个视图根据同一份 id 各自高亮，编号不会翻反。
 */
import { PUPPET_DATA } from '../core/data.js';
import { makeId, nextStringNumber, reassignString, setKeyframeLength, setStringActive } from '../core/actions.js';
import type { ActDef, BoardData, StringDef, ViewSide, ViewTransform } from '../core/types.js';

const STORAGE_KEY = 'puppet-wiring-board-v1';

export interface Selection {
  kind: 'string' | 'slot' | 'attachment' | null;
  id: string | null;
}

export interface UiState {
  data: BoardData;
  selected: Selection;
  transforms: Record<ViewSide, ViewTransform>;
  currentActId: string;
  previewT: number;
}

type Listener = (s: UiState) => void;

const DEFAULT_TRANSFORM: ViewTransform = { scale: 2.4, tx: 210, ty: 240 };

function loadInitial(): BoardData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BoardData;
      if (parsed && Array.isArray(parsed.strings)) return parsed;
    }
  } catch {
    /* 损坏的本地缓存直接回退内置数据 */
  }
  return structuredClone(PUPPET_DATA);
}

class BoardStore {
  state: UiState;
  private listeners = new Set<Listener>();
  private undoStack: BoardData[] = [];
  private redoStack: BoardData[] = [];

  constructor() {
    this.state = {
      data: loadInitial(),
      selected: { kind: null, id: null },
      transforms: { back: { ...DEFAULT_TRANSFORM }, front: { ...DEFAULT_TRANSFORM } },
      currentActId: '',
      previewT: 0,
    };
    this.state.currentActId = this.state.data.acts[0]?.id ?? '';
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn(this.state);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state.data));
    } catch {
      /* 存储满或被禁用时不影响页面功能 */
    }
  }

  /** 所有改数据的入口：先压撤销栈，再整体替换 data */
  private mutate(fn: (d: BoardData) => BoardData) {
    this.undoStack.push(structuredClone(this.state.data));
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
    this.state = { ...this.state, data: fn(this.state.data) };
    this.emit();
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(structuredClone(this.state.data));
    this.state = { ...this.state, data: prev };
    this.emit();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(structuredClone(this.state.data));
    this.state = { ...this.state, data: next };
    this.emit();
  }

  resetToBuiltin() {
    this.mutate(() => structuredClone(PUPPET_DATA));
    this.select({ kind: null, id: null });
  }

  select(sel: Selection) {
    this.state = { ...this.state, selected: sel };
    this.emit();
  }

  setTransform(side: ViewSide, tr: ViewTransform) {
    this.state = { ...this.state, transforms: { ...this.state.transforms, [side]: tr } };
    this.emit();
  }

  setAct(actId: string) {
    this.state = { ...this.state, currentActId: actId, previewT: 0 };
    this.emit();
  }

  setPreviewT(t: number) {
    this.state = { ...this.state, previewT: t };
    this.emit();
  }

  currentAct(): ActDef | undefined {
    return this.state.data.acts.find((a) => a.id === this.state.currentActId);
  }

  reassign(stringId: string, newAttachmentId: string) {
    this.mutate((d) => reassignString(d, stringId, newAttachmentId));
  }

  toggleActive(stringId: string) {
    const s = this.state.data.strings.find((x) => x.id === stringId);
    if (!s) return;
    this.mutate((d) => setStringActive(d, stringId, !s.active));
  }

  /** 拖拽开始：压一次撤销快照；后续 updateSlotPosition 不再重复压栈 */
  beginInteraction() {
    this.undoStack.push(structuredClone(this.state.data));
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
  }

  /** 拖拽中实时更新杆位（按稳定 id 移动，绳号与相邻杆位完全无关） */
  updateSlotPosition(slotId: string, x: number, y: number) {
    this.state = {
      ...this.state,
      data: {
        ...this.state.data,
        barSlots: this.state.data.barSlots.map((b) => (b.id === slotId ? { ...b, x, y } : b)),
      },
    };
    this.emit();
  }

  setLength(actId: string, t: number, stringId: string, length: number) {
    this.mutate((d) => setKeyframeLength(d, actId, t, stringId, length));
  }

  /** 新增一根绳：绳号顺序分配且永不复用；默认接到当前选中挂点（如有） */
  addString(slotId: string, attachmentId: string) {
    this.mutate((d) => {
      const n = nextStringNumber(d);
      const s: StringDef = {
        id: makeId('str'),
        number: n,
        fromSlotId: slotId,
        toAttachmentId: attachmentId,
        route: [],
        active: true,
      };
      return { ...d, strings: [...d.strings, s] };
    });
  }
}

export const store = new BoardStore();
