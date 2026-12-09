import { describe, expect, it, vi } from 'vitest'

import {
  AgentModelError,
  OpenAiAgentModel,
  type AgentModelMessage,
  type AgentToolSchema,
} from '../src/main/agentModel'

const TOOLS: AgentToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'send_message',
      description: 'Send a Telegram message.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
  },
]

function completion(message: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 })
}

describe('OpenAiAgentModel', () => {
  it('returns text and parsed tool calls, and preserves tool history', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      completion({
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'send_message', arguments: '{"recipient":"cybel"}' },
          },
        ],
      }),
    )
    const model = new OpenAiAgentModel('sk-test-key-long-enough', fetchImpl)
    const messages: AgentModelMessage[] = [
      { role: 'system', content: 'You are Jarvis.' },
      { role: 'user', content: 'send it' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_0', name: 'find_contacts', arguments: '{}' }] },
      { role: 'tool', content: '{"candidates":[]}', toolCallId: 'call_0' },
    ]

    const result = await model.complete(messages, TOOLS)

    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'send_message', arguments: '{"recipient":"cybel"}' },
    ])

    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.parallel_tool_calls).toBe(false)
    expect(body.tools).toHaveLength(1)
    expect(body.messages[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_0',
          type: 'function',
          function: { name: 'find_contacts', arguments: '{}' },
        },
      ],
    })
    expect(body.messages[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_0',
      content: '{"candidates":[]}',
    })
  })

  it('returns plain assistant text when no tool is called', async () => {
    const model = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(completion({ content: '  Hello there.  ' })),
    )

    await expect(model.complete([{ role: 'user', content: 'hi' }], TOOLS)).resolves.toEqual({
      content: 'Hello there.',
      toolCalls: [],
    })
  })

  it('maps authentication and quota failures to typed errors', async () => {
    const unauthorized = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 })),
    )
    await expect(unauthorized.complete([], TOOLS)).rejects.toMatchObject({
      kind: 'auth',
    })

    const limited = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 })),
    )
    await expect(limited.complete([], TOOLS)).rejects.toMatchObject({ kind: 'quota' })
  })

  it('rejects malformed completions instead of guessing', async () => {
    const model = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('{"nope":true}', { status: 200 })),
    )
    await expect(model.complete([], TOOLS)).rejects.toBeInstanceOf(AgentModelError)
  })

  it('reports a timeout when the request is aborted', async () => {
    const aborted = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    })
    const model = new OpenAiAgentModel('sk-test-key-long-enough', aborted, 'gpt-6-luna', 20)

    await expect(model.complete([], TOOLS)).rejects.toMatchObject({ kind: 'timeout' })
  })
})
