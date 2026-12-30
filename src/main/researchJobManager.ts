import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type {
  ResearchDecision,
  ResearchJobProgress,
  ResearchSource,
  ResearchStage,
} from '../shared/research'
import type { AgentTrace } from './agentTrace'
import type {
  ResearchReasoner,
  ResearchReflection,
  ResearchSynthesis,
} from './researchReasoner'
import { decodeHtmlEntities, type SearchProvider } from './searchProvider'

const DEFAULT_MAX_QUERIES = 5
const DEFAULT_MAX_PAGES = 6
const DEFAULT_MAX_DURATION_MS = 5 * 60_000
const PAGE_TIMEOUT_MS = 12_000
const MAX_PAGES_PER_DOMAIN = 2
const MAX_SOURCES = 12
const MAX_EXCERPT_CHARS = 3_500
const MAX_DIGEST_CHARS = 14_000
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface ResearchMemorySink {
  rememberFact(input: {
    topic: string
    content: string
    aliases?: string[]
    tags?: string[]
    pinned?: boolean
  }): unknown
}

export interface ResearchJobManagerDeps {
  searchProvider: SearchProvider
  reasoner: ResearchReasoner
  saveReport: (filename: string, content: string) => Promise<string>
  fetchImpl?: typeof fetch
  memory?: ResearchMemorySink
  onUpdate?: (progress: ResearchJobProgress) => void
  trace?: AgentTrace
  now?: () => number
  createId?: () => string
}

export interface ResearchJobOptions {
  maxQueries?: number
  maxPages?: number
  maxDurationMs?: number
}

interface CollectedSource {
  source: ResearchSource
  snippets: string[]
  excerpts: string[]
}

interface JobRecord {
  progress: ResearchJobProgress
  controller: AbortController
  cancelled: boolean
  done: Promise<ResearchJobProgress>
  resolveDone: (progress: ResearchJobProgress) => void
  answerResolver?: (answer: string) => void
  answerRejecter?: (reason: Error) => void
}

class ResearchCancelled extends Error {
  constructor() {
    super('Research cancelled.')
    this.name = 'ResearchCancelled'
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

function slug(value: string): string {
  const result = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return result || 'topic'
}

function normalizeUrl(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function uniqueQueries(values: string[], limit: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim().replace(/\s+/g, ' ').slice(0, 220)
    if (trimmed.length < 2) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
    if (result.length >= limit) break
  }
  return result
}

export function extractReadableText(html: string): string {
  const withoutScripts = html
    .slice(0, 500_000)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|header|footer|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(withoutScripts)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

export async function fetchPageText(
  url: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) return null
    signal.addEventListener('abort', onAbort, { once: true })
  }
  const timeout = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: controller.signal,
    })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
      return null
    }
    const raw = (await response.text()).slice(0, 500_000)
    const text = extractReadableText(raw)
    return text.length > 0 ? text.slice(0, MAX_EXCERPT_CHARS) : null
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
}

export function createReportSaver(
  directory: string,
): (filename: string, content: string) => Promise<string> {
  return async (filename, content) => {
    await mkdir(directory, { recursive: true })
    const path = join(directory, filename)
    await writeFile(path, content, { encoding: 'utf8' })
    return path
  }
}

export class ResearchJobManager {
  private readonly jobs = new Map<string, JobRecord>()
  private readonly order: string[] = []
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly createId: () => string

  constructor(private readonly deps: ResearchJobManagerDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.now = deps.now ?? Date.now
    this.createId = deps.createId ?? randomUUID
  }

