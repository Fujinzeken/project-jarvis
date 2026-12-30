import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

export const MEMORY_MAX_FACTS = 200
export const MEMORY_MAX_EPISODES = 400
export const MEMORY_FACT_CONTENT_LIMIT = 600
export const MEMORY_EPISODE_TEXT_LIMIT = 2_000

const factSchema = z.object({
  id: z.string(),
  topic: z.string(),
  content: z.string(),
  aliases: z.array(z.string()),
  canonical: z.string().optional(),
  tags: z.array(z.string()),
  pinned: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

const episodeSchema = z.object({
  id: z.string(),
  at: z.number(),
  user: z.string(),
  assistant: z.string(),
  tools: z.array(z.string()),
})

const memoryFileSchema = z.object({
  version: z.literal(1),
  facts: z.array(factSchema).max(400),
  episodes: z.array(episodeSchema).max(600),
})

export type MemoryFact = z.infer<typeof factSchema>
export type MemoryEpisode = z.infer<typeof episodeSchema>

export interface MemoryFactInput {
  topic: string
  content: string
  aliases?: string[]
  canonical?: string
  tags?: string[]
  pinned?: boolean
}

export interface MemorySearchResult {
  kind: 'fact' | 'episode'
  topic?: string
  content: string
  at: number
  score: number
  aliases?: string[]
  canonical?: string
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'you', 'your', 'about', 'what', 'when',
  'where', 'which', 'how', 'why', 'did', 'does', 'was', 'were', 'are', 'is', 'it',
  'to', 'of', 'in', 'on', 'at', 'my', 'me', 'we', 'our', 'us', 'a', 'an', 'or', 'but',
  'so', 'if', 'then', 'than', 'be', 'been', 'have', 'has', 'had', 'do', 'from', 'by',
  'as', 'can', 'could', 'would', 'should', 'will', 'just', 'say', 'said', 'tell',
])

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function clip(value: string, limit: number): string {
  const trimmed = value.trim()
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

function tokens(value: string): string[] {
  return [
    ...new Set(
      value
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 2 && !STOP_WORDS.has(token)),
    ),
  ]
}

function uniqueStrings(values: string[] | undefined, max: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values ?? []) {
    const trimmed = value.trim()
    if (!trimmed) continue
    const key = compact(trimmed)
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(clip(trimmed, 120))
    if (result.length >= max) break
  }
  return result
}

