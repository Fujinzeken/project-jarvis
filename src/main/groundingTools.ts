import type { ClarificationCandidate } from '../shared/actions'
import type { ResearchJobProgress } from '../shared/research'

export interface GroundingContactFinder {
  findContacts(alias: string): Promise<{
    candidates: ClarificationCandidate[]
    message?: string
    matchedQuery?: string
  }>
}

export interface GroundingWindowLister {
  listOpenWindows(): Promise<ClarificationCandidate[]>
}

export interface GroundingFileSearcher {
  search(query: string, limit?: number): Promise<
    Array<{ name: string; path: string; score: number }>
  >
}

export interface GroundingSessionLister {
  listSessions(): Promise<Array<{ title: string; project?: string }>>
}

export interface GroundingChatHistory {
  readRecentMessages(
    recipient: string,
    count?: number,
  ): Promise<{
    contact: string
    messages: Array<{
      direction: 'me' | 'them'
      sender: string
      text: string
      when?: string
    }>
  }>
}

export interface GroundingMemory {
  rememberFact?(input: {
    topic: string
    content: string
    aliases?: string[]
    canonical?: string
    tags?: string[]
    pinned?: boolean
  }): unknown
  search?(
    query: string,
    limit?: number,
  ): Array<{
    kind: 'fact' | 'episode'
    topic?: string
    content: string
    at: number
  }>
  resolveAlias?(alias: string): { canonical?: string } | undefined
  rememberContactAlias?(alias: string, canonical: string): void
  forgetFact?(query: string): {
    removed: Array<{ topic: string; content: string }>
    candidates: string[]
  }
}

export interface GroundingResearchJobs {
  start(topic: string, options?: { maxQueries?: number; maxPages?: number }): ResearchJobProgress
  get(jobId?: string): ResearchJobProgress | null
  cancel(jobId?: string): ResearchJobProgress | null
  answer(jobId: string | undefined, answer: string): ResearchJobProgress | null
}

export interface GroundingDeps {
  contacts?: GroundingContactFinder
  windows?: GroundingWindowLister
  files?: GroundingFileSearcher
  sessions?: GroundingSessionLister
  history?: GroundingChatHistory
  memory?: GroundingMemory
  research?: GroundingResearchJobs
}

export interface GroundingToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

function objectParameters(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  }
}

function parseText(value: unknown, field: string): string | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const text = record[field]
  return typeof text === 'string' ? text.trim() : null
}

