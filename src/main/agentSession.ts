export const SESSION_TTL_MS = 15 * 60_000
export const PENDING_TTL_MS = 2 * 60_000
export const MAX_TURNS = 16
export const MAX_ENTITIES = 24

export type EntityKind = 'recipient' | 'app' | 'project' | 'session' | 'path' | 'query'

export interface AgentEntity {
  kind: EntityKind
  value: string
  displayName?: string
  at: number
}

export interface ConversationTurn {
  role: 'user' | 'assistant'
  content: string
  at: number
}

/**
 * A partially specified request. "What should I send to Mi Princesa?" stores the
 * recipient here so the next utterance can fill only the missing slot instead of
 * being mistaken for a new conversation.
 */
export interface PendingSlot {
  intent: string
  slots: Record<string, string>
  missing: string[]
  at: number
  expiresAt: number
}

export interface AgentSessionSnapshot {
  turns: ConversationTurn[]
  entities: AgentEntity[]
  pending: PendingSlot | null
  lastResult: AgentActionResult | null
}

export interface AgentActionResult {
  action: string
  ok: boolean
  message: string
  at: number
}

const PRONOUN_KINDS: Record<string, EntityKind> = {
  her: 'recipient',
  him: 'recipient',
  them: 'recipient',
  she: 'recipient',
  he: 'recipient',
  they: 'recipient',
}

const NEUTRAL_PRONOUNS = new Set(['it', 'that', 'this', 'those', 'these'])

function trimContent(value: string): string {
  return value.trim().slice(0, 4_000)
}

export class AgentSession {
  private turns: ConversationTurn[] = []
  private entities: AgentEntity[] = []
  private pending: PendingSlot | null = null
  private lastResult: AgentActionResult | null = null
  private lastActivity = 0

  constructor(private readonly now: () => number = Date.now) {}

  reset(): void {
    this.turns = []
    this.entities = []
    this.pending = null
    this.lastResult = null
    this.lastActivity = 0
  }

  expired(): boolean {
    return this.lastActivity > 0 && this.now() - this.lastActivity > SESSION_TTL_MS
  }

  private expireIfIdle(): void {
    if (this.expired()) this.reset()
    if (this.pending && this.pending.expiresAt <= this.now()) this.pending = null
  }

  recordUser(text: string): void {
    this.expireIfIdle()
    const content = trimContent(text)
    if (!content) return
    this.turns.push({ role: 'user', content, at: this.now() })
    this.trimTurns()
    this.lastActivity = this.now()
  }

  recordAssistant(text: string): void {
    const content = trimContent(text)
    if (!content) return
    this.turns.push({ role: 'assistant', content, at: this.now() })
    this.trimTurns()
    this.lastActivity = this.now()
  }

  remember(kind: EntityKind, value: string, displayName?: string): void {
    const cleanValue = value.trim()
    if (!cleanValue) return
    this.entities = this.entities.filter(
      (entity) => !(entity.kind === kind && entity.value.toLowerCase() === cleanValue.toLowerCase()),
    )
    this.entities.push({
      kind,
      value: cleanValue,
      displayName: displayName?.trim() || undefined,
      at: this.now(),
    })
    if (this.entities.length > MAX_ENTITIES) {
      this.entities = this.entities.slice(-MAX_ENTITIES)
    }
    this.lastActivity = this.now()
  }

  last(kind: EntityKind): AgentEntity | undefined {
    this.expireIfIdle()
    for (let index = this.entities.length - 1; index >= 0; index -= 1) {
      if (this.entities[index].kind === kind) return this.entities[index]
    }
    return undefined
  }

  /**
   * Resolves a spoken pronoun against remembered entities. Returns undefined when
   * no matching entity exists so callers can ask instead of guessing.
   */
  resolvePronoun(word: string): AgentEntity | undefined {
    this.expireIfIdle()
    const key = word.trim().toLowerCase().replace(/[^a-z]/g, '')
    const kind = PRONOUN_KINDS[key]
    if (kind) return this.last(kind)
    if (NEUTRAL_PRONOUNS.has(key)) return this.entities.at(-1)
    return undefined
  }

