import { describe, expect, it, vi } from 'vitest'

import { ActionService, type DesktopAdapter } from '../src/main/actions'
import type { AgentModel, AgentModelResult } from '../src/main/agentModel'
import { AgentRuntime } from '../src/main/agentRuntime'
import { AgentSession } from '../src/main/agentSession'
import { GroundingTools } from '../src/main/groundingTools'
import { createDefaultToolRegistry } from '../src/main/toolRegistry'

function scriptedModel(results: AgentModelResult[]): AgentModel {
  let index = 0
  return {
    async complete() {
      return results[Math.min(index++, results.length - 1)]
    },
  }
}

function toolCall(name: string, args: Record<string, unknown>): AgentModelResult {
  return {
    content: null,
    toolCalls: [{ id: `call_${name}`, name, arguments: JSON.stringify(args) }],
  }
}

function desktop(): DesktopAdapter {
  return {
    openUrl: vi.fn(),
    openPath: vi.fn(),
    openProject: vi.fn(),
    openTerminal: vi.fn(),
  }
}

function buildAgent(options: {
  contacts: Array<{ id: string; name: string; detail: string }>
  results: AgentModelResult[]
  send?: ReturnType<typeof vi.fn>
}) {
  const send = options.send ?? vi.fn().mockResolvedValue({ recipient: 'Mi Princesa' })
  const findContacts = vi.fn().mockResolvedValue({ candidates: options.contacts })
  const actions = new ActionService(
    desktop(),
    () => null,
    () => [],
    fetch,
    undefined,
    undefined,
    {
      send: send as unknown as (recipient: string, message: string) => Promise<{ recipient: string }>,
      findContacts,
    },
  )
  const runtime = new AgentRuntime({
    model: scriptedModel(options.results),
    registry: createDefaultToolRegistry(),
    grounding: new GroundingTools({ contacts: { findContacts } }),
    actions,
    session: new AgentSession(),
    getProjects: () => [],
  })
  return { runtime, actions, send, findContacts }
}

const MI_PRINCESA = [{ id: '1', name: 'Mi Princesa', detail: 'Telegram contact' }]

