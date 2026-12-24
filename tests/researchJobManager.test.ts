import { describe, expect, it, vi } from 'vitest'

import {
  ResearchJobManager,
  extractReadableText,
  fetchPageText,
} from '../src/main/researchJobManager'
import type { ResearchReasoner, ResearchReflection } from '../src/main/researchReasoner'
import type { SearchProvider, SearchResponse } from '../src/main/searchProvider'

function result(title: string, url: string, snippet = '') {
  return { title, url, snippet }
}

const RESULTS: Record<string, ReturnType<typeof result>[]> = {
  'q one': [
    result('Source A', 'https://a.example/one', 'Alpha snippet'),
    result('Source B', 'https://b.example/two', 'Beta snippet'),
  ],
  'q two': [
    result('Source B', 'https://b.example/two', 'Beta snippet'),
    result('Source C', 'https://c.example/three', 'Gamma snippet'),
  ],
  'follow up': [result('Source D', 'https://a.example/four', 'Delta snippet')],
}

function htmlPage(url: string): Response {
  return new Response(
    `<html><head><script>evil()</script><style>p{}</style></head><body><p>Readable page for ${url} &amp; more.</p></body></html>`,
    { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
  )
}

function setup(overrides: {
  search?: SearchProvider['search']
  plan?: string[]
  reflect?: ResearchReflection
  synthesize?: { report: string; summary: string }
  fetchHtml?: boolean
} = {}) {
  const search = vi.fn<SearchProvider['search']>().mockImplementation(async (query) => {
    if (overrides.search) return overrides.search(query)
    return { results: RESULTS[query] ?? [], pageText: '' }
  })
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (overrides.fetchHtml === false) {
      return new Response('not html', { status: 200, headers: { 'content-type': 'application/pdf' } })
    }
    return htmlPage(String(input))
  })
  const reasoner: ResearchReasoner = {
    plan: vi.fn().mockResolvedValue(overrides.plan ?? ['q one', 'q two']),
    reflect: vi.fn().mockResolvedValue(overrides.reflect ?? { moreQueries: ['follow up'] }),
    synthesize: vi.fn().mockResolvedValue(
      overrides.synthesize ?? {
        report: 'Report body with citations [1] and [2].',
        summary: 'Short spoken summary.',
      },
    ),
  }
  const saveReport = vi.fn(async (filename: string, content: string) => {
    void content
    return `C:\\reports\\${filename}`
  })
  const memory = { rememberFact: vi.fn() }
  const updates: Array<{ status: string; stage: string }> = []
  const manager = new ResearchJobManager({
    searchProvider: { search },
    reasoner,
    fetchImpl,
    saveReport,
    memory,
    createId: () => 'job-1',
    onUpdate: (progress) => updates.push({ status: progress.status, stage: progress.stage }),
  })
  return { manager, search, fetchImpl, reasoner, saveReport, memory, updates }
}

