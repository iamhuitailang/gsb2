/**
 * 集中式练习状态。
 * 关键规则：所有“检查结果/填补结果”都带配置签名，参数一变签名就变，
 * UI 必须显示“已过期，请重新检查”，绝不默认沿用旧结论（题目第 4 点）。
 */
import { AudioClip, Candidate, FillConfig, FillResult } from '../audio/types';
import { configSignature } from '../audio/fill';
import { CandidateReport } from '../audio/analysis';
import { VerificationReport } from '../audio/verification';

export interface StoredFill {
  slot: 1 | 2;
  result: FillResult;
  /** 结果生成时的签名；与当前 configSignature 不同即过期 */
  signature: string;
  crossfadeLabel: string;
  createdAt: number;
}

export interface PracticeState {
  mainClip: AudioClip | null;
  verifyClip: AudioClip | null;
  candidates: Candidate[];
  candidateReports: CandidateReport[];
  selectedCandidate: 'A' | 'B';
  gapStartMs: number;
  gapLengthMs: number;
  sourceStartMs: number;
  crossfadeMs: number;
  fills: (StoredFill | null)[];
  activeSlot: 1 | 2;
  verification: VerificationReport | null;
  verificationSignature: string | null;
  /** 候选段事件检测是否已运行（未运行时不显示结论） */
  candidateChecksRun: boolean;
}

export const CROSSFADE_PRESETS = [
  { label: '短渐变 8 ms', ms: 8 },
  { label: '长渐变 160 ms', ms: 160 },
] as const;

type Listener = () => void;

class Store {
  private state: PracticeState = {
    mainClip: null,
    verifyClip: null,
    candidates: [],
    candidateReports: [],
    selectedCandidate: 'A',
    gapStartMs: 3600,
    gapLengthMs: 320,
    sourceStartMs: 200,
    crossfadeMs: CROSSFADE_PRESETS[0].ms,
    fills: [null, null],
    activeSlot: 1,
    verification: null,
    verificationSignature: null,
    candidateChecksRun: false,
  };

  private listeners = new Set<Listener>();

  getState(): PracticeState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  setClips(mainClip: AudioClip, verifyClip: AudioClip, candidates: Candidate[]): void {
    this.state = { ...this.state, mainClip, verifyClip, candidates };
    this.emit();
  }

  setCandidateReports(reports: CandidateReport[]): void {
    this.state = { ...this.state, candidateReports: reports, candidateChecksRun: true };
    this.emit();
  }

  patch(partial: Partial<Pick<PracticeState,
    'selectedCandidate' | 'gapStartMs' | 'gapLengthMs' | 'sourceStartMs' | 'crossfadeMs' | 'activeSlot'>>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  /** 由当前 UI 参数构造填补配置（毫秒 → 帧） */
  buildConfig(sampleRate: number): FillConfig {
    const s = this.state;
    const gapStartFrame = Math.round((s.gapStartMs / 1000) * sampleRate);
    const gapEndFrame = Math.round(((s.gapStartMs + s.gapLengthMs) / 1000) * sampleRate);
    return {
      gapStartFrame,
      gapEndFrame,
      candidateId: s.selectedCandidate,
      sourceStartFrame: Math.round((s.sourceStartMs / 1000) * sampleRate),
      crossfadeFrames: Math.round((s.crossfadeMs / 1000) * sampleRate),
    };
  }

  currentSignature(sampleRate: number): string {
    return configSignature(this.buildConfig(sampleRate));
  }

  saveFill(slot: 1 | 2, result: FillResult, crossfadeLabel: string): void {
    const fills = [...this.state.fills];
    fills[slot - 1] = {
      slot,
      result,
      signature: result.signature,
      crossfadeLabel,
      createdAt: Date.now(),
    };
    this.state = { ...this.state, fills, activeSlot: slot };
    this.emit();
  }

  clearFill(slot: 1 | 2): void {
    const fills = [...this.state.fills];
    fills[slot - 1] = null;
    this.state = { ...this.state, fills };
    this.emit();
  }

  saveVerification(report: VerificationReport, signature: string): void {
    this.state = { ...this.state, verification: report, verificationSignature: signature };
    this.emit();
  }

  /** 某槽位结果是否与当前参数一致 */
  isFillCurrent(slot: 1 | 2, sampleRate: number): boolean {
    const stored = this.state.fills[slot - 1];
    return !!stored && stored.signature === this.currentSignature(sampleRate);
  }
}

export const store = new Store();
