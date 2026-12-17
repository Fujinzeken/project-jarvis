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

function responsesBody(output: unknown[]): Response {
  return new Response(JSON.stringify({ output }), { status: 200 })
}

describe('OpenAiAgentModel (Responses API)', () => {
  it('requests reasoning and preserves tool history in the Responses input shape', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      responsesBody([
        { type: 'reasoning', id: 'rs_1', summary: [] },
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'send_message',
          arguments: '{"recipient":"Mi Princesa","message":"I love you very much"}',
        },
      ]),
    )
    const model = new OpenAiAgentModel('sk-test-key-long-enough', fetchImpl)
    const messages: AgentModelMessage[] = [
      { role: 'system', content: 'You are Jarvis.' },
      { role: 'user', content: 'send it' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'call_0', name: 'find_contacts', arguments: '{"alias":"Mi Princessa"}' }],
      },
      { role: 'tool', content: '{"candidates":[]}', toolCallId: 'call_0' },
    ]

    const result = await model.complete(messages, TOOLS)

    expect(result).toEqual({
      content: null,
      toolCalls: [
        {
          id: 'call_1',
          name: 'send_message',
          arguments: '{"recipient":"Mi Princesa","message":"I love you very much"}',
        },
      ],
    })

    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses')
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.model).toBe('gpt-6-luna')
    expect(body.reasoning).toEqual({ effort: 'low' })
    expect(body.store).toBe(false)
    expect(body.parallel_tool_calls).toBe(false)
    expect(body.tools).toEqual([
      {
        type: 'function',
        name: 'send_message',
        description: 'Send a Telegram message.',
        parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    ])
    expect(body.input).toEqual([
      { role: 'system', content: 'You are Jarvis.' },
      { role: 'user', content: 'send it' },
      {
        type: 'function_call',
        call_id: 'call_0',
        name: 'find_contacts',
        arguments: '{"alias":"Mi Princessa"}',
      },
      { type: 'function_call_output', call_id: 'call_0', output: '{"candidates":[]}' },
    ])
  })

  it('extracts assistant text from message output items', async () => {
    const model = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(
        responsesBody([
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '  Hello there.  ' }],
          },
        ]),
      ),
    )

    await expect(model.complete([{ role: 'user', content: 'hi' }], TOOLS)).resolves.toEqual({
      content: 'Hello there.',
      toolCalls: [],
    })
  })

  it('omits reasoning when effort is explicitly disabled', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(responsesBody([{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }]))
    const model = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      fetchImpl,
      'gpt-6-luna',
      30_000,
      'none',
    )

    await model.complete([{ role: 'user', content: 'hi' }], TOOLS)

    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.reasoning).toBeUndefined()
  })

  it('maps authentication and quota failures to typed errors', async () => {
    const unauthorized = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 })),
    )
    await expect(unauthorized.complete([], TOOLS)).rejects.toMatchObject({ kind: 'auth' })

    const limited = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 })),
    )
    await expect(limited.complete([], TOOLS)).rejects.toMatchObject({ kind: 'quota' })
  })

  it('includes API error detail on HTTP failures', async () => {
    const model = new OpenAiAgentModel(
      'sk-test-key-long-enough',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'reasoning not supported' } }), {
          status: 400,
        }),
      ),
    )

    await expect(model.complete([], TOOLS)).rejects.toThrow('reasoning not supported')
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
