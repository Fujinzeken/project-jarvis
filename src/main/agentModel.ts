import { z } from 'zod'

export interface AgentToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface AgentToolCall {
  id: string
  name: string
  arguments: string
}

export interface AgentModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  toolCalls?: AgentToolCall[]
  toolCallId?: string
}

export interface AgentModelResult {
  content: string | null
  toolCalls: AgentToolCall[]
}

export type AgentModelErrorKind =
  | 'auth'
  | 'quota'
  | 'timeout'
  | 'unavailable'
  | 'invalid'
  | 'http'

export class AgentModelError extends Error {
  constructor(
    readonly kind: AgentModelErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'AgentModelError'
  }
}

export interface AgentModel {
  complete(messages: AgentModelMessage[], tools: AgentToolSchema[]): Promise<AgentModelResult>
}

const toolCallSchema = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1),
    arguments: z.string(),
  }),
})

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z.array(toolCallSchema).max(4).optional(),
        }),
      }),
    )
    .min(1),
})

function toOpenAiMessage(message: AgentModelMessage): Record<string, unknown> {
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    }
  }
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content ?? '' }
  }
  return { role: message.role, content: message.content ?? '' }
}

export class OpenAiAgentModel implements AgentModel {
  constructor(
    private readonly apiKey: string | (() => string | null),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly model = 'gpt-6-luna',
    private readonly timeoutMs = 30_000,
  ) {}

  async complete(
    messages: AgentModelMessage[],
    tools: AgentToolSchema[],
  ): Promise<AgentModelResult> {
    const apiKey = typeof this.apiKey === 'function' ? this.apiKey() : this.apiKey
    if (!apiKey) {
      throw new AgentModelError(
        'auth',
        'I need an OpenAI API key for tool planning. Add one in Settings.',
      )
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model,
          reasoning_effort: 'none',
          max_completion_tokens: 500,
          messages: messages.map(toOpenAiMessage),
          tools,
          tool_choice: 'auto',
          parallel_tool_calls: false,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new AgentModelError('auth', 'OpenAI rejected the API key. Check it in Settings.')
        }
        if (response.status === 429) {
          throw new AgentModelError('quota', 'OpenAI is rate-limited or out of quota.')
        }
        let detail = ''
        try {
          const body = (await response.json()) as { error?: { message?: string } }
          detail = body.error?.message ?? ''
        } catch {
          detail = ''
        }
        throw new AgentModelError(
          'http',
          `The model request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}.`,
        )
      }

      let parsed
      try {
        parsed = responseSchema.parse(await response.json())
      } catch {
        throw new AgentModelError('invalid', 'The model returned an unexpected response.')
      }

      const message = parsed.choices[0].message
      return {
        content: message.content?.trim() || null,
        toolCalls: (message.tool_calls ?? []).map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
      }
    } catch (error) {
      if (error instanceof AgentModelError) throw error
      if (controller.signal.aborted) {
        throw new AgentModelError('timeout', 'The model request timed out. Try again.')
      }
      throw new AgentModelError('unavailable', 'Could not reach OpenAI. Check your connection.')
    } finally {
      clearTimeout(timeout)
    }
  }
}
