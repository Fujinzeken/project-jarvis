import { describe, expect, it } from 'vitest'

import {
  AgentSession,
  MAX_TURNS,
  PENDING_TTL_MS,
  SESSION_TTL_MS,
} from '../src/main/agentSession'

function clock(start = 1_000_000) {
  let value = start
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
    },
  }
}

describe('AgentSession', () => {
  it('keeps a bounded turn history and resets after the idle TTL', () => {
    const time = clock()
    const session = new AgentSession(time.now)
    for (let index = 0; index < MAX_TURNS + 6; index += 1) {
      session.recordUser(`turn ${index}`)
      session.recordAssistant(`answer ${index}`)
    }
    expect(session.history().length).toBe(MAX_TURNS)

    time.advance(SESSION_TTL_MS + 1)
    expect(session.history()).toEqual([])
    expect(session.expired()).toBe(false)
  })

  it('remembers recipients and resolves "her" to the latest one', () => {
    const session = new AgentSession()
    session.remember('recipient', 'cybel', 'Cybel')
    session.remember('recipient', 'mi princesa', 'Mi Princesa')

    const resolved = session.resolvePronoun('her')
    expect(resolved?.displayName).toBe('Mi Princesa')
    expect(session.resolvePronoun('him')?.value).toBe('mi princesa')
  })

  it('does not guess a pronoun when nothing is remembered', () => {
    const session = new AgentSession()
    expect(session.resolvePronoun('her')).toBeUndefined()
    expect(session.resolvePronoun('it')).toBeUndefined()
  })

  it('resolves neutral pronouns to the most recent entity of any kind', () => {
    const session = new AgentSession()
    session.remember('recipient', 'mi princesa', 'Mi Princesa')
    session.remember('app', 'Notepad')
    expect(session.resolvePronoun('it')?.kind).toBe('app')
  })

  it('completes a pending request when the missing slot arrives on a later turn', () => {
    const session = new AgentSession()
    session.setPending({
      intent: 'send_message',
      slots: { platform: 'telegram' },
      missing: ['recipient', 'message'],
    })

    expect(session.fillPending({ recipient: 'mi princesa' })).toBeNull()
    expect(session.pendingSlots()?.missing).toEqual(['message'])

    const completed = session.fillPending({ message: 'I love her very much' })
    expect(completed).toMatchObject({
      intent: 'send_message',
      slots: {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'I love her very much',
      },
      missing: [],
    })
    expect(session.pendingSlots()).toBeNull()
  })

  it('expires a pending request so an old question is not completed by mistake', () => {
    const time = clock()
    const session = new AgentSession(time.now)
    session.setPending({
      intent: 'send_message',
      slots: { platform: 'telegram', recipient: 'mi princesa' },
      missing: ['message'],
    })

    time.advance(PENDING_TTL_MS + 1)
    expect(session.pendingSlots()).toBeNull()
    expect(session.fillPending({ message: 'hello' })).toBeNull()
  })

  it('summarizes memory for the planner prompt', () => {
    const session = new AgentSession()
    session.remember('recipient', 'mi princesa', 'Mi Princesa')
    session.remember('app', 'Telegram')
    session.setPending({
      intent: 'send_message',
      slots: { platform: 'telegram', recipient: 'mi princesa' },
      missing: ['message'],
    })

    const summary = session.summary()
    expect(summary).toContain('Last message recipient: Mi Princesa')
    expect(summary).toContain('Words like "her"')
    expect(summary).toContain('Last app: Telegram')
    expect(summary).toContain('Still missing: message')
  })

  it('summarizes the last executed action so a follow-up can ask about it', () => {
    const session = new AgentSession()
    session.rememberResult('send_message', true, 'Message sent to Mi Princesa on Telegram.')

    expect(session.summary()).toContain(
      'Last action succeeded: send_message — Message sent to Mi Princesa on Telegram.',
    )
    expect(session.snapshot().lastResult).toMatchObject({ ok: true })
  })

  it('reset clears memory, pending slots and history', () => {
    const session = new AgentSession()
    session.recordUser('hello')
    session.remember('recipient', 'cybel', 'Cybel')
    session.setPending({ intent: 'send_message', slots: {}, missing: ['recipient'] })

    session.reset()

    expect(session.history()).toEqual([])
    expect(session.resolvePronoun('her')).toBeUndefined()
    expect(session.pendingSlots()).toBeNull()
    expect(session.summary()).toBe('')
  })
})
