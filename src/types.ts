// 核心数据模型：所有校订符号都挂在稳定 token id 上，而不是像素位置或序号上。

export type MarkType = 'strike' | 'caret' | 'link'
export type MarkStatus = 'ok' | 'dangling' | 'lost'

export interface Token {
  id: string
  text: string
}

export interface Block {
  id: string
  title: string
  tokens: Token[]
  /** 硬断行：断行符所在 token 的下标（该 token 之后换行） */
  breaks: number[]
  /** 初始断行模式，用于演示“两种断行” */
  breakMode: 'narrow' | 'flow'
}

/** 点锚点：指向某 block 内某个 token 的尾部 */
export interface PointRef {
  blockId: string
  tokenId: string
}

/** 范围锚点：从 from token 起点到 to token 终点；from/to 可同 token */
export interface RangeRef {
  blockId: string
  fromId: string
  toId: string
}

export interface MarkBase {
  id: string
  type: MarkType
  note: string
  /** 已经不存在的锚点 id -> 锚点原文，导出校样时仍保留原标注 */
  ghosts: Record<string, string>
  /** 完整生命周期，点击可核对 */
  history: HistoryEntry[]
}

export interface StrikeMark extends MarkBase {
  type: 'strike'
  range: RangeRef
}

export interface CaretMark extends MarkBase {
  type: 'caret'
  point: PointRef
  insertText: string
}

export interface LinkMark extends MarkBase {
  type: 'link'
  from: PointRef
  to: PointRef
}

export type Mark = StrikeMark | CaretMark | LinkMark

export interface HistoryEntry {
  at: number
  action: string
  detail: string
}

export type LogLevel = 'info' | 'ok' | 'warn' | 'danger'

export interface TraceEntry {
  at: number
  markId: string
  markType: MarkType
  level: LogLevel
  message: string
}

export interface AppState {
  blocks: Block[]
  marks: Mark[]
  traces: TraceEntry[]
  selectedMarkId: string | null
}

export interface PendingWarning {
  id: string
  markId: string
  kind: 'half-range' | 'edge-clip' | 'external-ref'
  message: string
}

/** 待粘贴片段：内部引用用 local 下标，外部引用保留为无法在片段内解析的 tokenId */
export interface Fragment {
  id: string
  label: string
  tokens: string[]
  marks: FragmentMark[]
}

export interface FragPoint {
  /** 片段内 token 下标；负值表示片段外的历史引用（externalTokenId 才有值） */
  localIndex: number
  externalTokenId?: string
  externalText?: string
}

export type FragmentMark =
  | { type: 'strike'; note: string; from: FragPoint; to: FragPoint }
  | { type: 'caret'; note: string; point: FragPoint; insertText: string }
  | { type: 'link'; note: string; from: FragPoint; to: FragPoint }

export type ExternalPolicy = 'dangle' | 'drop' | 'reanchor'