describe('ResearchJobManager', () => {
  it('plans, searches several queries, reads pages, reflects on gaps and writes a cited report', async () => {
    const { manager, search, fetchImpl, reasoner, saveReport, memory, updates } = setup()

    const started = manager.start('long-running topic research', { maxQueries: 4, maxPages: 4 })
    expect(started).toMatchObject({ id: 'job-1', status: 'running', stage: 'planning' })

    const finished = await manager.wait('job-1')

    expect(finished.status).toBe('completed')
    expect(finished.stage).toBe('done')
    expect(finished.summary).toBe('Short spoken summary.')
    expect(finished.pagesRead).toBe(4)
    expect(finished.sourcesFound).toBe(4)
    expect(finished.sources?.map((source) => source.url)).toEqual([
      'https://a.example/one',
      'https://b.example/two',
      'https://c.example/three',
      'https://a.example/four',
    ])
    expect(finished.queries).toEqual([
      'q one',
      'q two',
      'long-running topic research',
      'follow up',
    ])
    expect(search).toHaveBeenCalledTimes(4)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(reasoner.reflect).toHaveBeenCalledOnce()
    expect(reasoner.synthesize).toHaveBeenCalledOnce()

    // The digest passed to synthesis contains deduplicated, numbered sources with page excerpts.
    const synthesizeCall = (reasoner.synthesize as ReturnType<typeof vi.fn>).mock.calls[0]
    const digest = String(synthesizeCall[1])
    expect(digest).toContain('[1] Source A')
    expect(digest).toContain('Readable page for https://a.example/one & more.')
    expect(digest).not.toContain('evil()')

    expect(saveReport).toHaveBeenCalledOnce()
    const [filename, content] = saveReport.mock.calls[0]
    expect(filename).toMatch(/^research-long-running-topic-research-.*\.md$/)
    expect(content).toContain('# Research: long-running topic research')
    expect(content).toContain('Report body with citations [1] and [2].')
    expect(content).toContain('## Sources')
    expect(content).toContain('1. [Source A](https://a.example/one)')
    expect(finished.reportPath).toContain(filename)

    expect(memory.rememberFact).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'Research: long-running topic research',
        tags: ['research'],
        content: expect.stringContaining('Short spoken summary.'),
      }),
    )
    const stages = new Set(updates.map((update) => update.stage))
    expect(stages).toEqual(
      new Set(['planning', 'searching', 'reading', 'reflecting', 'synthesizing', 'done']),
    )
    expect(updates.at(-1)).toEqual({ status: 'completed', stage: 'done' })
  })

  it('limits page reads per domain and still completes with deduplicated sources', async () => {
    const sameSite = [
      result('A1', 'https://same.example/1'),
      result('A2', 'https://same.example/2'),
      result('A3', 'https://same.example/3'),
      result('Other', 'https://other.example/1'),
    ]
    const { manager, fetchImpl } = setup({
      plan: ['q one'],
      reflect: { moreQueries: [] },
      search: async () => ({ results: sameSite, pageText: '' }),
    })

    manager.start('domain diversity', { maxQueries: 1, maxPages: 3 })
    const finished = await manager.wait('job-1')

    expect(finished.status).toBe('completed')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    const hosts = fetchImpl.mock.calls.map(([url]) => new URL(String(url)).hostname)
    expect(hosts.filter((host) => host === 'same.example')).toHaveLength(2)
    expect(hosts).toContain('other.example')
  })

  it('falls back to a source list report when synthesis is unavailable', async () => {
    const { manager, reasoner, saveReport } = setup()
    ;(reasoner.synthesize as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('model unavailable'),
    )

    manager.start('fallback research', { maxQueries: 2, maxPages: 2 })
    const finished = await manager.wait('job-1')

    expect(finished.status).toBe('completed')
    expect(finished.summary).toContain('could not generate a full synthesis')
    expect(saveReport).toHaveBeenCalledOnce()
    const content = saveReport.mock.calls[0][1]
    expect(content).toContain('Source A')
    expect(content).toContain('## Sources')
  })

  it('fails cleanly when search returns no results instead of inventing a report', async () => {
    const { manager, saveReport, memory } = setup({
      plan: [],
      search: async () => ({ results: [], pageText: '' }),
    })

    manager.start('nothing found', { maxQueries: 1, maxPages: 2 })
    const finished = await manager.wait('job-1')

    expect(finished.status).toBe('failed')
    expect(finished.error).toContain('No readable web results')
    expect(saveReport).not.toHaveBeenCalled()
    expect(memory.rememberFact).not.toHaveBeenCalled()
  })

  it('pauses at a fork for human input and resumes with the decision', async () => {
    const { manager, reasoner, search, saveReport, memory, updates } = setup({ plan: ['q one'] })
    const question = {
      text: 'Evidence is thin on X. Broaden to include Y?',
      options: ['Broaden to include Y', 'Keep current scope'],
    }
    const reflect = vi
      .fn<ResearchReasoner['reflect']>()
      .mockResolvedValueOnce({ moreQueries: [], question })
      .mockResolvedValueOnce({ moreQueries: ['follow up'] })
    reasoner.reflect = reflect

    manager.start('hitl topic', { maxQueries: 3, maxPages: 2 })
    await vi.waitFor(() => expect(manager.get('job-1')?.status).toBe('awaiting_input'))

    const waiting = manager.get('job-1')
    expect(waiting).toMatchObject({
      status: 'awaiting_input',
      stage: 'awaiting_input',
      question: question.text,
      options: question.options,
    })
    expect(updates.some((update) => update.status === 'awaiting_input')).toBe(true)
    expect(search).toHaveBeenCalledTimes(2) // q one + topic
    expect(reasoner.synthesize).not.toHaveBeenCalled()
    expect(saveReport).not.toHaveBeenCalled()

    const resumed = manager.answer('job-1', 'Broaden to include Y')
    expect(resumed).toMatchObject({ status: 'running', stage: 'reflecting' })
    expect(manager.answer('job-1', 'again')).toBeNull()
    expect(manager.answer(undefined, 'again')).toBeNull()

    const finished = await manager.wait('job-1')

    expect(finished.status).toBe('completed')
    expect(finished.decisions).toEqual([
      { question: question.text, answer: 'Broaden to include Y' },
    ])
    expect(reflect).toHaveBeenCalledTimes(2)
    expect(reflect.mock.calls[1][3]).toEqual({
      context: 'Broaden to include Y',
      allowQuestion: false,
    })
    expect(search).toHaveBeenCalledWith('follow up')
    expect(finished.sourcesFound).toBeGreaterThan(0)
    expect(memory.rememberFact).toHaveBeenCalled()
    expect(saveReport).toHaveBeenCalledOnce()
    const digest = String((reasoner.synthesize as ReturnType<typeof vi.fn>).mock.calls[0][1])
    expect(digest).toContain('User decisions during this research')
    expect(digest).toContain('Broaden to include Y')
  })

  it('cancels a job that is waiting for human input', async () => {
    const { manager, reasoner, saveReport } = setup({ plan: ['q one'] })
    reasoner.reflect = vi.fn().mockResolvedValue({
      moreQueries: [],
      question: { text: 'Pick a direction?', options: ['A', 'B'] },
    })

    manager.start('waiting topic', { maxQueries: 2, maxPages: 1 })
    await vi.waitFor(() => expect(manager.get('job-1')?.status).toBe('awaiting_input'))

    const cancelled = manager.cancel()
    expect(cancelled?.status).toBe('cancelled')

    const finished = await manager.wait('job-1')
    expect(finished.status).toBe('cancelled')
    expect(reasoner.synthesize).not.toHaveBeenCalled()
    expect(saveReport).not.toHaveBeenCalled()
  })

  it('cancels an in-flight job without synthesizing or saving', async () => {
    let release!: (value: SearchResponse) => void
    const pending = new Promise<SearchResponse>((resolve) => {
      release = resolve
    })
    const { manager, reasoner, saveReport } = setup({
      search: () => pending,
      plan: ['slow query'],
    })

    manager.start('cancel me', { maxQueries: 1 })
    await vi.waitFor(() => expect(manager.get('job-1')?.stage).toBe('searching'))

    const cancelled = manager.cancel('job-1')
    expect(cancelled?.status).toBe('cancelled')

    release({ results: [], pageText: '' })
    const finished = await manager.wait('job-1')
    expect(finished.status).toBe('cancelled')
    expect(reasoner.synthesize).not.toHaveBeenCalled()
    expect(saveReport).not.toHaveBeenCalled()
  })
})

describe('research page extraction', () => {
  it('strips scripts and styles and decodes HTML entities', () => {
    const text = extractReadableText(
      '<html><head><style>x</style><script>alert(1)</script></head><body><h1>Lagos &amp; Nigeria</h1><p>Weather&nbsp;today &#x27;is&#x27; warm.</p></body></html>',
    )
    expect(text).toContain('Lagos & Nigeria')
    expect(text).toContain('Weather today \'is\' warm.')
    expect(text).not.toContain('alert')
    expect(text).not.toContain('x')
  })

  it('skips non-text responses and failed requests', async () => {
    expect(
      await fetchPageText(
        'https://example.com/file.pdf',
        vi.fn<typeof fetch>().mockResolvedValue(
          new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } }),
        ),
      ),
    ).toBeNull()
    expect(
      await fetchPageText(
        'https://example.com/missing',
        vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 })),
      ),
    ).toBeNull()
  })
})