  start(topic: string, options: ResearchJobOptions = {}): ResearchJobProgress {
    const trimmed = topic.trim().slice(0, 400)
    if (!trimmed) throw new Error('A research topic is required.')
    const now = this.now()
    let resolveDone!: (progress: ResearchJobProgress) => void
    const done = new Promise<ResearchJobProgress>((resolve) => {
      resolveDone = resolve
    })
    const progress: ResearchJobProgress = {
      id: this.createId(),
      topic: trimmed,
      status: 'running',
      stage: 'planning',
      detail: 'Planning research questions',
      queries: [],
      queriesDone: 0,
      pagesRead: 0,
      sourcesFound: 0,
      startedAt: now,
      updatedAt: now,
    }
    const record: JobRecord = {
      progress,
      controller: new AbortController(),
      cancelled: false,
      done,
      resolveDone,
    }
    this.jobs.set(progress.id, record)
    this.order.push(progress.id)
    this.emit(record)
    void this.run(record, options)
    return this.snapshot(progress)
  }

  get(jobId?: string): ResearchJobProgress | null {
    const record = jobId ? this.jobs.get(jobId) : this.latestRecord()
    return record ? this.snapshot(record.progress) : null
  }

  list(): ResearchJobProgress[] {
    return [...this.order].reverse().map((id) => this.snapshot(this.jobs.get(id)!.progress))
  }

  cancel(jobId?: string): ResearchJobProgress | null {
    const record = jobId ? this.jobs.get(jobId) : this.latestActiveRecord()
    if (!record) return null
    if (record.progress.status === 'running' || record.progress.status === 'awaiting_input') {
      record.cancelled = true
      record.controller.abort()
      const rejecter = record.answerRejecter
      record.answerResolver = undefined
      record.answerRejecter = undefined
      record.progress.status = 'cancelled'
      record.progress.stage = 'cancelled'
      record.progress.detail = 'Research cancelled.'
      record.progress.question = undefined
      record.progress.options = undefined
      record.progress.updatedAt = this.now()
      if (rejecter) rejecter(new ResearchCancelled())
      this.emit(record)
      record.resolveDone(this.snapshot(record.progress))
    }
    return this.snapshot(record.progress)
  }

  /**
   * Supplies the user's answer to the latest (or specified) research job that
   * is waiting at a HITL checkpoint and resumes it.
   */
  answer(jobId: string | undefined, answer: string): ResearchJobProgress | null {
    const record = jobId ? this.jobs.get(jobId) : this.latestAwaitingRecord()
    if (!record) return null
    if (record.progress.status !== 'awaiting_input' || !record.answerResolver) return null
    const text = answer.trim().slice(0, 1_000)
    if (!text) return null

    const resolver = record.answerResolver
    record.answerResolver = undefined
    record.answerRejecter = undefined
    record.progress.decisions = [
      ...(record.progress.decisions ?? []),
      { question: record.progress.question ?? '', answer: text },
    ]
    record.progress.question = undefined
    record.progress.options = undefined
    record.progress.status = 'running'
    record.progress.stage = 'reflecting'
    record.progress.detail = 'Applying your decision'
    record.progress.updatedAt = this.now()
    this.emit(record)
    resolver(text)
    return this.snapshot(record.progress)
  }

  wait(jobId: string): Promise<ResearchJobProgress> {
    const record = this.jobs.get(jobId)
    return record ? record.done : Promise.resolve(this.get(jobId) ?? this.emptySnapshot(jobId))
  }

  private emptySnapshot(jobId: string): ResearchJobProgress {
    return {
      id: jobId,
      topic: '',
      status: 'failed',
      stage: 'failed',
      detail: 'Research job not found.',
      error: 'Research job not found.',
      queries: [],
      queriesDone: 0,
      pagesRead: 0,
      sourcesFound: 0,
      startedAt: this.now(),
      updatedAt: this.now(),
    }
  }

  private latestRecord(): JobRecord | null {
    for (let index = this.order.length - 1; index >= 0; index -= 1) {
      const record = this.jobs.get(this.order[index])
      if (record) return record
    }
    return null
  }

  private latestActiveRecord(): JobRecord | null {
    for (let index = this.order.length - 1; index >= 0; index -= 1) {
      const record = this.jobs.get(this.order[index])
      if (
        record?.progress.status === 'running' ||
        record?.progress.status === 'awaiting_input'
      ) {
        return record
      }
    }
    return null
  }

