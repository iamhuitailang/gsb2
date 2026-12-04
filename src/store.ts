// 单例状态仓库 + 订阅机制。模型是唯一事实来源，渲染层只读。

import type { AppState, Block, HistoryEntry, Mark, TraceEntry, LogLevel } from './types'
import { createInitialState } from './sample'

let seq = 0
export function nextId(prefix: string): string {
  seq += 1
  return `${prefix}${seq.toString(36)}${Date.now().toString(36).slice(-3)}`
}

type Listener = () => void

class Store {
  state: AppState
  private listeners = new Set<Listener>()

  constructor() {
    this.state = createInitialState()
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  emit(): void {
    for (const fn of this.listeners) fn()
  }

  update(mut: (s: AppState) => void): void {
    mut(this.state)
    this.emit()
  }

  reset(): void {
    this.state = createInitialState()
    this.emit()
  }

  getMark(id: string): Mark | undefined {
    return this.state.marks.find((m) => m.id === id)
  }

  getBlock(id: string): Block | undefined {
    return this.state.blocks.find((b) => b.id === id)
  }

  log(markId: string, markType: Mark['type'], level: LogLevel, message: string): void {
    const entry: TraceEntry = { at: Date.now(), markId, markType, level, message }
    this.state.traces.unshift(entry)
    if (this.state.traces.length > 200) this.state.traces.length = 200
  }

  history(mark: Mark, action: string, detail: string): void {
    const entry: HistoryEntry = { at: Date.now(), action, detail }
    mark.history.push(entry)
  }

  selectMark(id: string | null): void {
    this.state.selectedMarkId = id
    this.emit()
  }
}

export const store = new Store()