function result(value: unknown): string {
  return JSON.stringify(value)
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function clip(value: string, limit: number): string {
  const trimmed = value.trim()
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

const MAX_RESEARCH_SOURCES = 12

/**
 * Read-only tools the planner can call to resolve a reference before acting.
 * They never mutate the desktop; they only return facts the model can ground on.
 */
export class GroundingTools {
  private readonly schemas: GroundingToolSchema[] = [
    {
      type: 'function',
      function: {
        name: 'find_contacts',
        description:
          'Look up Telegram contacts by name. Call this before send_message to resolve an ambiguous or partial name instead of guessing.',
        parameters: objectParameters({
          alias: { type: 'string', description: 'Contact name or partial name the user said.' },
        }),
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_open_windows',
        description:
          'List the app windows currently open on the desktop. Use this before focus_app or type_text when the target is unclear.',
        parameters: objectParameters({}),
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_files',
        description:
          'Search approved workspace roots for a file or folder by name. Use this before open_path or when the user refers to a file.',
        parameters: objectParameters({
          query: { type: 'string', description: 'File or folder name to search for.' },
        }),
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_agent_sessions',
        description:
          'List OpenCode sessions so a session can be named precisely before open_agent_session.',
        parameters: objectParameters({}),
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_last_messages',
        description:
          'Read the most recent messages in a Telegram chat (default 3, max 5). Use this before composing a reply or resolving a pronoun when the user is responding to something the contact said. Read-only: it never sends a message.',
        parameters: {
          type: 'object',
          properties: {
            recipient: {
              type: 'string',
              description: 'Exact Telegram contact name whose chat should be read.',
            },
            count: {
              type: 'integer',
              minimum: 1,
              maximum: 5,
              description: 'How many recent messages to read. Default 3.',
            },
          },
          required: ['recipient'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_memory',
        description:
          'Search long-term memory (durable facts, names, spellings, preferences, and past sessions) before asking the user to repeat context. Use when the user refers to prior work, a previous analysis, or a topic discussed before.',
        parameters: objectParameters({
          query: {
            type: 'string',
            description: 'Topic, name, or question keywords to recall from long-term memory.',
          },
        }),
      },
    },
    {
      type: 'function',
      function: {
        name: 'remember_memory',
        description:
          'Save a durable fact, spelling correction, name alias, preference, project decision, or conclusion to long-term memory so future sessions can recall it. Never store passwords, API keys or other secrets.',
        parameters: {
          type: 'object',
          properties: {
            topic: {
              type: 'string',
              description: 'Short stable subject, for example "Telegram contact: Mi Princesa" or "Mana Bolt analysis".',
            },
            content: {
              type: 'string',
              description: 'The fact or decision to remember, concise and self-contained.',
            },
            aliases: {
              type: 'array',
              description: 'Other spellings or names that refer to the same thing.',
              items: { type: 'string' },
            },
            canonical: {
              type: 'string',
              description: 'Exact canonical spelling/name when this memory resolves an alias.',
            },
            pinned: {
              type: 'boolean',
              description: 'Keep this fact in the core prompt summary.',
            },
          },
          required: ['topic', 'content'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'forget_memory',
        description:
          'Remove a durable fact from long-term memory when the user asks to forget it. Give a specific topic, name, or description; if several memories match, ask the user which one before calling again with a more specific query.',
        parameters: objectParameters({
          query: {
            type: 'string',
            description: 'Topic, name, alias, or description of the memory to forget.',
          },
        }),
      },
    },
    {
      type: 'function',
      function: {
        name: 'start_research_job',
        description:
          'Start a long-running background research loop on a topic. It plans multiple search queries, reads sources, reflects on gaps, writes a cited report to disk, saves the conclusion to long-term memory, and announces the summary when finished. Use this for deep, multi-source, comparative, or "research X thoroughly" requests. For a quick single-answer lookup (weather, a definition, one fact) use research_web instead. Returns immediately with a job id; do not poll it in the same turn.',
        parameters: {
          type: 'object',
          properties: {
            topic: {
              type: 'string',
              description:
                'Concise research question or topic with any scope/comparison, for example "health effects of intermittent fasting". Do not include delivery instructions like "save the report" or "tell me when done".',
            },
            depth: {
              type: 'string',
              enum: ['standard', 'deep'],
              description: 'standard searches up to 5 queries and reads up to 6 pages; deep uses up to 8 queries and 10 pages.',
            },
          },
          required: ['topic'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_research_status',
        description:
          'Check the progress or result of the most recent research job, or a specific job by id. Use only when the user asks about the research or before starting a duplicate job.',
        parameters: {
          type: 'object',
          properties: {
            jobId: { type: 'string', description: 'Optional research job id. Defaults to the latest job.' },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'cancel_research_job',
        description: 'Cancel the latest running research job, or a specific job by id.',
        parameters: {
          type: 'object',
          properties: {
            jobId: { type: 'string', description: 'Optional research job id. Defaults to the latest running job.' },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'answer_research_job',
        description:
          'Answer a research job that is waiting for the user input (status awaiting_input) and resume it. Use the user\'s reply in their own words. If the user says cancel or stop, call cancel_research_job instead.',
        parameters: {
          type: 'object',
          properties: {
            answer: {
              type: 'string',
              description: 'The user\'s answer to the research question, in their own words.',
            },
            jobId: {
              type: 'string',
              description: 'Optional research job id. Defaults to the latest job awaiting input.',
            },
          },
          required: ['answer'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_research_report',
        description:
          'Return the saved markdown report of the latest completed research job (or a specific job by id). Use before copying a research report or sending it to someone. For long reports, prefer sending a concise summary plus the saved file path, or copy the full report when asked.',
        parameters: {
          type: 'object',
          properties: {
            jobId: {
              type: 'string',
              description: 'Optional research job id. Defaults to the latest job.',
            },
          },
          additionalProperties: false,
        },
      },
    },
  ]

  constructor(private readonly deps: GroundingDeps = {}) {}

  toOpenAiTools(): GroundingToolSchema[] {
    return this.availableSchemas()
  }

  private availableSchemas(): GroundingToolSchema[] {
    return this.schemas.filter((schema) => {
      switch (schema.function.name) {
        case 'find_contacts':
          return Boolean(this.deps.contacts)
        case 'list_open_windows':
          return Boolean(this.deps.windows)
        case 'search_files':
          return Boolean(this.deps.files)
        case 'list_agent_sessions':
          return Boolean(this.deps.sessions)
        case 'read_last_messages':
          return Boolean(this.deps.history)
        case 'search_memory':
        case 'remember_memory':
        case 'forget_memory':
          return Boolean(this.deps.memory)
        case 'start_research_job':
        case 'get_research_status':
        case 'cancel_research_job':
        case 'answer_research_job':
        case 'get_research_report':
          return Boolean(this.deps.research)
        default:
          return false
      }
    })
  }

  has(name: string): boolean {
    return this.availableSchemas().some((schema) => schema.function.name === name)
  }

  async run(name: string, input: unknown): Promise<string> {
    try {
      switch (name) {
        case 'find_contacts':
          return await this.findContacts(input)
        case 'list_open_windows':
          return await this.listOpenWindows()
        case 'search_files':
          return await this.searchFiles(input)
        case 'list_agent_sessions':
          return await this.listAgentSessions()
        case 'read_last_messages':
          return await this.readLastMessages(input)
        case 'search_memory':
          return await this.searchMemory(input)
        case 'remember_memory':
          return await this.rememberMemory(input)
        case 'forget_memory':
          return await this.forgetMemory(input)
        case 'start_research_job':
          return await this.startResearchJob(input)
        case 'get_research_status':
          return await this.getResearchStatus(input)
        case 'cancel_research_job':
          return await this.cancelResearchJob(input)
        case 'answer_research_job':
          return await this.answerResearchJob(input)
        case 'get_research_report':
          return await this.getResearchReport(input)
        default:
          return result({ error: `Unknown tool: ${name}` })
      }
    } catch (error) {
      return result({
        error: error instanceof Error && error.message ? error.message : 'The lookup failed.',
      })
    }
  }

  private async findContacts(input: unknown): Promise<string> {
    if (!this.deps.contacts) return result({ error: 'Contact lookup is unavailable.' })
    const alias = parseText(input, 'alias')
    if (!alias) return result({ error: 'A contact name is required.' })
    const remembered = this.deps.memory?.resolveAlias?.(alias)
    const lookup = remembered?.canonical ?? alias
    const search = await this.deps.contacts.findContacts(lookup)
    const searched = search.matchedQuery ?? lookup
    if (search.candidates.length === 0) {
      return result({
        query: searched,
        candidates: [],
        note:
          search.message ??
          `No contact matches "${alias}". Do not invent one. If the spelling may be wrong, ask the user or retry with a spelling correction.`,
      })
    }

    const exact = search.candidates.find(
      (candidate) =>
        compact(candidate.name) === compact(alias) || compact(candidate.name) === compact(searched),
    )
    const canonical = exact?.name ?? (search.candidates.length === 1 ? search.candidates[0].name : null)
    if (canonical) {
      this.deps.memory?.rememberContactAlias?.(alias, canonical)
      if (searched !== alias) this.deps.memory?.rememberContactAlias?.(searched, canonical)
    }

    return result({
      query: searched,
      candidates: search.candidates.map((candidate) => ({
        name: candidate.name,
        detail: candidate.detail,
      })),
    })
  }

  private async listOpenWindows(): Promise<string> {
    if (!this.deps.windows) return result({ error: 'Window listing is unavailable.' })
    const windows = await this.deps.windows.listOpenWindows()
    return result({
      windows: windows.map((window) => ({ name: window.name, detail: window.detail })),
    })
  }

  private async searchFiles(input: unknown): Promise<string> {
    if (!this.deps.files) return result({ error: 'File search is unavailable.' })
    const query = parseText(input, 'query')
    if (!query) return result({ error: 'A search query is required.' })
    const files = await this.deps.files.search(query)
    if (files.length === 0) {
      return result({ files: [], note: `No file matches "${query}". Do not invent a path.` })
    }
    return result({
      files: files.slice(0, 6).map((file) => ({
        name: file.name,
        path: file.path,
        score: Number(file.score.toFixed(2)),
      })),
    })
  }

  private async listAgentSessions(): Promise<string> {
    if (!this.deps.sessions) return result({ error: 'OpenCode session listing is unavailable.' })
    const sessions = await this.deps.sessions.listSessions()
    return result({
      sessions: sessions.slice(0, 25).map((session) => ({
        title: session.title,
        project: session.project,
      })),
    })
  }

  private async readLastMessages(input: unknown): Promise<string> {
    if (!this.deps.history) return result({ error: 'Chat history reading is unavailable.' })
    const recipient = parseText(input, 'recipient')
    if (!recipient) return result({ error: 'A contact name is required.' })
    const rawCount =
      typeof input === 'object' && input !== null
        ? (input as Record<string, unknown>).count
        : undefined
    const count =
      typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? Math.min(5, Math.max(1, Math.round(rawCount)))
        : 3
    const history = await this.deps.history.readRecentMessages(recipient, count)
    if (history.messages.length === 0) {
      return result({
        contact: history.contact,
        messages: [],
        note: 'No messages were readable in that chat. Ask the user instead of assuming context.',
      })
    }
    return result({
      contact: history.contact,
      messages: history.messages.map((message) => ({
        from: message.direction === 'me' ? 'user' : 'contact',
        sender: message.sender,
        text: message.text,
        when: message.when,
      })),
    })
  }

  private async searchMemory(input: unknown): Promise<string> {
    if (!this.deps.memory?.search) return result({ error: 'Long-term memory is unavailable.' })
    const query = parseText(input, 'query')
    if (!query) return result({ error: 'A memory query is required.' })
    const matches = this.deps.memory.search(query, 6)
    if (matches.length === 0) {
      return result({
        query,
        matches: [],
        note: 'Nothing relevant in long-term memory.',
      })
    }
    return result({
      query,
      matches: matches.map((match) => ({
        kind: match.kind,
        topic: match.topic,
        content: clip(match.content, 800),
        date: new Date(match.at).toISOString().slice(0, 10),
      })),
    })
  }

  private async rememberMemory(input: unknown): Promise<string> {
    if (!this.deps.memory?.rememberFact) {
      return result({ error: 'Long-term memory is unavailable.' })
    }
    const record =
      typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
    const topic = parseText(input, 'topic')
    const content = parseText(input, 'content')
    if (!topic || !content) {
      return result({ error: 'Both topic and content are required.' })
    }
    const aliases = Array.isArray(record.aliases)
      ? record.aliases.filter((value): value is string => typeof value === 'string')
      : []
    const canonical = parseText(input, 'canonical') ?? undefined
    const pinned = typeof record.pinned === 'boolean' ? record.pinned : undefined
    this.deps.memory.rememberFact({
      topic,
      content,
      aliases,
      canonical,
      pinned,
      tags: ['agent'],
    })
    return result({ ok: true, topic, saved: true })
  }

  private async forgetMemory(input: unknown): Promise<string> {
    if (!this.deps.memory?.forgetFact) {
      return result({ error: 'Long-term memory is unavailable.' })
    }
    const query = parseText(input, 'query')
    if (!query) return result({ error: 'A memory topic or description is required.' })
    const outcome = this.deps.memory.forgetFact(query)
    if (outcome.removed.length > 0) {
      return result({
        removed: true,
        topics: outcome.removed.map((fact) => fact.topic),
        note: 'Forgot that memory.',
      })
    }
    if (outcome.candidates.length > 0) {
      return result({
        removed: false,
        candidates: outcome.candidates,
        note: 'Multiple memories match. Ask the user which one to forget instead of guessing.',
      })
    }
    return result({
      removed: false,
      candidates: [],
      note: 'No matching memory was found. You may call search_memory to check.',
    })
  }

  private researchSnapshot(job: ResearchJobProgress): Record<string, unknown> {
    return {
      jobId: job.id,
      topic: job.topic,
      status: job.status,
      stage: job.stage,
      detail: job.detail,
      queriesDone: job.queriesDone,
      queryCount: job.queries.length,
      pagesRead: job.pagesRead,
      sourcesFound: job.sourcesFound,
      summary: job.summary,
      reportPath: job.reportPath,
      error: job.error,
      sources: job.sources?.slice(0, MAX_RESEARCH_SOURCES),
      question: job.question,
      options: job.options,
      decisions: job.decisions,
    }
  }

  private async startResearchJob(input: unknown): Promise<string> {
    if (!this.deps.research) return result({ error: 'Long-running research is unavailable.' })
    const topic = parseText(input, 'topic')
    if (!topic) return result({ error: 'A research topic is required.' })
    const depth = parseText(input, 'depth')
    const options =
      depth === 'deep' ? { maxQueries: 8, maxPages: 10 } : { maxQueries: 5, maxPages: 6 }
    const job = this.deps.research.start(topic, options)
    return result({
      ...this.researchSnapshot(job),
      started: true,
      note: 'Research is running in the background. Tell the user what question is being researched and that you will report the summary when it finishes. Do not poll for it in this turn.',
    })
  }

  private async getResearchStatus(input: unknown): Promise<string> {
    if (!this.deps.research) return result({ error: 'Long-running research is unavailable.' })
    const jobId = parseText(input, 'jobId') ?? undefined
    const job = this.deps.research.get(jobId)
    if (!job) {
      return result({
        job: null,
        note: jobId ? `No research job with id ${jobId} was found.` : 'No research jobs have been started.',
      })
    }
    if (job.status === 'awaiting_input') {
      return result({
        job: this.researchSnapshot(job),
        note: 'The research job is waiting for the user\'s answer. Relay the question and options, then call answer_research_job with their reply, or cancel_research_job if they want to stop.',
      })
    }
    return result({ job: this.researchSnapshot(job) })
  }

  private async cancelResearchJob(input: unknown): Promise<string> {
    if (!this.deps.research) return result({ error: 'Long-running research is unavailable.' })
    const jobId = parseText(input, 'jobId') ?? undefined
    const job = this.deps.research.cancel(jobId)
    if (!job) {
      return result({ job: null, note: 'There is no research job to cancel.' })
    }
    return result({ job: this.researchSnapshot(job), cancelled: job.status === 'cancelled' })
  }

  private async answerResearchJob(input: unknown): Promise<string> {
    if (!this.deps.research) return result({ error: 'Long-running research is unavailable.' })
    const answer = parseText(input, 'answer')
    if (!answer) return result({ error: 'An answer is required to resume the research job.' })
    const jobId = parseText(input, 'jobId') ?? undefined
    const job = this.deps.research.answer(jobId, answer)
    if (!job) {
      return result({
        answered: false,
        note: 'No research job is currently waiting for an answer. Check get_research_status first.',
      })
    }
    return result({
      answered: true,
      job: this.researchSnapshot(job),
      note: 'The research job is resuming with the user\'s decision. Tell the user it is continuing in the background.',
    })
  }

  private async getResearchReport(input: unknown): Promise<string> {
    if (!this.deps.research) return result({ error: 'Long-running research is unavailable.' })
    const jobId = parseText(input, 'jobId') ?? undefined
    const job = this.deps.research.get(jobId)
    if (!job) {
      return result({
        report: null,
        note: jobId ? `No research job with id ${jobId} was found.` : 'No research jobs have been started.',
      })
    }
    if (job.status !== 'completed' || !job.report) {
      return result({
        report: null,
        status: job.status,
        note:
          job.status === 'awaiting_input'
            ? 'That research job is still waiting for the user\'s answer and has no report yet.'
            : 'That research job is not complete yet and has no report.',
      })
    }
    return result({
      jobId: job.id,
      topic: job.topic,
      report: clip(job.report, 12_000),
      summary: job.summary,
      reportPath: job.reportPath,
      sources: job.sources?.slice(0, MAX_RESEARCH_SOURCES),
    })
  }
}
