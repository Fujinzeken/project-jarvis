import { describe, expect, it, vi } from 'vitest'

import { ConversationService } from '../src/main/conversationService'

function completion(text: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: text } }],
    }),
    { status: 200 },
  )
}

function requestMessages(fetchImpl: ReturnType<typeof vi.fn>): Array<{ role: string; content: string }> {
  const init = fetchImpl.mock.calls.at(-1)?.[1] as RequestInit
  return JSON.parse(String(init.body)).messages
}

describe('conversation tutor', () => {
  it('answers and carries recent conversation turns forward', async () => {
    let now = 1_000
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(completion('A linked list is a sequence of nodes.'))
      .mockResolvedValueOnce(completion('Arrays offer constant-time indexing.'))
    const service = new ConversationService(() => 'sk-test-key', fetchImpl, () => now)

    await expect(service.respond('Teach me about linked lists.')).resolves.toEqual({
      ok: true,
      text: 'A linked list is a sequence of nodes.',
    })
    expect(requestMessages(fetchImpl)).toHaveLength(2)

    now += 1_000
    await expect(service.respond('How do they compare with arrays?')).resolves.toEqual({
      ok: true,
      text: 'Arrays offer constant-time indexing.',
    })
    const messages = requestMessages(fetchImpl)
    expect(messages).toHaveLength(4)
    expect(messages[1]).toMatchObject({ role: 'user', content: 'Teach me about linked lists.' })
    expect(messages[2]).toMatchObject({ role: 'assistant' })
  })

  it('accepts external coding-agent context for follow-up discussion', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(completion('Option B is safer.'))
    const service = new ConversationService(() => 'sk-test-key', fetchImpl)

    service.rememberContext('The coding agent asks: use option A or B?')
    await service.respond('Which option is safer?')

    const messages = requestMessages(fetchImpl)
    expect(messages).toHaveLength(3)
    expect(messages[1]).toMatchObject({ role: 'assistant' })
    expect(messages[1].content).toContain('option A or B')
  })

  it('expires stale conversation context', async () => {
    let now = 1_000
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('An answer.'))
    const service = new ConversationService(() => 'sk-test-key', fetchImpl, () => now)

    await service.respond('First question')
    now += 16 * 60_000
    await service.respond('A fresh question')

    expect(requestMessages(fetchImpl)).toHaveLength(2)
  })

  it('returns actionable errors without leaking credentials', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }))
    const service = new ConversationService(() => 'sk-secret', fetchImpl)

    const result = await service.respond('Hello')
    expect(result).toMatchObject({ ok: false })
    expect(JSON.stringify(result)).not.toContain('sk-secret')
  })

  it('fails cleanly without an API key', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new ConversationService(() => null, fetchImpl)

    await expect(service.respond('Teach me')).resolves.toMatchObject({ ok: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