  private latestAwaitingRecord(): JobRecord | null {
    for (let index = this.order.length - 1; index >= 0; index -= 1) {
      const record = this.jobs.get(this.order[index])
      if (record?.progress.status === 'awaiting_input') return record
    }
    return null
  }

  private snapshot(progress: ResearchJobProgress): ResearchJobProgress {
    return {
      ...progress,
      queries: [...progress.queries],
      sources: progress.sources ? progress.sources.map((source) => ({ ...source })) : undefined,
      options: progress.options ? [...progress.options] : undefined,
      decisions: progress.decisions ? progress.decisions.map((entry) => ({ ...entry })) : undefined,
    }
  }

  private emit(record: JobRecord): void {
    const snapshot = this.snapshot(record.progress)
    this.deps.onUpdate?.(snapshot)
    this.deps.trace?.record({
      type: 'research',
      jobId: snapshot.id,
      at: this.now(),
      status: snapshot.status,
      stage: snapshot.stage,
      detail: snapshot.detail,
      queriesDone: snapshot.queriesDone,
      pagesRead: snapshot.pagesRead,
      sourcesFound: snapshot.sourcesFound,
    })
  }

  private setStage(record: JobRecord, stage: ResearchStage, detail: string): void {
    if (record.progress.status !== 'running') return
    record.progress.stage = stage
    record.progress.detail = detail
    record.progress.updatedAt = this.now()
    this.emit(record)
  }

  private finish(record: JobRecord, progress: ResearchJobProgress): void {
    record.progress = progress
    this.emit(record)
    record.resolveDone(this.snapshot(progress))
  }

