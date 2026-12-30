import { describe, expect, it, vi } from 'vitest'

import type { ActionPlan } from '../src/shared/actions'
import type {
  AgentModel,
  AgentModelMessage,
  AgentModelResult,
  AgentToolSchema,
} from '../src/main/agentModel'
import { AgentModelError } from '../src/main/agentModel'
import {
  AgentRuntime,
  type AgentActionGateway,
  type AgentLongTermMemory,
} from '../src/main/agentRuntime'
import { AgentSession } from '../src/main/agentSession'
import { MemoryTrace, type AgentTrace } from '../src/main/agentTrace'
import { GroundingTools } from '../src/main/groundingTools'
import { createDefaultToolRegistry } from '../src/main/toolRegistry'

interface ModelCall {
  messages: AgentModelMessage[]
  tools: AgentToolSchema[]
}

function scriptedModel(results: Array<AgentModelResult | Error>): AgentModel & { calls: ModelCall[] } {
  const calls: ModelCall[] = []
  let index = 0
  return {
    calls,
    async complete(messages, tools) {
      calls.push({ messages: [...messages], tools })
      const next = results[Math.min(index, results.length - 1)]
      index += 1
      if (next instanceof Error) throw next
      return next
    },
  }
}

function toolCall(id: string, name: string, args: Record<string, unknown>): AgentModelResult {
  return {
    content: null,
    toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
  }
}

function text(content: string): AgentModelResult {
  return { content, toolCalls: [] }
}

function fakeGateway(overrides: Partial<AgentActionGateway> = {}): AgentActionGateway {
  return {
    resolveMessageRequest: vi.fn(
      async (input: {
        recipient: string
        message: string | null
        platform: 'telegram' | null
      }): Promise<ActionPlan> => ({
        kind: 'action',
        proposal: {
          action: {
            type: 'send_message',
            platform: 'telegram',
            recipient: input.recipient,
            message: input.message ?? '',
          },
          summary: `Send a Telegram message to ${input.recipient}`,
        },
      }),
    ),
    validateProposal: vi.fn(
      async (proposal): Promise<ActionPlan> => ({ kind: 'action', proposal }),
    ),
    finalizeProposal: vi.fn(
      async (proposal): Promise<ActionPlan> => ({ kind: 'action', proposal }),
    ),
    execute: vi.fn(async () => ({ ok: true, message: 'Message sent to Mi Princesa on Telegram.' })),
    ...overrides,
  }
}

function runtime(options: {
  model: AgentModel
  gateway?: AgentActionGateway
  session?: AgentSession
  grounding?: GroundingTools
  memory?: AgentLongTermMemory
  maxSteps?: number
  trace?: AgentTrace
}) {
  return new AgentRuntime({
    model: options.model,
    registry: createDefaultToolRegistry(),
    grounding: options.grounding ?? new GroundingTools(),
    actions: options.gateway ?? fakeGateway(),
    session: options.session ?? new AgentSession(),
    memory: options.memory,
    getProjects: () => [],
    maxSteps: options.maxSteps,
    trace: options.trace,
  })
}

