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

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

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

const responseSchema = z.object({
  output: z.array(z.unknown()),
})

type ResponseInputItem = Record<string, unknown>

function toResponsesInput(messages: AgentModelMessage[]): ResponseInputItem[] {
  const items: ResponseInputItem[] = []
  for (const message of messages) {
    if (message.role === 'tool') {
      items.push({
        type: 'function_call_output',
        call_id: message.toolCallId ?? '',
        output: message.content ?? '',
      })
      continue
    }

    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      if (message.content) {
        items.push({ role: 'assistant', content: message.content })
      }
      for (const call of message.toolCalls) {
        items.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        })
      }
      continue
    }

    items.push({ role: message.role, content: message.content ?? '' })
  }
  return items
}

function toResponsesTools(tools: AgentToolSchema[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters,
  }))
}

function extractText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (
      part &&
      typeof part === 'object' &&
      'text' in part &&
      typeof (part as { text?: unknown }).text === 'string'
    ) {
      parts.push((part as { text: string }).text)
    }
  }
  return parts.join('\n')
}

function parseOutput(output: unknown[]): AgentModelResult {
  const texts: string[] = []
  const toolCalls: AgentToolCall[] = []

  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (record.type === 'message') {
      const text = extractText(record.content)
      if (text.trim()) texts.push(text.trim())
      continue
    }
    if (
      record.type === 'function_call' &&
      typeof record.name === 'string' &&
      typeof record.arguments === 'string'
    ) {
      const id =
        (typeof record.call_id === 'string' && record.call_id) ||
        (typeof record.id === 'string' && record.id) ||
        `call_${toolCalls.length + 1}`
      toolCalls.push({
        id,
        name: record.name,
        arguments: record.arguments,
      })
    }
  }

  return {
    content: texts.join('\n').trim() || null,
    toolCalls,
  }
}

export class OpenAiAgentModel implements AgentModel {
  private readonly reasoningEffort: ReasoningEffort

  constructor(
    private readonly apiKey: string | (() => string | null),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly model = 'gpt-6-luna',
    private readonly timeoutMs = 45_000,
    reasoningEffort: ReasoningEffort = 'low',
  ) {
    this.reasoningEffort = reasoningEffort
  }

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
      const body: Record<string, unknown> = {
        model: this.model,
        max_output_tokens: 700,
        store: false,
        input: toResponsesInput(messages),
        tools: toResponsesTools(tools),
        tool_choice: 'auto',
        parallel_tool_calls: false,
      }
      if (this.reasoningEffort !== 'none') {
        body.reasoning = { effort: this.reasoningEffort }
      }

      const response = await this.fetchImpl('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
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
          const payload = (await response.json()) as { error?: { message?: string } }
          detail = payload.error?.message ?? ''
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

      return parseOutput(parsed.output)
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