  private async run(record: JobRecord, options: ResearchJobOptions): Promise<void> {
    const progress = record.progress
    const signal = record.controller.signal
    const maxQueries = clamp(options.maxQueries ?? DEFAULT_MAX_QUERIES, 1, 8)
    const maxPages = clamp(options.maxPages ?? DEFAULT_MAX_PAGES, 0, MAX_SOURCES)
    const maxDuration = clamp(
      options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS,
      10_000,
      15 * 60_000,
    )
    let deadline = progress.startedAt + maxDuration
    const sources = new Map<string, CollectedSource>()
    const queried = new Set<string>()
    const readUrls = new Set<string>()
    const decisions: ResearchDecision[] = []
    let pagesRead = 0

    const check = () => {
      if (record.cancelled || signal.aborted) throw new ResearchCancelled()
      if (this.now() > deadline) throw new Error('Research timed out before it finished.')
    }

    const flushSearchProgress = () => {
      progress.sourcesFound = sources.size
      progress.updatedAt = this.now()
    }

    const searchQueries = async (queries: string[]) => {
      for (const query of queries) {
        check()
        const key = query.toLowerCase()
        if (queried.has(key)) continue
        queried.add(key)
        let response
        try {
          response = await this.deps.searchProvider.search(query)
        } catch {
          progress.queriesDone += 1
          progress.updatedAt = this.now()
          this.setStage(
            record,
            'searching',
            `Searched ${progress.queriesDone}/${progress.queries.length} queries · ${sources.size} sources`,
          )
          continue
        }
        for (const result of response.results.slice(0, 6)) {
          const url = normalizeUrl(result.url)
          if (!url) continue
          const snippet = result.snippet.trim()
          const existing = sources.get(url)
          if (existing) {
            if (snippet && !existing.snippets.includes(snippet)) existing.snippets.push(snippet)
            continue
          }
          if (sources.size >= MAX_SOURCES * 2) continue
          sources.set(url, {
            source: { title: result.title.trim() || url, url },
            snippets: snippet ? [snippet] : [],
            excerpts: [],
          })
        }
        progress.queriesDone += 1
        flushSearchProgress()
        this.setStage(
          record,
          'searching',
          `Searched ${progress.queriesDone}/${progress.queries.length} queries · ${sources.size} sources`,
        )
      }
    }

    const readPages = async (limit: number) => {
      if (limit <= 0) return
      const readPerDomain = new Map<string, number>()
      let read = 0
      for (const source of sources.values()) {
        if (read >= limit) break
        if (readUrls.has(source.source.url)) continue
        check()
        const host = hostOf(source.source.url)
        if ((readPerDomain.get(host) ?? 0) >= MAX_PAGES_PER_DOMAIN) continue
        readUrls.add(source.source.url)
        readPerDomain.set(host, (readPerDomain.get(host) ?? 0) + 1)
        const text = await fetchPageText(source.source.url, this.fetchImpl, signal)
        if (text) {
          source.excerpts.push(text)
          pagesRead += 1
          read += 1
          progress.pagesRead = pagesRead
          progress.updatedAt = this.now()
          this.setStage(
            record,
            'reading',
            `Read ${pagesRead} page${pagesRead === 1 ? '' : 's'} · ${sources.size} sources`,
          )
        }
      }
    }

    try {
      let queries: string[] = []
      try {
        queries = await this.deps.reasoner.plan(progress.topic, signal)
      } catch (error) {
        if (record.cancelled || error instanceof ResearchCancelled) throw new ResearchCancelled()
      }
      queries = uniqueQueries([...queries, progress.topic], maxQueries)
      progress.queries = queries
      progress.updatedAt = this.now()
      this.setStage(record, 'searching', `Searching ${queries.length} queries`)
      await searchQueries(queries)
      await readPages(maxPages)

      if (sources.size > 0) {
        check()
        this.setStage(record, 'reflecting', 'Reviewing coverage and gaps')
        let reflection: ResearchReflection = { moreQueries: [] }
        try {
          reflection = await this.deps.reasoner.reflect(
            progress.topic,
            this.buildDigest([...sources.values()].slice(0, 8), decisions),
            signal,
          )
        } catch (error) {
          if (record.cancelled || error instanceof ResearchCancelled) throw new ResearchCancelled()
        }

        if (reflection.question) {
          const waitStarted = this.now()
          const answer = await this.pauseForInput(
            record,
            reflection.question.text,
            reflection.question.options,
            signal,
          )
          deadline += this.now() - waitStarted
          decisions.push({ question: reflection.question.text, answer })
          progress.decisions = decisions.map((entry) => ({ ...entry }))
          check()
          this.setStage(record, 'reflecting', 'Applying your decision')
          try {
            reflection = await this.deps.reasoner.reflect(
              progress.topic,
              this.buildDigest([...sources.values()].slice(0, 8), decisions),
              signal,
              { context: answer, allowQuestion: false },
            )
          } catch (error) {
            if (record.cancelled || error instanceof ResearchCancelled) throw new ResearchCancelled()
            reflection = { moreQueries: [] }
          }
        }

        const fresh = uniqueQueries(
          (reflection.moreQueries ?? []).filter((query) => !queried.has(query.toLowerCase())),
          Math.max(0, maxQueries - progress.queries.length),
        )
        if (fresh.length > 0) {
          progress.queries = [...progress.queries, ...fresh]
          progress.updatedAt = this.now()
          this.setStage(record, 'searching', `Searching ${fresh.length} follow-up queries`)
          await searchQueries(fresh)
          await readPages(maxPages - pagesRead)
        }
      }

      check()
      if (sources.size === 0) {
        throw new Error('No readable web results were found for that topic.')
      }

      const collected = [...sources.values()].slice(0, MAX_SOURCES)
      this.setStage(record, 'synthesizing', 'Writing the report')
      let synthesis: ResearchSynthesis
      try {
        synthesis = await this.deps.reasoner.synthesize(
          progress.topic,
          this.buildDigest(collected, decisions),
          collected.map((entry) => entry.source),
          signal,
        )
      } catch (error) {
        if (record.cancelled || error instanceof ResearchCancelled) throw new ResearchCancelled()
        synthesis = this.fallbackSynthesis(progress.topic, collected)
      }

      check()
      const sourceList = collected.map((entry) => entry.source)
      const reportDocument = [
        `# Research: ${progress.topic}`,
        '',
        synthesis.report.trim(),
        '',
        '## Sources',
        '',
        ...sourceList.map((source, index) => `${index + 1}. [${source.title}](${source.url}) — ${source.url}`),
        '',
      ].join('\n')
      const filename = `research-${slug(progress.topic)}-${new Date(this.now()).toISOString().replace(/[:.]/g, '-')}.md`
      let reportPath: string | undefined
      try {
        reportPath = await this.deps.saveReport(filename, reportDocument)
      } catch {
        reportPath = undefined
      }

      try {
        this.deps.memory?.rememberFact({
          topic: `Research: ${progress.topic}`,
          content: `${synthesis.summary}${reportPath ? ` Full report: ${reportPath}` : ''}`.slice(0, 600),
          aliases: [progress.topic],
          tags: ['research'],
        })
      } catch {
        // Memory failure must not discard a completed report.
      }

      this.finish(record, {
        ...progress,
        status: 'completed',
        stage: 'done',
        detail: 'Research complete',
        summary: synthesis.summary,
        report: reportDocument,
        reportPath,
        sources: sourceList,
        queriesDone: progress.queriesDone,
        pagesRead,
        sourcesFound: sourceList.length,
        updatedAt: this.now(),
      })
    } catch (error) {
      if (
        record.cancelled ||
        error instanceof ResearchCancelled ||
        signal.aborted
      ) {
        this.finish(record, {
          ...progress,
          status: 'cancelled',
          stage: 'cancelled',
          detail: 'Research cancelled.',
          pagesRead,
          sourcesFound: sources.size,
          updatedAt: this.now(),
        })
        return
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'The research job failed unexpectedly.'
      this.finish(record, {
        ...progress,
        status: 'failed',
        stage: 'failed',
        detail: 'Research failed',
        error: message,
        pagesRead,
        sourcesFound: sources.size,
        updatedAt: this.now(),
      })
    }
  }

  private pauseForInput(
    record: JobRecord,
    question: string,
    options: string[],
    signal: AbortSignal,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const progress = record.progress
      progress.status = 'awaiting_input'
      progress.stage = 'awaiting_input'
      progress.detail = 'Waiting for your answer'
      progress.question = question
      progress.options = options
      progress.updatedAt = this.now()
      record.answerResolver = resolve
      record.answerRejecter = reject
      const onAbort = () => reject(new ResearchCancelled())
      if (signal.aborted) {
        reject(new ResearchCancelled())
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.emit(record)
    })
  }