export class MemoryStore {
  private facts: MemoryFact[] = []
  private episodes: MemoryEpisode[] = []
  private saveChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
    private readonly createId: () => string = randomUUID,
  ) {}

  async load(): Promise<void> {
    try {
      const stored = memoryFileSchema.parse(JSON.parse(await readFile(this.filePath, 'utf8')))
      this.facts = stored.facts
      this.episodes = stored.episodes
    } catch {
      this.facts = []
      this.episodes = []
    }
  }

  async flush(): Promise<void> {
    await this.saveChain
  }

  allFacts(): MemoryFact[] {
    return [...this.facts]
  }

  allEpisodes(): MemoryEpisode[] {
    return [...this.episodes]
  }

  rememberFact(input: MemoryFactInput): MemoryFact {
    const topic = clip(input.topic, 140)
    const content = clip(input.content, MEMORY_FACT_CONTENT_LIMIT)
    if (!topic || !content) {
      throw new Error('Memory topic and content are required.')
    }

    const topicKey = compact(topic)
    const canonicalKey = input.canonical ? compact(input.canonical) : ''
    const aliases = uniqueStrings(input.aliases, 12)
    const tags = uniqueStrings(input.tags, 10)
    const canonical = input.canonical?.trim() ? clip(input.canonical, 140) : undefined
    const now = this.now()

    const existing = this.facts.find((fact) => {
      if (compact(fact.topic) === topicKey) return true
      if (canonicalKey && compact(fact.canonical ?? '') === canonicalKey) return true
      if (canonicalKey && compact(fact.topic) === canonicalKey) return true
      return false
    })

    if (existing) {
      existing.content = content
      existing.topic = topic
      existing.aliases = uniqueStrings([...existing.aliases, ...aliases], 12)
      if (canonical) existing.canonical = canonical
      if (tags.length > 0) existing.tags = uniqueStrings([...existing.tags, ...tags], 10)
      if (input.pinned !== undefined) existing.pinned = input.pinned
      existing.updatedAt = now
      this.pruneFacts()
      this.schedulePersist()
      return { ...existing }
    }

    const fact: MemoryFact = {
      id: this.createId(),
      topic,
      content,
      aliases: canonical ? uniqueStrings([canonical, ...aliases], 12) : aliases,
      canonical,
      tags,
      pinned: input.pinned,
      createdAt: now,
      updatedAt: now,
    }
    this.facts.push(fact)
    this.pruneFacts()
    this.schedulePersist()
    return { ...fact }
  }

  /**
   * Records that an alias (often a speech-recognition spelling) refers to a
   * canonical name. Used by Telegram lookups and successful sends.
   */
  rememberContactAlias(alias: string, canonical: string): void {
    const aliasText = alias.trim()
    const canonicalText = canonical.trim()
    if (!aliasText || !canonicalText) return
    if (compact(aliasText) === compact(canonicalText)) {
      this.rememberFact({
        topic: `Telegram contact: ${canonicalText}`,
        content: `Telegram display name is "${canonicalText}".`,
        canonical: canonicalText,
        aliases: [canonicalText],
        tags: ['telegram', 'contact'],
      })
      return
    }
    this.rememberFact({
      topic: `Telegram contact: ${canonicalText}`,
      content: `Telegram display name is "${canonicalText}". "${aliasText}" refers to this contact.`,
      canonical: canonicalText,
      aliases: [aliasText, canonicalText],
      tags: ['telegram', 'contact'],
    })
  }

  resolveAlias(alias: string): MemoryFact | undefined {
    const target = compact(alias)
    if (!target) return undefined
    let match: MemoryFact | undefined
    for (const fact of this.facts) {
      if (!fact.canonical) continue
      if (compact(fact.canonical) === target) return fact
      if (fact.aliases.some((item) => compact(item) === target)) match = fact
    }
    if (match) return match

    const aliasTokens = tokens(alias)
    if (aliasTokens.length === 0) return undefined
    const candidates = this.facts.filter((fact) => {
      if (!fact.canonical) return false
      const knownTokens = new Set(
        tokens([fact.canonical, fact.topic, ...fact.aliases].join(' ')),
      )
      return aliasTokens.every((token) => knownTokens.has(token))
    })
    return candidates.length === 1 ? candidates[0] : undefined
  }

  recordEpisode(user: string, assistant: string, tools: string[]): void {
    const userText = clip(user, MEMORY_EPISODE_TEXT_LIMIT)
    const assistantText = clip(assistant, MEMORY_EPISODE_TEXT_LIMIT)
    if (!userText && !assistantText) return
    this.episodes.push({
      id: this.createId(),
      at: this.now(),
      user: userText,
      assistant: assistantText,
      tools: uniqueStrings(tools, 12),
    })
    if (this.episodes.length > MEMORY_MAX_EPISODES) {
      this.episodes = this.episodes.slice(-MEMORY_MAX_EPISODES)
    }
    this.schedulePersist()
  }

  search(query: string, limit = 5): MemorySearchResult[] {
    const queryTokens = tokens(query)
    if (queryTokens.length === 0) return []
    const queryCompact = compact(query)
    const phrase = query.trim().toLowerCase()
    const results: MemorySearchResult[] = []

    for (const fact of this.facts) {
      const topicKey = compact(fact.topic)
      const canonicalKey = fact.canonical ? compact(fact.canonical) : ''
      const aliasMatch = fact.aliases.some((alias) => compact(alias) === queryCompact)
      const haystack = [fact.topic, fact.content, fact.canonical ?? '', ...fact.aliases, ...fact.tags]
        .join(' ')
        .toLowerCase()
      let score = 0
      for (const token of queryTokens) {
        if (!haystack.includes(token)) continue
        score += 1
        if (topicKey.includes(token)) score += 1
      }
      if (aliasMatch || (canonicalKey && canonicalKey === queryCompact)) score += 5
      if (phrase.length >= 3 && haystack.includes(phrase)) score += 2
      if (score <= 0) continue
      results.push({
        kind: 'fact',
        topic: fact.topic,
        content: fact.content,
        at: fact.updatedAt,
        score,
        aliases: fact.aliases,
        canonical: fact.canonical,
      })
    }

    for (const episode of this.episodes) {
      const haystack = `${episode.user}\n${episode.assistant}\n${episode.tools.join(' ')}`.toLowerCase()
      let score = 0
      for (const token of queryTokens) {
        if (haystack.includes(token)) score += 1
      }
      if (phrase.length >= 3 && haystack.includes(phrase)) score += 1
      if (score <= 0) continue
      results.push({
        kind: 'episode',
        content: `${episode.user}\nAssistant: ${episode.assistant}`,
        at: episode.at,
        score,
      })
    }

    return results
      .sort((left, right) => right.score - left.score || right.at - left.at)
      .slice(0, Math.max(1, limit))
  }

  /** Compact durable facts injected into every prompt. */
  summary(limit = 10): string {
    if (this.facts.length === 0) return ''
    const selected = [...this.facts]
      .sort(
        (left, right) =>
          Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) ||
          right.updatedAt - left.updatedAt,
      )
      .slice(0, limit)
    return selected
      .map((fact) => `- ${fact.topic}: ${clip(fact.content, 240)}`)
      .join('\n')
  }

  /** Retrieves past facts/episodes relevant to the current utterance. */
  contextFor(transcript: string, limit = 5): string {
    const matches = this.search(transcript, limit)
    if (matches.length === 0) return ''
    const lines = matches.map((match) => {
      const date = new Date(match.at).toISOString().slice(0, 10)
      if (match.kind === 'fact') {
        return `- (${date}, saved fact) ${match.topic}: ${clip(match.content, 320)}`
      }
      return `- (${date}, past session) ${clip(match.content, 420)}`
    })
    return `Possibly relevant long-term memory:\n${lines.join('\n')}`
  }

  /**
   * Removes a single durable fact matching an exact topic/alias or all query
   * tokens. Ambiguous matches are returned as candidates instead of deleting.
   */
  forgetFact(query: string): { removed: MemoryFact[]; candidates: string[] } {
    const trimmed = query.trim()
    const target = compact(trimmed)
    if (!target) return { removed: [], candidates: [] }

    const exact = this.facts.filter((fact) => {
      if (compact(fact.topic) === target) return true
      if (fact.canonical && compact(fact.canonical) === target) return true
      return fact.aliases.some((alias) => compact(alias) === target)
    })

    let matches = exact
    if (matches.length === 0) {
      const queryTokens = tokens(trimmed)
      if (queryTokens.length > 0) {
        matches = this.facts.filter((fact) => {
          const haystack = compact(
            [fact.topic, fact.content, fact.canonical ?? '', ...fact.aliases].join(' '),
          )
          return queryTokens.every((token) => haystack.includes(token))
        })
      }
    }

    if (matches.length === 0) return { removed: [], candidates: [] }
    if (matches.length > 1) {
      return { removed: [], candidates: matches.map((fact) => fact.topic) }
    }

    const removed = matches[0]
    this.facts = this.facts.filter((fact) => fact.id !== removed.id)
    this.schedulePersist()
    return { removed: [{ ...removed }], candidates: [] }
  }

  async clear(): Promise<void> {
    this.facts = []
    this.episodes = []
    await this.schedulePersist()
  }

  private pruneFacts(): void {
    if (this.facts.length <= MEMORY_MAX_FACTS) return
    const pinned = this.facts.filter((fact) => fact.pinned)
    const rest = this.facts
      .filter((fact) => !fact.pinned)
      .sort((left, right) => left.updatedAt - right.updatedAt)
    const keepRest = rest.slice(-(MEMORY_MAX_FACTS - pinned.length))
    this.facts = [...keepRest, ...pinned]
  }

  private schedulePersist(): Promise<void> {
    this.saveChain = this.saveChain.then(() => this.persist()).catch(() => undefined)
    return this.saveChain
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporaryPath = join(dirname(this.filePath), `memory-${process.pid}-${randomUUID()}.tmp`)
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify({ version: 1, facts: this.facts, episodes: this.episodes }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      await rename(temporaryPath, this.filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