  history(): Array<{ role: 'user' | 'assistant'; content: string }> {
    this.expireIfIdle()
    return this.turns.map(({ role, content }) => ({ role, content }))
  }

  setPending(pending: Omit<PendingSlot, 'at' | 'expiresAt'> & { expiresAt?: number }): PendingSlot {
    const at = this.now()
    const stored: PendingSlot = {
      intent: pending.intent,
      slots: { ...pending.slots },
      missing: [...pending.missing],
      at,
      expiresAt: pending.expiresAt ?? at + PENDING_TTL_MS,
    }
    this.pending = stored
    this.lastActivity = at
    return stored
  }

  pendingSlots(): PendingSlot | null {
    this.expireIfIdle()
    return this.pending
  }

  /**
   * Fills the missing slots of the pending request and returns the completed slot
   * set. Returns null when nothing was pending so callers can treat the utterance
   * as a fresh request.
   */
  fillPending(slots: Record<string, string>): PendingSlot | null {
    if (!this.pending) return null
    const merged = { ...this.pending.slots }
    for (const [key, value] of Object.entries(slots)) {
      if (value.trim()) merged[key] = value.trim()
    }
    const missing = this.pending.missing.filter((key) => !merged[key])
    if (missing.length > 0) {
      this.pending = { ...this.pending, slots: merged, missing }
      return null
    }
    const intent = this.pending.intent
    this.pending = null
    return { intent, slots: merged, missing: [], at: this.now(), expiresAt: 0 }
  }

  clearPending(): void {
    this.pending = null
  }

  rememberResult(action: string, ok: boolean, message: string): void {
    this.lastResult = {
      action,
      ok,
      message: message.trim().slice(0, 400),
      at: this.now(),
    }
    this.lastActivity = this.now()
  }

  snapshot(): AgentSessionSnapshot {
    this.expireIfIdle()
    return {
      turns: [...this.turns],
      entities: [...this.entities],
      pending: this.pending ? { ...this.pending, slots: { ...this.pending.slots } } : null,
      lastResult: this.lastResult ? { ...this.lastResult } : null,
    }
  }

  /**
   * Compact, model-facing memory. This is injected into the system prompt so the
   * planner can resolve references without a separate retrieval step.
   */
  summary(): string {
    this.expireIfIdle()
    const lines: string[] = []
    const recipient = this.last('recipient')
    if (recipient) {
      const label = recipient.displayName ?? recipient.value
      lines.push(`Last message recipient: ${label}. Words like "her", "him" or "them" mean this contact.`)
    }
    const app = this.last('app')
    if (app) lines.push(`Last app: ${app.displayName ?? app.value}.`)
    const project = this.last('project')
    if (project) lines.push(`Last project: ${project.value}.`)
    const session = this.last('session')
    if (session) lines.push(`Last OpenCode session: ${session.value}.`)
    const path = this.last('path')
    if (path) lines.push(`Last file or folder: ${path.value}.`)

    if (this.pending) {
      const missing = this.pending.missing.join(', ')
      lines.push(
        `Pending request: ${this.pending.intent} with ${JSON.stringify(this.pending.slots)}. ` +
          `Still missing: ${missing}. If the user supplies only the missing detail, complete this request. ` +
          'If slots.message is present it is the user\'s raw wording, not recipient-facing text; compose it for the recipient.',
      )
    }

    if (this.lastResult) {
      const status = this.lastResult.ok ? 'succeeded' : 'failed'
      lines.push(`Last action ${status}: ${this.lastResult.action} — ${this.lastResult.message}`)
    }

    if (lines.length === 0) return ''
    return `Session memory:\n- ${lines.join('\n- ')}`
  }

  private trimTurns(): void {
    if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS)
  }
}
