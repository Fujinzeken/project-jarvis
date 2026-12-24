import { z } from 'zod'

import type { ResearchSource } from '../shared/research'

export interface ResearchSynthesis {
  report: string
  summary: string
}

export interface ResearchQuestion {
  text: string
  options: string[]
}

export interface ResearchReflection {
  moreQueries: string[]
  question?: ResearchQuestion
}

export interface ResearchReflectOptions {
  context?: string
  allowQuestion?: boolean
}

export interface ResearchReasoner {
  plan(topic: string, signal?: AbortSignal): Promise<string[]>
  reflect(
    topic: string,
    digest: string,
    signal?: AbortSignal,
    options?: ResearchReflectOptions,
  ): Promise<ResearchReflection>
  synthesize(
    topic: string,
    digest: string,
    sources: ResearchSource[],
    signal?: AbortSignal,
  ): Promise<ResearchSynthesis>
}

const chatSchema = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable() }) }))
    .min(1),
})

const planSchema = z.object({
  queries: z.array(z.string()).default([]),
})

const reflectSchema = z.object({
  moreQueries: z.array(z.string()).default([]),
  question: z.string().nullable().optional(),
  options: z.array(z.string()).nullable().optional(),
})

const synthesisSchema = z.object({
  report: z.string().trim().min(1),
  summary: z.string().trim().min(1),
})

function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim()
  const start = trimmed.search(/[[{]/)
  if (start < 0) throw new Error('The research model returned no JSON.')
  const opener = trimmed[start]
  const closer = opener === '{' ? '}' : ']'
  const end = trimmed.lastIndexOf(closer)
  if (end <= start) throw new Error('The research model returned incomplete JSON.')
  try {
    return JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    throw new Error('The research model returned unreadable JSON.')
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

export class OpenAiResearchReasoner implements ResearchReasoner {
  constructor(
    private readonly getApiKey: () => string | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly model = 'gpt-6-luna',
  ) {}

  async plan(topic: string, signal?: AbortSignal): Promise<string[]> {
    const raw = await this.completeJson(
      'You are the research planner for Jarvis, a voice-first assistant. ' +
        'Produce 3 to 5 distinct web search queries that together cover the topic thoroughly: ' +
        'core facts/background, current evidence or data, comparisons or alternatives, and a credible primary source. ' +
        'Avoid near-duplicate queries. Return only JSON of the shape {"queries": ["...", "..."]}.',
      `Research topic: ${topic}`,
      800,
      signal,
    )
    return uniqueQueries(planSchema.parse(raw).queries, 5)
  }

  async reflect(
    topic: string,
    digest: string,
    signal?: AbortSignal,
    options?: ResearchReflectOptions,
  ): Promise<ResearchReflection> {
    const allowQuestion = options?.allowQuestion !== false
    const raw = await this.completeJson(
      'You are reviewing whether web research coverage is sufficient for a topic. ' +
        'You may do one or more of the following: ' +
        '(1) request up to 2 missing or follow-up queries that would close real gaps; ' +
        '(2) ask the user ONE short decision question when there is a genuine fork that needs their input ' +
        'such as unclear scope, conflicting goals, or which alternative to investigate next. Include 2 to 4 ' +
        'short options when useful. Do not ask for trivial confirmation and do not ask about things the research ' +
        'can answer itself. ' +
        (allowQuestion
          ? 'Return "question" as one concise sentence and "options" as short choices, or return "question": "" when no input is needed. '
          : 'Do not ask the user a question this time: return "question": "". ') +
        'Do not repeat queries already asked. ' +
        'Return only JSON of the shape {"moreQueries": ["..."], "question": "", "options": []}.',
      `Topic: ${topic}\n\nFindings so far:\n${digest}` +
        (options?.context ? `\n\nUser decision/context:\n${options.context}` : ''),
      700,
      signal,
    )
    const parsed = reflectSchema.parse(raw)
    const moreQueries = uniqueQueries(parsed.moreQueries, 2)
    const questionText = parsed.question?.trim()
    if (!allowQuestion || !questionText) return { moreQueries }
    const choices = uniqueQueries(parsed.options ?? [], 4).map((choice) => choice.slice(0, 80))
    return {
      moreQueries,
      question: {
        text: questionText.slice(0, 240),
        options: choices,
      },
    }
  }

  async synthesize(
    topic: string,
    digest: string,
    sources: ResearchSource[],
    signal?: AbortSignal,
  ): Promise<ResearchSynthesis> {
    const sourceList = sources
      .map((source, index) => `[${index + 1}] ${source.title} — ${source.url}`)
      .join('\n')
    const raw = await this.completeJson(
      'You are writing a research report for Jarvis using ONLY the supplied findings and sources. ' +
        'Do not invent facts, numbers, quotes or URLs that are not in the material. ' +
        'Write the report in markdown: a short direct answer first, then key findings, evidence, ' +
        'any disagreements or uncertainty, and a practical conclusion. Use inline numeric citations like [1] ' +
        'that refer to the numbered source list. Note missing information plainly instead of guessing. ' +
        'Also write a spoken summary of 2 to 4 sentences in plain text without markdown or citations for voice output. ' +
        'Return only JSON of the shape {"report": "...", "summary": "..."}.',
      `Topic: ${topic}\n\nNumbered sources:\n${sourceList}\n\nFindings:\n${digest}`,
      4096,
      signal,
    )
    return synthesisSchema.parse(raw)
  }

  private async completeJson(
    system: string,
    user: string,
    maxTokens: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const apiKey = this.getApiKey()
    if (!apiKey) throw new Error('Research needs an OpenAI API key. Add one in Settings.')

    const response = await this.fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        reasoning_effort: 'low',
        max_completion_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal,
    })
    if (!response.ok) {
      throw new Error(`Research model request failed (HTTP ${response.status}).`)
    }
    const parsed = chatSchema.parse(await response.json())
    const content = parsed.choices[0].message.content
    if (!content) throw new Error('The research model returned an empty response.')
    return extractJson(content)
  }
}
