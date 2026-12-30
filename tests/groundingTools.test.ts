import { describe, expect, it, vi } from 'vitest'

import { GroundingTools } from '../src/main/groundingTools'

describe('GroundingTools', () => {
  it('only exposes tools whose dependencies exist', () => {
    const empty = new GroundingTools()
    expect(empty.toOpenAiTools()).toEqual([])

    const contactsOnly = new GroundingTools({
      contacts: { findContacts: vi.fn() },
    })
    expect(contactsOnly.toOpenAiTools().map((tool) => tool.function.name)).toEqual([
      'find_contacts',
    ])
    expect(contactsOnly.has('find_contacts')).toBe(true)
    expect(contactsOnly.has('search_files')).toBe(false)
  })

  it('returns real contact candidates so the model can pick one', async () => {
    const tools = new GroundingTools({
      contacts: {
        findContacts: vi.fn().mockResolvedValue({
          candidates: [
            { id: '1', name: 'Mi Princesa', detail: 'Telegram contact' },
            { id: '2', name: 'Mi Princesa Work', detail: 'Telegram contact' },
          ],
        }),
      },
    })

    const output = JSON.parse(await tools.run('find_contacts', { alias: 'mi princesa' }))
    expect(output.candidates).toEqual([
      { name: 'Mi Princesa', detail: 'Telegram contact' },
      { name: 'Mi Princesa Work', detail: 'Telegram contact' },
    ])
  })

  it('forgets a matching memory and reports ambiguous candidates', async () => {
    const forgetFact = vi
      .fn()
      .mockReturnValueOnce({
        removed: [{ topic: 'Mana Bolt analysis', content: 'Lower the cost.' }],
        candidates: [],
      })
      .mockReturnValueOnce({ removed: [], candidates: ['Mana Bolt analysis', 'Mana Bolt cost'] })
    const tools = new GroundingTools({ memory: { forgetFact } })

    expect(tools.toOpenAiTools().map((tool) => tool.function.name)).toContain('forget_memory')

    const removed = JSON.parse(await tools.run('forget_memory', { query: 'mana bolt analysis' }))
    expect(forgetFact).toHaveBeenCalledWith('mana bolt analysis')
    expect(removed).toMatchObject({
      removed: true,
      topics: ['Mana Bolt analysis'],
    })

    const ambiguous = JSON.parse(await tools.run('forget_memory', { query: 'mana bolt' }))
    expect(ambiguous).toMatchObject({
      removed: false,
      candidates: ['Mana Bolt analysis', 'Mana Bolt cost'],
    })
    expect(ambiguous.note).toContain('which one')
  })

  it('reports the spelling that actually matched after a retry', async () => {
    const tools = new GroundingTools({
      contacts: {
        findContacts: vi.fn().mockResolvedValue({
          candidates: [{ id: '1', name: 'Mi Princesa', detail: 'Telegram contact' }],
          matchedQuery: 'Mi Princesa',
        }),
      },
    })

    const output = JSON.parse(await tools.run('find_contacts', { alias: 'Mi Princessa' }))
    expect(output.query).toBe('Mi Princesa')
    expect(output.candidates).toEqual([{ name: 'Mi Princesa', detail: 'Telegram contact' }])
  })

  it('tells the model not to invent a contact when the search is empty', async () => {
    const tools = new GroundingTools({
      contacts: {
        findContacts: vi.fn().mockResolvedValue({
          candidates: [],
          message: 'No Telegram contact matching "cybel" was found.',
        }),
      },
    })

    const output = JSON.parse(await tools.run('find_contacts', { alias: 'cybel' }))
    expect(output.candidates).toEqual([])
    expect(output.note).toContain('No Telegram contact matching')
  })

  it('requires a query for file search and returns validated paths', async () => {
    const search = vi.fn().mockResolvedValue([
      { name: 'notes.txt', path: 'C:\\Work\\notes.txt', score: 0.95 },
    ])
    const tools = new GroundingTools({ files: { search } })

    expect(JSON.parse(await tools.run('search_files', {}))).toEqual({
      error: 'A search query is required.',
    })

    const output = JSON.parse(await tools.run('search_files', { query: 'notes' }))
    expect(output.files).toEqual([{ name: 'notes.txt', path: 'C:\\Work\\notes.txt', score: 0.95 }])
    expect(search).toHaveBeenCalledWith('notes')
  })

  it('lists open windows and agent sessions', async () => {
    const tools = new GroundingTools({
      windows: {
        listOpenWindows: vi.fn().mockResolvedValue([
          { id: 'Telegram', name: 'Telegram', detail: 'Telegram (266)' },
        ]),
      },
      sessions: {
        listSessions: vi.fn().mockResolvedValue([
          { title: 'Fire and Mana Bolt implementation progress', project: 'jarvis' },
        ]),
      },
    })

    expect(JSON.parse(await tools.run('list_open_windows', {}))).toEqual({
      windows: [{ name: 'Telegram', detail: 'Telegram (266)' }],
    })
    expect(JSON.parse(await tools.run('list_agent_sessions', {}))).toEqual({
      sessions: [{ title: 'Fire and Mana Bolt implementation progress', project: 'jarvis' }],
    })
  })

  it('reads recent chat history with sender direction preserved', async () => {
    const readRecentMessages = vi.fn().mockResolvedValue({
      contact: 'Mi Princesa',
      messages: [
        { direction: 'them', sender: 'Mi Princesa', text: 'How do you feel about her?', when: '13:58' },
        { direction: 'me', sender: 'You', text: 'She is a good coworker.', when: '13:59' },
        { direction: 'them', sender: 'Mi Princesa', text: 'Okay.', when: '14:00' },
      ],
    })
    const tools = new GroundingTools({ history: { readRecentMessages } })

    expect(tools.toOpenAiTools().map((tool) => tool.function.name)).toContain('read_last_messages')

    const output = JSON.parse(
      await tools.run('read_last_messages', { recipient: 'Mi Princesa', count: 3 }),
    )
    expect(readRecentMessages).toHaveBeenCalledWith('Mi Princesa', 3)
    expect(output.contact).toBe('Mi Princesa')
    expect(output.messages[0]).toMatchObject({
      from: 'contact',
      sender: 'Mi Princesa',
      text: 'How do you feel about her?',
    })
    expect(output.messages[1]).toMatchObject({ from: 'user', sender: 'You' })
  })

  it('clamps the history count and asks the model not to assume missing context', async () => {
    const readRecentMessages = vi.fn().mockResolvedValue({ contact: 'Mi Princesa', messages: [] })
    const tools = new GroundingTools({ history: { readRecentMessages } })

    const output = JSON.parse(
      await tools.run('read_last_messages', { recipient: 'Mi Princesa', count: 99 }),
    )
    expect(readRecentMessages).toHaveBeenCalledWith('Mi Princesa', 5)
    expect(output.note).toContain('Ask the user instead of assuming context')
  })

  it('saves and searches durable long-term memory through tools', async () => {
    const rememberFact = vi.fn()
    const search = vi.fn().mockReturnValue([
      {
        kind: 'fact',
        topic: 'Mana Bolt analysis',
        content: 'Lower the mana cost or raise damage.',
        at: Date.UTC(2026, 11, 1),
      },
    ])
    const tools = new GroundingTools({ memory: { rememberFact, search } })

    expect(tools.toOpenAiTools().map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['remember_memory', 'search_memory']),
    )

    const saved = JSON.parse(
      await tools.run('remember_memory', {
        topic: 'Mana Bolt analysis',
        content: 'Lower the mana cost or raise damage.',
        aliases: ['mana bolt'],
      }),
    )
    expect(saved).toMatchObject({ ok: true, saved: true })
    expect(rememberFact).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'Mana Bolt analysis',
        aliases: ['mana bolt'],
        tags: ['agent'],
      }),
    )

    const recalled = JSON.parse(await tools.run('search_memory', { query: 'mana bolt' }))
    expect(search).toHaveBeenCalledWith('mana bolt', 6)
    expect(recalled.matches[0]).toMatchObject({
      kind: 'fact',
      topic: 'Mana Bolt analysis',
      date: '2026-12-01',
    })
  })

  it('resolves a remembered contact alias and remembers newly learned spellings', async () => {
    const findContacts = vi.fn().mockResolvedValue({
      candidates: [{ id: '1', name: 'Mi Princesa', detail: 'Telegram contact' }],
      matchedQuery: 'Mi Princesa',
    })
    const rememberContactAlias = vi.fn()
    const resolveAlias = vi.fn().mockReturnValue({ canonical: 'Mi Princesa' })
    const tools = new GroundingTools({
      contacts: { findContacts },
      memory: { resolveAlias, rememberContactAlias },
    })

    const output = JSON.parse(await tools.run('find_contacts', { alias: 'Mi Princessa' }))
    expect(findContacts).toHaveBeenCalledWith('Mi Princesa')
    expect(output.query).toBe('Mi Princesa')
    expect(rememberContactAlias).toHaveBeenCalledWith('Mi Princessa', 'Mi Princesa')
  })

  it('starts, checks and cancels background research jobs', async () => {
    const job = {
      id: 'job-1',
      topic: 'long-running research',
      status: 'running' as const,
      stage: 'planning' as const,
      detail: 'Planning research questions',
      queries: [] as string[],
      queriesDone: 0,
      pagesRead: 0,
      sourcesFound: 0,
      startedAt: 1,
      updatedAt: 1,
    }
    const research = {
      start: vi.fn().mockReturnValue(job),
      get: vi.fn().mockReturnValue({
        ...job,
        status: 'completed',
        stage: 'done',
        summary: 'Short summary.',
        report: '# Research report',
        reportPath: 'C:\\reports\\research.md',
      }),
      cancel: vi.fn().mockReturnValue({
        ...job,
        status: 'cancelled',
        stage: 'cancelled',
        detail: 'Research cancelled.',
      }),
      answer: vi.fn().mockReturnValue({
        ...job,
        status: 'running',
        stage: 'reflecting',
        detail: 'Applying your decision',
      }),
    }
    const tools = new GroundingTools({ research })

    expect(tools.toOpenAiTools().map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['start_research_job', 'get_research_status', 'cancel_research_job']),
    )

    const started = JSON.parse(
      await tools.run('start_research_job', { topic: 'long-running research', depth: 'deep' }),
    )
    expect(research.start).toHaveBeenCalledWith('long-running research', {
      maxQueries: 8,
      maxPages: 10,
    })
    expect(started).toMatchObject({
      started: true,
      jobId: 'job-1',
      status: 'running',
      note: expect.stringContaining('background'),
    })

    const status = JSON.parse(await tools.run('get_research_status', {}))
    expect(research.get).toHaveBeenCalledWith(undefined)
    expect(status.job).toMatchObject({
      status: 'completed',
      summary: 'Short summary.',
      reportPath: 'C:\\reports\\research.md',
    })

    const report = JSON.parse(await tools.run('get_research_report', {}))
    expect(report).toMatchObject({
      topic: 'long-running research',
      report: '# Research report',
      summary: 'Short summary.',
      reportPath: 'C:\\reports\\research.md',
    })

    const cancelled = JSON.parse(await tools.run('cancel_research_job', { jobId: 'job-1' }))
    expect(research.cancel).toHaveBeenCalledWith('job-1')
    expect(cancelled).toMatchObject({ cancelled: true, job: { status: 'cancelled' } })
  })

  it('relays a waiting research question and resumes with the user answer', async () => {
    const waiting = {
      id: 'job-1',
      topic: 'hitl topic',
      status: 'awaiting_input' as const,
      stage: 'awaiting_input' as const,
      detail: 'Waiting for your answer',
      queries: ['q1'],
      queriesDone: 1,
      pagesRead: 1,
      sourcesFound: 2,
      startedAt: 1,
      updatedAt: 1,
      question: 'Broaden to include Y?',
      options: ['Broaden', 'Keep scope'],
    }
    const research = {
      start: vi.fn(),
      get: vi.fn().mockReturnValue(waiting),
      cancel: vi.fn(),
      answer: vi.fn().mockReturnValue({
        ...waiting,
        status: 'running',
        stage: 'reflecting',
        detail: 'Applying your decision',
        question: undefined,
        options: undefined,
      }),
    }
    const tools = new GroundingTools({ research })

    const status = JSON.parse(await tools.run('get_research_status', {}))
    expect(status.note).toContain('waiting for the user')
    expect(status.job).toMatchObject({
      status: 'awaiting_input',
      question: 'Broaden to include Y?',
      options: ['Broaden', 'Keep scope'],
    })

    const answered = JSON.parse(await tools.run('answer_research_job', { answer: 'Broaden' }))
    expect(research.answer).toHaveBeenCalledWith(undefined, 'Broaden')
    expect(answered).toMatchObject({
      answered: true,
      job: { status: 'running', stage: 'reflecting' },
    })
  })

  it('converts a dependency failure into a tool error instead of throwing', async () => {
    const tools = new GroundingTools({
      contacts: { findContacts: vi.fn().mockRejectedValue(new Error('Telegram is not running.')) },
    })

    const output = JSON.parse(await tools.run('find_contacts', { alias: 'cybel' }))
    expect(output).toEqual({ error: 'Telegram is not running.' })
  })
})