  private buildDigest(collected: CollectedSource[], decisions: ResearchDecision[] = []): string {
    const findings = collected
      .map((entry, index) => {
        const snippets = entry.snippets.slice(0, 3).join(' ')
        const excerpt = entry.excerpts.join(' ').slice(0, 1_200)
        return `[${index + 1}] ${entry.source.title}\n${entry.source.url}\n${snippets}\n${excerpt}`.trim()
      })
      .join('\n\n')
    const decisionBlock =
      decisions.length > 0
        ? `\n\nUser decisions during this research:\n${decisions
            .map((entry) => `- Q: ${entry.question}\n  A: ${entry.answer}`)
            .join('\n')}`
        : ''
    return `${findings}${decisionBlock}`.slice(0, MAX_DIGEST_CHARS)
  }

  private fallbackSynthesis(topic: string, collected: CollectedSource[]): ResearchSynthesis {
    const lines = collected.map(
      (entry, index) =>
        `${index + 1}. ${entry.source.title} — ${entry.source.url}\n   ${entry.snippets[0] ?? ''}`.trim(),
    )
    return {
      report:
        `I collected ${collected.length} source${collected.length === 1 ? '' : 's'} about ${topic}, ` +
        `but the synthesis step was unavailable. Here is what was collected:\n\n${lines.join('\n')}`,
      summary:
        `Research on ${topic} finished with ${collected.length} source${collected.length === 1 ? '' : 's'}, ` +
        'but I could not generate a full synthesis. The saved report lists the collected sources.',
    }
  }
}
