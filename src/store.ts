import type { InterpMode, Keyframe, Piece, Scene, Vec3 } from './types';
import { samplePiece } from './projection';

/**
 * 场景状态与编辑操作。所有时间相关的编辑都落在关键帧上：
 * 时间格上的位置移动 = 改关键帧，半拍拖动先吸附到最近的拍再写。
 */
export class Store {
  scene: Scene;
  time = 0;
  selectedId: string | null = null;

  constructor(scene: Scene) {
    this.scene = scene;
    this.selectedId = scene.pieces[0]?.id ?? null;
  }

  load(scene: Scene): void {
    this.scene = scene;
    this.time = 0;
    this.selectedId = scene.pieces[0]?.id ?? null;
  }

  serialize(): string {
    return JSON.stringify(this.scene, null, 2);
  }

  get pieces(): Piece[] {
    return this.scene.pieces;
  }

  get selected(): Piece | null {
    return this.scene.pieces.find((p) => p.id === this.selectedId) ?? null;
  }

  select(id: string): void {
    this.selectedId = id;
  }

  setTime(t: number): void {
    this.time = clamp(t, 0, this.scene.totalBeats);
  }

  /** 半拍吸附：返回离 time 最近的整数拍。 */
  snappedBeat(): number {
    return Math.round(this.time);
  }

  /** 拖动开始时把播放头吸附到最近的拍，后续编辑都写在该拍上。 */
  snapTimeToBeat(): number {
    this.time = this.snappedBeat();
    return this.time;
  }

  getOrCreateKeyframe(piece: Piece, beat: number): Keyframe {
    const found = piece.keyframes.find((k) => Math.abs(k.beat - beat) < 1e-6);
    if (found) return found;
    const s = samplePiece(piece, beat);
    const k: Keyframe = { beat, ...s };
    piece.keyframes.push(k);
    piece.keyframes.sort((a, b) => a.beat - b.beat);
    return k;
  }

  /** 在当前（吸附后的）拍上更新选中形的站位。 */
  updateSelectedAtCurrentBeat(patch: Partial<Pick<Keyframe, 'x' | 'y' | 'z' | 'shapeScale'>>): void {
    const piece = this.selected;
    if (!piece) return;
    const beat = this.snappedBeat();
    const kf = this.getOrCreateKeyframe(piece, beat);
    Object.assign(kf, patch);
  }

  /** 直接改某个关键帧（侧栏数字输入用）。 */
  updateKeyframe(pieceId: string, beat: number, patch: Partial<Keyframe>): void {
    const piece = this.scene.pieces.find((p) => p.id === pieceId);
    if (!piece) return;
    const kf = this.getOrCreateKeyframe(piece, beat);
    Object.assign(kf, patch);
  }

  setInterp(pieceId: string, interp: InterpMode): void {
    const piece = this.scene.pieces.find((p) => p.id === pieceId);
    if (piece) piece.interp = interp;
  }

  /**
   * 移动关键帧到新拍。目标拍已存在帧时合并（丢弃被拖帧、保留目标帧），
   * 避免同一拍出现两个关键帧让采样结果不确定。
   */
  moveKeyframe(pieceId: string, oldBeat: number, newBeat: number): void {
    const piece = this.scene.pieces.find((p) => p.id === pieceId);
    if (!piece) return;
    const moving = piece.keyframes.find((k) => Math.abs(k.beat - oldBeat) < 1e-6);
    if (!moving) return;
    const target = piece.keyframes.find(
      (k) => Math.abs(k.beat - newBeat) < 1e-6 && k !== moving,
    );
    if (target) {
      piece.keyframes = piece.keyframes.filter((k) => k !== moving);
    } else {
      moving.beat = newBeat;
      piece.keyframes.sort((a, b) => a.beat - b.beat);
    }
  }

  /** 移动光源：只改 light，绝不触碰任何片的关键帧站位。 */
  moveLight(patch: Partial<Vec3>): void {
    this.scene.light = { ...this.scene.light, ...patch };
    // 光源必须在所有片之后（z 更小），夹一下防止投影翻转
    const minZ = Math.min(...this.scene.pieces.flatMap((p) => p.keyframes.map((k) => k.z)));
    this.scene.light.z = clamp(this.scene.light.z, -50, minZ - 10);
  }

  toggleHidden(id: string): void {
    const p = this.scene.pieces.find((x) => x.id === id);
    if (p) p.hidden = !p.hidden;
  }

  hideOthers(id: string): void {
    for (const p of this.scene.pieces) p.hidden = p.id !== id;
  }

  showAll(): void {
    for (const p of this.scene.pieces) p.hidden = false;
  }

  /**
   * 前后对调：交换两个形在当前拍的 z（站位 x/y 不动）。
   * 缺省取选中形与另一个形；对调后可立即在遮挡报告里查谁被盖。
   */
  swapDepth(otherId?: string): void {
    if (this.scene.pieces.length < 2) return;
    const a = this.selected ?? this.scene.pieces[0];
    const b =
      this.scene.pieces.find((p) => p.id === otherId && p.id !== a.id) ??
      this.scene.pieces.find((p) => p.id !== a.id)!;
    const beat = this.snappedBeat();
    const ka = this.getOrCreateKeyframe(a, beat);
    const kb = this.getOrCreateKeyframe(b, beat);
    const za = ka.z;
    ka.z = kb.z;
    kb.z = za;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