describe('agent integration', () => {
  it('resolves the contact, sends the message and reports the real receipt', async () => {
    const { runtime, send } = buildAgent({
      contacts: MI_PRINCESA,
      results: [
        toolCall('send_message', {
          platform: 'telegram',
          recipient: 'mi princesa',
          message: 'I love her very much',
        }),
        { content: 'Sent it to Mi Princesa.', toolCalls: [] },
      ],
    })

    const turn = await runtime.respond(
      'send a message to mi princesa on telegram and tell her i love her very much',
    )

    expect(turn).toMatchObject({ kind: 'text', response: 'Sent it to Mi Princesa.' })
    expect(send).toHaveBeenCalledWith('Mi Princesa', 'I love her very much')
  })

  it('asks which contact when the name is ambiguous and never sends blindly', async () => {
    const send = vi.fn()
    const { runtime } = buildAgent({
      contacts: [
        { id: '1', name: 'Cybele One', detail: 'Telegram contact' },
        { id: '2', name: 'Cybele Two', detail: 'Telegram contact' },
      ],
      results: [
        toolCall('send_message', {
          platform: 'telegram',
          recipient: 'cybele',
          message: 'hello',
        }),
      ],
      send,
    })

    const turn = await runtime.respond('send cybele hello on telegram')

    expect(turn.kind).toBe('clarification')
    expect(turn).toMatchObject({
      candidates: [
        { name: 'Cybele One' },
        { name: 'Cybele Two' },
      ],
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('tells the user when no contact matches instead of blaming the app', async () => {
    const { runtime } = buildAgent({
      contacts: [],
      send: vi.fn(),
      results: [
        toolCall('send_message', {
          platform: 'telegram',
          recipient: 'nobody',
          message: 'hello',
        }),
        { content: 'I could not find a Telegram contact matching nobody.', toolCalls: [] },
      ],
    })

    const turn = await runtime.respond('send nobody hello on telegram')

    expect(turn).toMatchObject({
      kind: 'text',
      response: 'I could not find a Telegram contact matching nobody.',
    })
  })

  it('copies text to the clipboard through the desktop adapter', async () => {
    const copyText = vi.fn()
    const actions = new ActionService(
      { ...desktop(), copyText },
      () => null,
      () => [],
      fetch,
    )
    const runtime = new AgentRuntime({
      model: scriptedModel([
        toolCall('copy_text', { text: 'Lagos will be warm today.' }),
        { content: 'Copied it to your clipboard.', toolCalls: [] },
      ]),
      registry: createDefaultToolRegistry(),
      grounding: new GroundingTools(),
      actions,
      session: new AgentSession(),
      getProjects: () => [],
    })

    const turn = await runtime.respond('Copy that summary to my clipboard')

    expect(copyText).toHaveBeenCalledWith('Lagos will be warm today.')
    expect(turn).toMatchObject({
      kind: 'text',
      response: 'Copied it to your clipboard.',
      steps: [{ action: { type: 'copy_text' }, result: { ok: true } }],
    })
  })

  it('sends an explicit prompt through the OpenCode bridge', async () => {
    const sendPrompt = vi.fn().mockResolvedValue(undefined)
    const actions = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        sendPrompt,
        readLatestResponse: vi.fn().mockResolvedValue('ok'),
        getStatus: vi.fn().mockResolvedValue({
          project: '',
          session: 'Markdown document review',
          draft: 'dirty draft',
          working: false,
        }),
      },
    )
    const runtime = new AgentRuntime({
      model: scriptedModel([
        toolCall('send_agent_prompt', {
          prompt: 'Begin the long-running research',
          clear_draft: false,
        }),
        { content: 'Sent the prompt to OpenCode.', toolCalls: [] },
      ]),
      registry: createDefaultToolRegistry(),
      grounding: new GroundingTools(),
      actions,
      session: new AgentSession(),
      getProjects: () => [],
    })

    const turn = await runtime.respond('Tell DeepSeek that: begin the research')

    expect(sendPrompt).toHaveBeenCalledWith('Begin the long-running research')
    expect(turn).toMatchObject({
      kind: 'text',
      response: 'Sent the prompt to OpenCode.',
      steps: [{ action: { type: 'send_agent_prompt' }, result: { ok: true } }],
    })
  })

  it('continues a pending request after the model asks for the missing body', async () => {
    const session = new AgentSession()
    const send = vi.fn().mockResolvedValue({ recipient: 'Mi Princesa' })
    const actions = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      {
        send: send as unknown as (recipient: string, message: string) => Promise<{ recipient: string }>,
        findContacts: vi.fn().mockResolvedValue({ candidates: MI_PRINCESA }),
      },
    )
    const model = scriptedModel([
      toolCall('ask_user', {
        question: 'What should I send to Mi Princesa?',
        intent: 'send_message',
        slots: { platform: 'telegram', recipient: 'mi princesa' },
        missing: ['message'],
      }),
      toolCall('send_message', {
        platform: 'telegram',
        recipient: 'mi princesa',
        message: 'I love her very much',
      }),
      { content: 'Sent.', toolCalls: [] },
    ])
    const runtime = new AgentRuntime({
      model,
      registry: createDefaultToolRegistry(),
      grounding: new GroundingTools(),
      actions,
      session,
      getProjects: () => [],
    })

    await runtime.respond('send a message to mi princesa on telegram')
    expect(session.pendingSlots()?.missing).toEqual(['message'])

    const turn = await runtime.respond('tell her I love her very much')

    expect(turn).toMatchObject({ kind: 'text', response: 'Sent.' })
    expect(send).toHaveBeenCalledWith('Mi Princesa', 'I love her very much')
  })
})
