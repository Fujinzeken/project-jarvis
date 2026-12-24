import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

import type { ResearchJobStatus, ResearchStage } from '../shared/research'

export type AgentTraceEvent =
  | { type: 'turn'; turnId: string; at: number; transcript: string }
  | { type: 'model'; turnId: string; at: number; step: number; toolCalls: string[]; hasText: boolean }
  | { type: 'tool'; turnId: string; at: number; name: string; arguments: string }
  | { type: 'result'; turnId: string; at: number; name: string; ok: boolean; message: string }
  | {
      type: 'turn-end'
      turnId: string
      at: number
      kind: string
      response: string
      durationMs: number
    }
  | {
      type: 'research'
      jobId: string
      at: number
      status: ResearchJobStatus
      stage: ResearchStage
      detail: string
      queriesDone: number
      pagesRead: number
      sourcesFound: number
    }

export interface AgentTrace {
  record(event: AgentTraceEvent): void
}

function clip(value: string, limit = 1_000): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

export class MemoryTrace implements AgentTrace {
  readonly entries: AgentTraceEvent[] = []

  record(event: AgentTraceEvent): void {
    this.entries.push(event)
  }
}

export class NullTrace implements AgentTrace {
  record(): void {}
}

/**
 * Append-only local trace. This is the main debugging tool for "why did Jarvis
 * answer instead of act": every turn shows the model decision, tool calls and
 * results without needing to reproduce the conversation.
 */
export class JsonlTrace implements AgentTrace {
  constructor(
    private readonly path: string,
    private readonly maxBytes = 2_000_000,
  ) {}

  record(event: AgentTraceEvent): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      try {
        if (statSync(this.path).size > this.maxBytes) {
          renameSync(this.path, `${this.path}.1`)
        }
      } catch {
        // The file does not exist yet.
      }
      appendFileSync(this.path, `${JSON.stringify(this.redact(event))}\n`, 'utf8')
    } catch {
      // Tracing must never break a request.
    }
  }

  private redact(event: AgentTraceEvent): AgentTraceEvent {
    switch (event.type) {
      case 'turn':
        return { ...event, transcript: clip(event.transcript) }
      case 'tool':
        return { ...event, arguments: clip(event.arguments, 500) }
      case 'result':
        return { ...event, message: clip(event.message) }
      case 'turn-end':
        return { ...event, response: clip(event.response) }
      default:
        return event
    }
  }
}