describe('AgentRuntime', () => {
  it('executes the exact failing message request instead of falling back to chat', async () => {
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'send_message', {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'I love her very much',
      }),
      text('Sent it to Mi Princesa.'),
    ])

    const turn = await runtime({ model, gateway }).respond(
      'send a message to mi princesa on telegram and tell her i love her very much',
    )

    expect(turn).toMatchObject({
      kind: 'text',
      response: 'Sent it to Mi Princesa.',
      steps: [{ action: { type: 'send_message', message: 'I love her very much' } }],
    })
    expect(gateway.resolveMessageRequest).toHaveBeenCalledWith({
      recipient: 'mi princesa',
      message: 'I love her very much',
      platform: 'telegram',
    })
    expect(gateway.execute).toHaveBeenCalledTimes(1)
  })

  it('exposes chat history and recipient-perspective rules to the model', async () => {
    const readRecentMessages = vi.fn().mockResolvedValue({
      contact: 'Mi Princesa',
      messages: [
        {
          direction: 'them',
          sender: 'Mi Princesa',
          text: 'How do you feel about her?',
          when: '13:58',
        },
      ],
    })
    const grounding = new GroundingTools({ history: { readRecentMessages } })
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'read_last_messages', { recipient: 'Mi Princesa', count: 3 }),
      toolCall('call_2', 'send_message', {
        platform: 'telegram',
        recipient: 'Mi Princesa',
        message: 'I think she is a great coworker.',
      }),
      text('Sent: "I think she is a great coworker."'),
    ])

    await runtime({ model, gateway, grounding }).respond(
      'She asked how I feel about her. Tell her I think she is a great coworker.',
    )

    const firstCall = model.calls[0]
    expect(firstCall.tools.map((tool) => tool.function.name)).toContain('read_last_messages')
    expect(String(firstCall.messages[0].content)).toContain('Message composition rules')
    expect(String(firstCall.messages[0].content)).toContain('I love you very much')
    expect(String(firstCall.messages[0].content)).toContain('read_last_messages')
    expect(readRecentMessages).toHaveBeenCalledWith('Mi Princesa', 3)
    expect(model.calls[1].messages.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('How do you feel about her?'),
    })
    expect(gateway.resolveMessageRequest).toHaveBeenCalledWith({
      recipient: 'Mi Princesa',
      message: 'I think she is a great coworker.',
      platform: 'telegram',
    })
  })

  it('turns an adapter failure into a tool error the model can explain', async () => {
    const gateway = fakeGateway({
      resolveMessageRequest: vi.fn(async () => {
        throw new Error('Telegram is not installed.')
      }),
    })
    const model = scriptedModel([
      toolCall('call_1', 'send_message', {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'hello',
      }),
      text('Telegram is not installed, so I could not send it.'),
    ])

    const turn = await runtime({ model, gateway }).respond('message mi princesa hello')

    expect(turn).toMatchObject({
      kind: 'text',
      response: 'Telegram is not installed, so I could not send it.',
    })
    expect(model.calls[1].messages.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('Telegram is not installed.'),
    })
  })

  it('routes web lookups to research_web instead of opening a search page', async () => {
    const model = scriptedModel([text('It is warm in Lagos today.')])

    await runtime({ model }).respond('check the weather forecast for Lagos today')

    const system = String(model.calls[0].messages[0].content)
    expect(system).toContain('stable general facts')
    expect(system).toContain('Do not call a tool just to confirm')
    expect(system.toLowerCase()).toContain('call research_web')
    expect(system).toContain('start_research_job')
    expect(system).toContain('live/current information')
    const tools = model.calls[0].tools
    const research = tools.find((tool) => tool.function.name === 'research_web')
    expect(research?.function.description).toContain('weather')
    const openUrl = tools.find((tool) => tool.function.name === 'open_url')
    expect(openUrl?.function.description).toContain('Do not use this to search')
  })

  it('clears short-term conversation state when reset_conversation is called', async () => {
    const session = new AgentSession()
    session.recordUser('we were talking about mana bolt')
    session.remember('recipient', 'Alex')
    session.setPending({ intent: 'send_message', slots: { recipient: 'Alex' }, missing: ['message'] })
    const model = scriptedModel([toolCall('call_1', 'reset_conversation', {})])

    const turn = await runtime({ model, session }).respond('Start a new topic')

    expect(turn).toMatchObject({ kind: 'text' })
    expect(turn.response).toContain('fresh topic')
    expect(model.calls[0].tools.map((tool) => tool.function.name)).toContain('reset_conversation')
    expect(session.resolvePronoun('her')).toBeUndefined()
    expect(session.pendingSlots()).toBeNull()
    expect(session.history().some((entry) => entry.content.includes('mana bolt'))).toBe(false)
  })

  it('injects long-term memory and records each turn as an episode', async () => {
    const memory = {
      summary: vi.fn().mockReturnValue('- Mana Bolt analysis: Lower the mana cost or raise damage.'),
      contextFor: vi
        .fn()
        .mockReturnValue(
          'Possibly relevant long-term memory:\n- (2026-12-01, past session) We analyzed the mana bolt numbers.',
        ),
      recordEpisode: vi.fn(),
    }
    const grounding = new GroundingTools({
      memory: { search: vi.fn().mockReturnValue([]), rememberFact: vi.fn() },
    })
    const model = scriptedModel([text('The analysis was to lower the mana cost.')])

    const turn = await runtime({ model, memory, grounding }).respond(
      'speaking about mana bolt, what was your analysis?',
    )

    const systemPrompt = String(model.calls[0].messages[0].content)
    expect(systemPrompt).toContain('Long-term memory (durable facts)')
    expect(systemPrompt).toContain('Mana Bolt analysis')
    expect(systemPrompt).toContain('Possibly relevant long-term memory')
    expect(systemPrompt).toContain('search_memory')
    expect(systemPrompt).toContain('remember_memory')
    expect(model.calls[0].tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['search_memory', 'remember_memory']),
    )
    expect(memory.contextFor).toHaveBeenCalledWith(
      'speaking about mana bolt, what was your analysis?',
    )
    expect(turn.kind).toBe('text')
    expect(memory.recordEpisode).toHaveBeenCalledWith(
      'speaking about mana bolt, what was your analysis?',
      'The analysis was to lower the mana cost.',
      [],
    )
  })

  it('records a trace that shows the decision and the tool result', async () => {
    const trace = new MemoryTrace()
    const model = scriptedModel([
      toolCall('call_1', 'send_message', {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'hello',
      }),
      text('Sent.'),
    ])

    await runtime({ model, trace }).respond('send mi princesa hello')

    expect(trace.entries.map((entry) => entry.type)).toEqual([
      'turn',
      'model',
      'tool',
      'result',
      'model',
      'turn-end',
    ])
    expect(trace.entries[3]).toMatchObject({
      type: 'result',
      name: 'send_message',
      ok: true,
    })
    expect(trace.entries.at(-1)).toMatchObject({ type: 'turn-end', kind: 'text' })
  })

  it('answers conversation without calling a tool', async () => {    const gateway = fakeGateway()
    const model = scriptedModel([text('A mana bolt is a spell that trades precision for force.')])

    const turn = await runtime({ model, gateway }).respond('explain mana bolt')

    expect(turn).toEqual({
      kind: 'text',
      response: 'A mana bolt is a spell that trades precision for force.',
      steps: [],
    })
    expect(gateway.execute).not.toHaveBeenCalled()
  })

  it('remembers a partial request and completes it on the next turn', async () => {
    const session = new AgentSession()
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'ask_user', {
        question: 'What should I send to Mi Princesa?',
        intent: 'send_message',
        slots: { platform: 'telegram', recipient: 'mi princesa' },
        missing: ['message'],
      }),
      toolCall('call_2', 'send_message', {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'I love her very much',
      }),
      text('Sent.'),
    ])

    const agent = runtime({ model, gateway, session })
    const first = await agent.respond('send a message to mi princesa on telegram')
    expect(first).toMatchObject({
      kind: 'text',
      response: 'What should I send to Mi Princesa?',
    })
    expect(session.pendingSlots()).toMatchObject({
      intent: 'send_message',
      missing: ['message'],
    })

    const second = await agent.respond('tell her I love her very much')
    expect(second.kind).toBe('text')
    expect(gateway.execute).toHaveBeenCalledTimes(1)

    const systemPrompt = String(model.calls[1].messages[0].content)
    expect(systemPrompt).toContain('Pending request: send_message')
    expect(systemPrompt).toContain('Still missing: message')
    expect(second).toMatchObject({ kind: 'text', response: 'Sent.' })
  })

  it('feeds grounding results back to the model before it acts', async () => {
    const findContacts = vi.fn().mockResolvedValue({
      candidates: [{ id: '1', name: 'Mi Princesa', detail: 'Telegram contact' }],
    })
    const grounding = new GroundingTools({ contacts: { findContacts } })
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'find_contacts', { alias: 'mi princesa' }),
      toolCall('call_2', 'send_message', {
        platform: 'telegram',
        recipient: 'Mi Princesa',
        message: 'hello',
      }),
      text('Sent.'),
    ])

    await runtime({ model, gateway, grounding }).respond('message mi princesa hello')

    expect(findContacts).toHaveBeenCalledWith('mi princesa')
    const secondCallMessages = model.calls[1].messages
    expect(secondCallMessages.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('Mi Princesa'),
    })
  })

  it('returns a confirmation instead of executing a high-impact action', async () => {
    const gateway = fakeGateway()
    const confirmationPlan: ActionPlan = {
      kind: 'confirmation',
      confirmationId: '5c8c2a0e-3a1a-4c1f-9f0a-0f9a2f1b7d3e',
      proposal: {
        action: { type: 'type_text', text: 'hello' },
        summary: 'Type text into the active app',
      },
      message: 'Type this text into Notepad?',
      expiresAt: 123,
    }
    gateway.validateProposal = vi.fn(
      async (): Promise<ActionPlan> => ({
        kind: 'action',
        proposal: {
          action: { type: 'type_text', text: 'hello' },
          summary: 'Type text into the active app',
        },
      }),
    )
    gateway.finalizeProposal = vi.fn(async (): Promise<ActionPlan> => confirmationPlan)
    const model = scriptedModel([
      toolCall('call_1', 'type_text', { text: 'hello' }),
      text('Should not run.'),
    ])

    const turn = await runtime({ model, gateway }).respond('type this into notepad: hello')

    expect(turn).toMatchObject({
      kind: 'confirmation',
      confirmationId: confirmationPlan.kind === 'confirmation' ? confirmationPlan.confirmationId : '',
    })
    expect(gateway.execute).not.toHaveBeenCalled()
  })

  it('does not execute the same action twice in one turn', async () => {
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'open_url', { url: 'https://example.com' }),
      toolCall('call_2', 'open_url', { url: 'https://example.com' }),
      text('Done.'),
    ])

    await runtime({ model, gateway }).respond('open example.com twice')

    expect(gateway.execute).toHaveBeenCalledTimes(1)
  })

  it('stops at the step limit when the model keeps calling tools', async () => {
    const gateway = fakeGateway()
    const model = scriptedModel([
      toolCall('call_1', 'open_url', { url: 'https://example.com/1' }),
      toolCall('call_2', 'open_url', { url: 'https://example.com/2' }),
      toolCall('call_3', 'open_url', { url: 'https://example.com/3' }),
      toolCall('call_4', 'open_url', { url: 'https://example.com/4' }),
      toolCall('call_5', 'open_url', { url: 'https://example.com/5' }),
    ])

    const turn = await runtime({ model, gateway, maxSteps: 3 }).respond('open every example page')

    expect(gateway.execute).toHaveBeenCalledTimes(3)
    expect(turn.kind).toBe('text')
  })

  it('turns a model failure into a spoken error instead of a fake answer', async () => {
    const model = scriptedModel([new AgentModelError('timeout', 'The model request timed out. Try again.')])

    const turn = await runtime({ model }).respond('send a message')

    expect(turn).toEqual({
      kind: 'error',
      response: 'The model request timed out. Try again.',
      message: 'The model request timed out. Try again.',
      steps: [],
    })
  })

  it('reports invalid tool arguments back to the model without crashing', async () => {
    const gateway = fakeGateway()
    const model = scriptedModel([
      { content: null, toolCalls: [{ id: 'call_1', name: 'send_message', arguments: '{"platform":"telegram"}' }] },
      text('Who should I message, and what should I say?'),
    ])

    const turn = await runtime({ model, gateway }).respond('send a message')

    expect(turn).toMatchObject({
      kind: 'text',
      response: 'Who should I message, and what should I say?',
    })
    expect(gateway.execute).not.toHaveBeenCalled()
    expect(model.calls[1].messages.at(-1)).toMatchObject({
      role: 'tool',
      content: expect.stringContaining('invalid or unavailable'),
    })
  })
})
