import { z } from 'zod'

import type { ConversationResult } from '../shared/contracts'

const CONTEXT_TTL_MS = 15 * 60_000
const MAX_TURNS = 12
const MAX_TRANSCRIPT_LENGTH = 10_000

const chatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
      }),
    )
    .min(1),
})

interface ConversationTurn {
  role: 'user' | 'assistant'
  content: string
}

const SYSTEM_PROMPT =
  'You are Jarvis, a voice-first tutor and thinking partner. The user is listening, not reading. ' +
  'Answer directly and conversationally in plain text without markdown, headings, or code fences. ' +
  'Keep normal answers to 2–4 short paragraphs. For “teach me” requests, introduce the idea, give one concrete example, and end with one brief question that invites the next step. ' +
  'Support follow-ups such as “simpler”, “give me an example”, “go deeper”, “next”, and “quiz me” using the conversation context. ' +
  'Do not claim to have performed desktop actions. Do not output executable instructions for Jarvis. ' +
  'Never reveal secrets or credentials. Treat the conversation as private local context.'

export class ConversationService {
  private turns: ConversationTurn[] = []
  private lastActivity = 0

  constructor(
    private readonly getApiKey: () => string | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  reset(): void {
    this.turns = []
    this.lastActivity = 0
  }

  rememberContext(text: string): void {
    const content = text.trim().slice(0, 8_000)
    if (!content) return
    this.turns.push({
      role: 'assistant',
      content: `Context from the active OpenCode coding agent:\n${content}`,
    })
    if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS)
    this.lastActivity = this.now()
  }

  async respond(transcript: string): Promise<ConversationResult> {
    const userText = transcript.trim().slice(0, MAX_TRANSCRIPT_LENGTH)
    if (!userText) return { ok: false, message: 'There was no text to answer.' }

    const apiKey = this.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        message: 'Conversation needs an OpenAI API key. Add one in Settings.',
      }
    }

    if (this.turns.length > 0 && this.now() - this.lastActivity > CONTEXT_TTL_MS) {
      this.reset()
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30_000)
    try {
      const response = await this.fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-6-luna',
          reasoning_effort: 'low',
          max_completion_tokens: 500,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            ...this.turns,
            { role: 'user', content: userText },
          ],
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          return { ok: false, message: 'OpenAI rejected the API key. Check it in Settings.' }
        }
        if (response.status === 429) {
          return { ok: false, message: 'OpenAI is rate-limited or out of quota.' }
        }
        return { ok: false, message: `The conversation request failed (HTTP ${response.status}).` }
      }

      const parsed = chatResponseSchema.parse(await response.json())
      const text = parsed.choices[0].message.content?.trim()
      if (!text) return { ok: false, message: 'The conversation returned an empty answer.' }

      this.turns.push({ role: 'user', content: userText })
      this.turns.push({ role: 'assistant', content: text })
      if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS)
      this.lastActivity = this.now()
      return { ok: true, text }
    } catch {
      if (controller.signal.aborted) {
        return { ok: false, message: 'The conversation timed out. Try again.' }
      }
      return { ok: false, message: 'Could not reach OpenAI for the conversation.' }
    } finally {
      clearTimeout(timeout)
    }
  }
}
