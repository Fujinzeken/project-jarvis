import { describe, expect, it, vi } from 'vitest'

import {
  ActionRegistry,
  ActionService,
  normalizeHttpUrl,
  parseCodingAgentCommand,
  parseExplicitTelegramMessage,
  parseFileCommand,
  parseResearchCommand,
  parseTextHandoffCommand,
  PolicyEngine,
  RuleBasedActionPlanner,
  type AppLauncher,
  type CodingAgentBridge,
  type DesktopAdapter,
  type LocalFileResolver,
  type MessageSender,
  type ProjectResolver,
  type TextHandoffService,
} from '../src/main/actions'
import type { ProjectConfig } from '../src/shared/projects'

const PROJECT: ProjectConfig = {
  id: '6d28f90f-37b1-4f3b-a767-f49f79195c72',
  name: 'AudioNarrator',
  path: 'C:\\dev\\AudioNarrator',
  editor: 'vscode',
}

function toolCall(name: string, args: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    }),
    { status: 200 },
  )
}

function desktop(overrides: Partial<DesktopAdapter> = {}): DesktopAdapter {
  return {
    openUrl: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    openPath: vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined),
    openProject: vi.fn<(project: ProjectConfig) => Promise<void>>().mockResolvedValue(undefined),
    openTerminal: vi.fn<(project: ProjectConfig) => Promise<void>>().mockResolvedValue(undefined),
    ...overrides,
  }
}

function resolver(overrides: Partial<ProjectResolver> = {}): ProjectResolver {
  return {
    findMatches: vi.fn().mockResolvedValue([]),
    findSimilar: vi.fn().mockResolvedValue([]),
    resolveByName: vi.fn().mockResolvedValue(null),
    resolveById: vi.fn().mockResolvedValue(null),
    ...overrides,
  }
}

function apps(overrides: Partial<AppLauncher> = {}): AppLauncher {
  return {
    findMatches: vi.fn().mockResolvedValue({ exact: [], similar: [] }),
    open: vi.fn().mockResolvedValue(undefined),
    focus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

function messages(overrides: Partial<MessageSender> = {}): MessageSender {
  return {
    send: vi.fn().mockResolvedValue({ recipient: 'Alex' }),
    ...overrides,
  }
}

describe('spoken URL planning', () => {
  const planner = new RuleBasedActionPlanner()

  it('plans a local development URL as HTTP', () => {
    expect(planner.plan('Open localhost:3000 in my browser')).toEqual({
      kind: 'action',
      proposal: {
        action: { type: 'open_url', url: 'http://localhost:3000/' },
        summary: 'Open localhost in your browser',
      },
    })
  })

  it('adds HTTPS to a spoken domain and strips command filler', () => {
    expect(planner.plan('Jarvis, please visit example.com in the browser')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_url', url: 'https://example.com/' } },
    })
  })

  it('understands spoken punctuation and ports', () => {
    expect(planner.plan('Open localhost colon 3000 in my browser.')).toMatchObject({
      kind: 'action',
      proposal: { action: { url: 'http://localhost:3000/' } },
    })
    expect(planner.plan('Open localhost 3000 in my browser')).toMatchObject({
      kind: 'action',
      proposal: { action: { url: 'http://localhost:3000/' } },
    })
    expect(planner.plan('Visit example dot com slash docs')).toMatchObject({
      kind: 'action',
      proposal: { action: { url: 'https://example.com/docs' } },
    })
  })

  it('preserves explicit paths and query strings', () => {
    expect(planner.plan('Go to https://example.com/docs?page=2')).toMatchObject({
      kind: 'action',
      proposal: { action: { url: 'https://example.com/docs?page=2' } },
    })
  })

  it('reports unsupported app/project requests instead of guessing', () => {
    expect(planner.plan('Open VS Code')).toEqual({
      kind: 'unsupported',
      message:
        'I could not resolve a project folder or safe web address. Check your workspace roots or say the full URL.',
    })
  })

  it('leaves general conversation unplanned', () => {
    expect(planner.plan('What is the weather today?')).toEqual({ kind: 'none' })
  })
})

describe('LLM tool planning', () => {
  it('uses structured tool calls for natural URL phrasing the local parser does not recognize', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolCall('open_url', { url: 'localhost:3000' }))
    const service = new ActionService(desktop(), () => 'sk-test-key-long-enough', () => [], fetchImpl)

    await expect(service.plan('Open my local dev server on port 3000')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_url', url: 'http://localhost:3000/' } },
    })

    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/chat/completions')
    const body = JSON.parse(String(init?.body))
    expect(body).toMatchObject({
      model: 'gpt-6-luna',
      reasoning_effort: 'none',
      tool_choice: 'auto',
      parallel_tool_calls: false,
    })
    expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toContain(
      'open_url',
    )
    expect(body.response_format).toBeUndefined()
  })

  it('falls back to the local planner when the LLM is unavailable', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))
    const service = new ActionService(desktop(), () => 'sk-test-key-long-enough', () => [], fetchImpl)

    await expect(service.plan('Open localhost colon 3000 in my browser')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { url: 'http://localhost:3000/' } },
    })
    expect(fetchImpl).not.toHaveBeenCalled()

    await expect(service.plan('Open something vague')).resolves.toMatchObject({
      kind: 'unsupported',
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('does not call an LLM without an API key', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new ActionService(desktop(), () => null, () => [], fetchImpl)

    await expect(service.plan('Open something vague')).resolves.toMatchObject({ kind: 'unsupported' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('bounded tool follow-up', () => {
  const firstStep = {
    action: { type: 'open_project' as const, projectName: 'AudioNarrator' },
    result: { ok: true as const, message: 'Opened AudioNarrator in VS Code.' },
  }

  it('proposes one more low-risk tool using the prior result', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolCall('open_terminal', { project_name: 'AudioNarrator' }))
    const service = new ActionService(desktop(), () => 'sk-key', () => [PROJECT], fetchImpl)

    await expect(
      service.followUp('Open AudioNarrator and then a terminal', [firstStep]),
    ).resolves.toMatchObject({
      action: { type: 'open_terminal', projectName: 'AudioNarrator' },
    })

    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'tool',
          content: expect.stringContaining('Opened AudioNarrator in VS Code.'),
        }),
      ]),
    )
  })

  it('does not spend a model call on a single-step request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new ActionService(desktop(), () => 'sk-key', () => [PROJECT], fetchImpl)

    await expect(service.followUp('Open AudioNarrator', [firstStep])).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('stops at the three-step bound and rejects hidden tools', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new ActionService(desktop(), () => 'sk-key', () => [PROJECT], fetchImpl)
    const steps = [firstStep, firstStep, firstStep]

    await expect(
      service.followUp('Open AudioNarrator and then a terminal', steps),
    ).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()

    const hiddenFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolCall('send_message', { platform: 'telegram', recipient: 'A', message: 'B' }))
    const hiddenService = new ActionService(
      desktop(),
      () => 'sk-key',
      () => [PROJECT],
      hiddenFetch,
    )
    await expect(
      hiddenService.followUp('Open AudioNarrator and then message A', [firstStep]),
    ).resolves.toBeNull()
  })
})

describe('URL validation', () => {
  it.each([
    ['example.com', 'https://example.com/'],
    ['www.example.com/a', 'https://www.example.com/a'],
    ['http://localhost:8080', 'http://localhost:8080/'],
    ['127.0.0.1:3000', 'http://127.0.0.1:3000/'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeHttpUrl(input)).toBe(expected)
  })

  it.each([
    'javascript:alert(1)',
    'file:///C:/Windows/System32',
    'data:text/html,hello',
    'ftp://example.com/file',
    'https://user:password@example.com',
    'not a url',
    'example',
  ])('rejects unsafe or ambiguous input: %s', (input) => {
    expect(normalizeHttpUrl(input)).toBeNull()
  })
})

describe('action policy and execution', () => {
  it('allows the low-risk registered URL action', () => {
    const registry = new ActionRegistry()
    const definition = registry.get('open_url')
    expect(definition).toBeDefined()
    expect(new PolicyEngine().evaluate(definition!)).toMatchObject({ allowed: true })
  })

  it('denies medium/high-risk definitions until confirmation exists', () => {
    expect(
      new PolicyEngine().evaluate({
        type: 'open_url',
        label: 'Synthetic',
        risk: 'high',
        validate: () => null,
      }),
    ).toMatchObject({ allowed: false, requiresConfirmation: true })
  })

  it('executes a validated URL through the injected desktop adapter', async () => {
    const adapter = desktop()
    const service = new ActionService(adapter)

    await expect(
      service.execute({ type: 'open_url', url: 'https://example.com/path' }),
    ).resolves.toEqual({
      ok: true,
      message: 'Opened example.com in your browser.',
    })
    expect(adapter.openUrl).toHaveBeenCalledWith('https://example.com/path')
  })

  it('never sends unsafe URLs to the desktop adapter', async () => {
    const adapter = desktop()
    const service = new ActionService(adapter)

    for (const url of ['javascript:alert(1)', 'file:///C:/secret', 'https://user:pass@example.com']) {
      await expect(service.execute({ type: 'open_url', url })).resolves.toMatchObject({ ok: false })
    }
    expect(adapter.openUrl).not.toHaveBeenCalled()
  })

  it('reports a desktop adapter failure without claiming success', async () => {
    const adapter = desktop({
      openUrl: vi.fn().mockRejectedValue(new Error('failed')),
    })
    const service = new ActionService(adapter)

    await expect(service.execute({ type: 'open_url', url: 'https://example.com' })).resolves.toEqual({
      ok: false,
      message: 'Windows could not open that address in your browser.',
    })
  })
})

describe('local file resolution', () => {
  const fileResolver: LocalFileResolver = {
    search: vi.fn().mockResolvedValue([
      {
        id: 'C:\\Docs\\taxes.pdf',
        name: 'taxes.pdf',
        detail: 'C:\\Docs\\taxes.pdf',
        path: 'C:\\Docs\\taxes.pdf',
        score: 0.95,
      },
    ]),
    resolveSafePath: vi.fn().mockResolvedValue('C:\\Docs\\taxes.pdf'),
  }

  it('parses file-oriented commands without hijacking app commands', () => {
    expect(parseFileCommand('Find the file called taxes pdf')).toBe('taxes pdf')
    expect(parseFileCommand('Open my report.pdf')).toBe('my report.pdf')
    expect(parseFileCommand('Open VS Code')).toBeNull()
  })

  it('plans and opens a resolved file', async () => {
    const adapter = desktop()
    const service = new ActionService(
      adapter,
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      fileResolver,
    )

    await expect(service.plan('Find the file called taxes pdf')).resolves.toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'open_path', path: 'C:\\Docs\\taxes.pdf' },
      },
    })
    await expect(
      service.execute({ type: 'open_path', path: 'C:\\Docs\\taxes.pdf' }),
    ).resolves.toEqual({ ok: true, message: 'Opened taxes.pdf.' })
    expect(adapter.openPath).toHaveBeenCalledWith('C:\\Docs\\taxes.pdf')
  })

  it('asks which file to open when names are ambiguous', async () => {
    const resolver: LocalFileResolver = {
      search: vi.fn().mockResolvedValue([
        {
          id: 'C:\\Docs\\taxes.pdf',
          name: 'taxes.pdf',
          detail: 'C:\\Docs\\taxes.pdf',
          path: 'C:\\Docs\\taxes.pdf',
          score: 0.95,
        },
        {
          id: 'C:\\Archive\\taxes.pdf',
          name: 'taxes.pdf',
          detail: 'C:\\Archive\\taxes.pdf',
          path: 'C:\\Archive\\taxes.pdf',
          score: 0.95,
        },
      ]),
      resolveSafePath: vi.fn(),
    }
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      resolver,
    )

    await expect(service.plan('Open the file called taxes pdf')).resolves.toMatchObject({
      kind: 'clarification',
      actionType: 'open_path',
      candidates: [{ detail: 'C:\\Docs\\taxes.pdf' }, { detail: 'C:\\Archive\\taxes.pdf' }],
    })
  })
})

describe('generic text handoff', () => {
  const target = {
    handle: '12345',
    processId: 42,
    processName: 'notepad',
    title: 'Untitled - Notepad',
  }

  function textService(handoff: TextHandoffService): ActionService {
    return new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      handoff,
    )
  }

  it('parses explicit text handoff commands without hijacking normal commands', () => {
    expect(parseTextHandoffCommand('Type this: hello world')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'type_text', text: 'hello world' } },
    })
    expect(parseTextHandoffCommand('Paste this into the active app: hello there')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'type_text', text: 'hello there' } },
    })
    expect(parseTextHandoffCommand('Write this: a short note')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'type_text', text: 'a short note' } },
    })
    expect(parseTextHandoffCommand('Type this into Telegram: hello there')).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'type_text', text: 'hello there', targetApp: 'Telegram' },
      },
    })
    expect(parseTextHandoffCommand('Open Notepad')).toBeNull()
    expect(parseTextHandoffCommand('Paste this to OpenCode: add tests')).toBeNull()
    expect(parseTextHandoffCommand('Type this')).toMatchObject({ kind: 'unsupported' })
  })

  it('focuses a named running app before capturing the target', async () => {
    const handoff = {
      rememberForeground: vi.fn().mockResolvedValue(undefined),
      captureForeground: vi.fn().mockResolvedValue({
        handle: '222',
        processId: 77,
        processName: 'Telegram',
        title: 'Telegram',
      }),
      insert: vi.fn().mockResolvedValue({ title: 'Telegram' }),
    }
    const launcher = apps({
      findMatches: vi.fn().mockResolvedValue({
        exact: [{ id: 'telegram', name: 'Telegram', detail: 'Telegram' }],
        similar: [],
      }),
    })
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      launcher,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      handoff as unknown as TextHandoffService,
    )

    await expect(service.plan('Type this into Telegram: hello there')).resolves.toMatchObject({
      kind: 'confirmation',
      target: { title: 'Telegram', processName: 'Telegram' },
    })
    expect(launcher.focus).toHaveBeenCalledWith('telegram', 'Telegram')
  })

  it('requires confirmation, captures the target and inserts only after approval', async () => {
    const handoff = {
      captureForeground: vi.fn().mockResolvedValue(target),
      insert: vi.fn().mockResolvedValue({ title: target.title }),
    }
    const service = textService(handoff as unknown as TextHandoffService)

    const plan = await service.plan('Type this: hello world')
    expect(plan).toMatchObject({
      kind: 'confirmation',
      proposal: { action: { type: 'type_text', text: 'hello world' } },
      target: { title: target.title, processName: 'notepad' },
    })
    expect(handoff.captureForeground).toHaveBeenCalledOnce()
    expect(handoff.insert).not.toHaveBeenCalled()

    if (plan.kind !== 'confirmation') throw new Error('expected confirmation')
    await expect(service.confirm(plan.confirmationId)).resolves.toEqual({
      ok: true,
      message: `Typed the text into ${target.title}.`,
    })
    expect(handoff.insert).toHaveBeenCalledWith('hello world', target)
  })

  it('rejects direct execution and cancellations, and fails without a target', async () => {
    const handoff = {
      captureForeground: vi.fn().mockResolvedValue(target),
      insert: vi.fn().mockResolvedValue({ title: target.title }),
    }
    const service = textService(handoff as unknown as TextHandoffService)

    await expect(
      service.execute({ type: 'type_text', text: 'direct write' }),
    ).resolves.toMatchObject({ ok: false })
    expect(handoff.insert).not.toHaveBeenCalled()

    const plan = await service.plan('Type this: cancel me')
    if (plan.kind !== 'confirmation') throw new Error('expected confirmation')
    expect(service.cancelConfirmation(plan.confirmationId)).toBe(true)
    await expect(service.confirm(plan.confirmationId)).resolves.toMatchObject({ ok: false })

    const noTarget = textService({
      captureForeground: vi.fn().mockResolvedValue(null),
      insert: vi.fn(),
    } as unknown as TextHandoffService)
    await expect(noTarget.plan('Type this: hello')).resolves.toMatchObject({
      kind: 'unsupported',
    })
  })
})

describe('OpenCode bridge', () => {
  const codingAgent: CodingAgentBridge = {
    sendPrompt: vi.fn().mockResolvedValue(undefined),
    readLatestResponse: vi.fn().mockResolvedValue('The agent asks whether to use option A or B.'),
    getStatus: vi.fn().mockResolvedValue({
      project: 'jarvis',
      session: 'Markdown document review',
      draft: '',
      working: true,
    }),
    openSession: vi.fn().mockResolvedValue({
      project: 'jarvis',
      session: 'Markdown document review',
    }),
    openProject: vi.fn().mockResolvedValue({ project: 'jarvis' }),
    selectOption: vi
      .fn()
      .mockResolvedValue('Selected option 2 (“Keep the fixed backoff”) in OpenCode.'),
  }

  it('parses explicit prompt and read commands', () => {
    expect(parseCodingAgentCommand('Tell OpenCode to add an export button.')).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'send_agent_prompt', agent: 'opencode', prompt: 'add an export button.' },
      },
    })
    expect(
      parseCodingAgentCommand('Send this to my coding agent: add a loading state.'),
    ).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'send_agent_prompt', prompt: 'add a loading state.' } },
    })
    expect(parseCodingAgentCommand("Read the coding agent's response.")).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'read_agent_response', agent: 'opencode' } },
    })
  })

  it('parses OpenCode status, project and session targeting', () => {
    expect(parseCodingAgentCommand('What is OpenCode working on?')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'read_agent_status', agent: 'opencode' } },
    })
    expect(parseCodingAgentCommand('Open the Jarvis project in OpenCode')).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'open_agent_project', agent: 'opencode', project: 'Jarvis' },
      },
    })
    expect(
      parseCodingAgentCommand('Open the Markdown document review session in OpenCode'),
    ).toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          type: 'open_agent_session',
          agent: 'opencode',
          session: 'Markdown document review',
        },
      },
    })
  })

  it('parses option choices and explicit draft replacement', () => {
    expect(parseCodingAgentCommand('Choose option two in OpenCode')).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'select_agent_option', agent: 'opencode', option: 'two' },
      },
    })
    expect(parseCodingAgentCommand('Select the second option')).toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'select_agent_option', option: 'second' } },
    })
    expect(
      parseCodingAgentCommand('Clear the draft and send this to OpenCode: add tests'),
    ).toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          type: 'send_agent_prompt',
          agent: 'opencode',
          prompt: 'add tests',
          clearDraft: true,
        },
      },
    })
  })

  it('does not send a prompt when the command has no body', () => {
    expect(parseCodingAgentCommand('Send this to the coding agent')).toMatchObject({
      kind: 'unsupported',
    })
  })

  it('executes send and read actions through the bridge', async () => {
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      codingAgent,
    )

    await expect(
      service.execute({ type: 'send_agent_prompt', agent: 'opencode', prompt: 'Add a test.' }),
    ).resolves.toEqual({ ok: true, message: 'Prompt sent to OpenCode.' })
    expect(codingAgent.sendPrompt).toHaveBeenCalledWith('Add a test.')

    await expect(
      service.execute({ type: 'read_agent_response', agent: 'opencode' }),
    ).resolves.toEqual({
      ok: true,
      message: 'The agent asks whether to use option A or B.',
    })
    expect(codingAgent.readLatestResponse).toHaveBeenCalled()

    await expect(
      service.execute({
        type: 'send_agent_prompt',
        agent: 'opencode',
        prompt: 'Add a test.',
        clearDraft: true,
      }),
    ).resolves.toEqual({
      ok: true,
      message: 'Cleared the OpenCode draft and sent the prompt.',
    })
    expect(codingAgent.sendPrompt).toHaveBeenCalledWith('Add a test.', { clearDraft: true })
  })

  it('reads status and switches project, session and option through the bridge', async () => {
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      codingAgent,
    )

    await expect(
      service.execute({ type: 'read_agent_status', agent: 'opencode' }),
    ).resolves.toEqual({
      ok: true,
      message:
        'OpenCode is working on the jarvis project in the “Markdown document review” session.',
    })
    expect(codingAgent.getStatus).toHaveBeenCalled()

    await expect(
      service.execute({
        type: 'open_agent_session',
        agent: 'opencode',
        session: 'Markdown document review',
      }),
    ).resolves.toEqual({
      ok: true,
      message: 'Switched OpenCode to the “Markdown document review” session in the jarvis project.',
    })
    expect(codingAgent.openSession).toHaveBeenCalledWith('Markdown document review')

    await expect(
      service.execute({ type: 'open_agent_project', agent: 'opencode', project: 'jarvis' }),
    ).resolves.toEqual({
      ok: true,
      message: 'Opened the jarvis project in OpenCode.',
    })
    expect(codingAgent.openProject).toHaveBeenCalledWith('jarvis')

    await expect(
      service.execute({ type: 'select_agent_option', agent: 'opencode', option: 'two' }),
    ).resolves.toEqual({
      ok: true,
      message: 'Selected option 2 (“Keep the fixed backoff”) in OpenCode.',
    })
    expect(codingAgent.selectOption).toHaveBeenCalledWith('two')

    await expect(
      service.execute({
        type: 'select_agent_option',
        agent: 'opencode',
        option: 'two',
        clearDraft: true,
      }),
    ).resolves.toEqual({
      ok: true,
      message: 'Selected option 2 (“Keep the fixed backoff”) in OpenCode.',
    })
    expect(codingAgent.selectOption).toHaveBeenCalledWith('two', { clearDraft: true })
  })

  it('reports when the requested OpenCode session or project is already active', async () => {
    const alreadyAgent: CodingAgentBridge = {
      sendPrompt: vi.fn().mockResolvedValue(undefined),
      readLatestResponse: vi.fn().mockResolvedValue(''),
      openSession: vi.fn().mockResolvedValue({
        project: 'jarvis',
        session: 'Markdown document review',
        alreadyOpen: true,
      }),
      openProject: vi.fn().mockResolvedValue({ project: 'jarvis', alreadyOpen: true }),
    }
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      alreadyAgent,
    )

    await expect(
      service.execute({
        type: 'open_agent_session',
        agent: 'opencode',
        session: 'Markdown document review',
      }),
    ).resolves.toEqual({
      ok: true,
      message: 'The “Markdown document review” session is already open in the jarvis project.',
    })
    await expect(
      service.execute({ type: 'open_agent_project', agent: 'opencode', project: 'jarvis' }),
    ).resolves.toEqual({
      ok: true,
      message: 'The jarvis project is already active in OpenCode.',
    })
  })
})

describe('browser research', () => {
  it('extracts a query and routes it to the researcher', async () => {
    expect(parseResearchCommand('Search ninja on Google and read out its meaning.')).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'research_web', query: 'ninja' },
        summary: 'Search Google for “ninja”',
      },
    })

    const researcher = { research: vi.fn().mockResolvedValue('A ninja was a covert agent in Japan.') }
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      undefined,
      undefined,
      researcher,
    )
    await expect(
      service.execute({ type: 'research_web', query: 'ninja' }),
    ).resolves.toEqual({
      ok: true,
      message: 'A ninja was a covert agent in Japan.',
    })
    expect(researcher.research).toHaveBeenCalledWith('ninja')
  })

  it('recognizes look-up and google phrasing', () => {
    expect(parseResearchCommand('Look up the history of ninjas')).toMatchObject({
      kind: 'action',
      proposal: { action: { query: 'the history of ninjas' } },
    })
    expect(parseResearchCommand('Google quantum computing')).toMatchObject({
      kind: 'action',
      proposal: { action: { query: 'quantum computing' } },
    })
  })
})

describe('explicit Telegram messages', () => {
  it('parses a fully specified DM command', () => {
    expect(
      parseExplicitTelegramMessage('Open Telegram and DM Alex: This is a test from Jarvis.'),
    ).toEqual({
      kind: 'action',
      proposal: {
        action: {
          type: 'send_message',
          platform: 'telegram',
          recipient: 'Alex',
          message: 'This is a test from Jarvis.',
        },
        summary: 'Send a Telegram message to Alex',
      },
    })
  })

  it('parses send/tell phrasing', () => {
    expect(
      parseExplicitTelegramMessage(
        'Open Telegram and send a message to Alex, tell her the research papers will be ready by 2pm.',
      ),
    ).toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          recipient: 'Alex',
          message: 'the research papers will be ready by 2pm.',
        },
      },
    })
    expect(
      parseExplicitTelegramMessage('Tell Alex on Telegram that I will call later.'),
    ).toMatchObject({
      kind: 'action',
      proposal: { action: { recipient: 'Alex', message: 'I will call later.' } },
    })
  })

  it('asks for a platform or missing message instead of guessing', () => {
    expect(parseExplicitTelegramMessage('Message Alex saying hello')).toMatchObject({
      kind: 'unsupported',
    })
    expect(parseExplicitTelegramMessage('Open Telegram and DM Alex')).toMatchObject({
      kind: 'unsupported',
    })
  })

  it('executes through the Telegram message sender', async () => {
    const sender = messages()
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      sender,
    )

    await expect(
      service.execute({
        type: 'send_message',
        platform: 'telegram',
        recipient: 'Alex',
        message: 'Hello from Jarvis.',
      }),
    ).resolves.toEqual({
      ok: true,
      message: 'Message sent to Alex on Telegram.',
    })
    expect(sender.send).toHaveBeenCalledWith('Alex', 'Hello from Jarvis.')
  })

  it('uses learned contact context for a missing platform and remembers the verified name', async () => {
    const sender = messages()
    const context = {
      findContact: vi.fn().mockResolvedValue({
        platform: 'telegram' as const,
        displayName: 'Alex Example',
      }),
      remember: vi.fn().mockResolvedValue(undefined),
    }
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      sender,
      context,
    )

    await expect(service.plan('Tell Alex that I will call later.')).resolves.toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          type: 'send_message',
          platform: 'telegram',
          recipient: 'Alex Example',
          alias: 'Alex',
        },
      },
    })
    await service.execute({
      type: 'send_message',
      platform: 'telegram',
      recipient: 'Alex Example',
      alias: 'Alex',
      message: 'I will call later.',
    })
    expect(context.findContact).toHaveBeenCalledWith('Alex')
    expect(context.remember).toHaveBeenCalledWith('Alex', 'telegram', 'Alex')
  })

  it('asks which platform to use when there is no learned context', async () => {
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      messages(),
      {
        findContact: vi.fn().mockResolvedValue(null),
        remember: vi.fn().mockResolvedValue(undefined),
      },
    )

    await expect(service.plan('Tell Alex that I will call later.')).resolves.toMatchObject({
      kind: 'unsupported',
    })
  })

  it('asks the user to choose when Telegram returns multiple matching contacts', async () => {
    const sender = messages({
      findContacts: vi.fn().mockResolvedValue({
        candidates: [
          { id: 'Alex One', name: 'Alex One', detail: 'Telegram contact' },
          { id: 'Alex Two', name: 'Alex Two', detail: 'Telegram contact' },
        ],
      }),
    })
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      undefined,
      undefined,
      sender,
      { findContact: vi.fn().mockResolvedValue(null), remember: vi.fn() },
    )

    await expect(service.plan('DM Alex on Telegram: Hello there.')).resolves.toMatchObject({
      kind: 'clarification',
      actionType: 'send_message',
      candidates: [{ name: 'Alex One' }, { name: 'Alex Two' }],
      sendContext: {
        platform: 'telegram',
        alias: 'Alex',
        message: 'Hello there.',
      },
    })
  })
})

describe('app actions', () => {
  const slack = {
    id: '0b63e06e-c1fc-56ad-9e0b-12d36719e7bd',
    name: 'Slack',
    detail: 'Installed app',
  }
  const chrome = {
    id: 'chrome',
    name: 'Chrome',
    detail: 'GitHub - Google Chrome',
  }

  it('plans a launch for an installed app', async () => {
    const launcher = apps({
      findMatches: vi.fn().mockResolvedValue({ exact: [slack], similar: [] }),
    })
    const service = new ActionService(desktop(), () => null, () => [], fetch, undefined, launcher)

    await expect(service.plan('Open Slack')).resolves.toEqual({
      kind: 'action',
      proposal: {
        action: { type: 'open_app', appName: 'Slack', appId: slack.id },
        summary: 'Open Slack',
      },
    })
    expect(launcher.findMatches).toHaveBeenCalledWith('Open Slack', 'open')
  })

  it('plans focus for a running app', async () => {
    const launcher = apps({
      findMatches: vi.fn().mockResolvedValue({ exact: [chrome], similar: [] }),
    })
    const service = new ActionService(desktop(), () => null, () => [], fetch, undefined, launcher)

    await expect(service.plan('Switch to Chrome')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'focus_app', appName: 'Chrome', appId: 'chrome' } },
    })
    expect(launcher.findMatches).toHaveBeenCalledWith('Switch to Chrome', 'focus')
  })

  it('asks for clarification when multiple apps match', async () => {
    const other = { ...slack, id: 'other-slack', name: 'Slack Beta' }
    const launcher = apps({
      findMatches: vi.fn().mockResolvedValue({ exact: [slack, other], similar: [] }),
    })
    const service = new ActionService(desktop(), () => null, () => [], fetch, undefined, launcher)

    await expect(service.plan('Open Slack')).resolves.toMatchObject({
      kind: 'clarification',
      actionType: 'open_app',
      candidates: [{ name: 'Slack' }, { name: 'Slack Beta' }],
    })
  })

  it('executes open and focus through the app launcher', async () => {
    const launcher = apps()
    const service = new ActionService(desktop(), () => null, () => [], fetch, undefined, launcher)

    await expect(
      service.execute({ type: 'open_app', appName: 'Slack', appId: slack.id }),
    ).resolves.toEqual({ ok: true, message: 'Opened Slack.' })
    expect(launcher.open).toHaveBeenCalledWith(slack.id, 'Slack')

    await expect(
      service.execute({ type: 'focus_app', appName: 'Chrome', appId: 'chrome' }),
    ).resolves.toEqual({ ok: true, message: 'Focused Chrome.' })
    expect(launcher.focus).toHaveBeenCalledWith('chrome', 'Chrome')
  })
})

describe('configured project planning and execution', () => {
  const planner = new RuleBasedActionPlanner()
  const projects = [PROJECT]

  it('plans an alias into the configured editor action', () => {
    expect(planner.plan('Open AudioNarrator in VS Code', projects)).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'open_project', projectName: 'AudioNarrator' },
      },
    })
  })

  it('plans a terminal without a command', () => {
    expect(planner.plan('Open a terminal in the AudioNarrator project', projects)).toMatchObject({
      kind: 'action',
      proposal: {
        action: { type: 'open_terminal', projectName: 'AudioNarrator' },
      },
    })
  })

  it('does not plan an unknown project', () => {
    expect(planner.plan('Open UnknownProject in VS Code', projects)).toMatchObject({
      kind: 'unsupported',
    })
  })

  it('executes project and terminal actions through canonical configured data', async () => {
    const adapter = desktop()
    const service = new ActionService(adapter, () => null, () => projects)

    await expect(
      service.execute({ type: 'open_project', projectName: 'audio narrator' }),
    ).resolves.toEqual({ ok: true, message: 'Opened AudioNarrator in VS Code.' })
    expect(adapter.openProject).toHaveBeenCalledWith(PROJECT)

    await expect(
      service.execute({ type: 'open_terminal', projectName: 'AudioNarrator' }),
    ).resolves.toEqual({ ok: true, message: 'Opened a terminal in AudioNarrator.' })
    expect(adapter.openTerminal).toHaveBeenCalledWith(PROJECT)
  })

  it('rejects a project that is no longer configured', async () => {
    const adapter = desktop()
    const service = new ActionService(adapter, () => null, () => [])

    await expect(
      service.execute({ type: 'open_project', projectName: 'AudioNarrator' }),
    ).resolves.toEqual({
      ok: false,
      message: 'That project is not configured and could not be found in a workspace root.',
    })
    expect(adapter.openProject).not.toHaveBeenCalled()
  })

  it('asks for clarification when duplicate folder names match', async () => {
    const duplicate = { ...PROJECT, id: '3ca2d6ad-8b21-4eef-a7c2-00ea3f5bb3a9', path: 'C:\\dev\\other\\AudioNarrator' }
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      resolver({ findMatches: vi.fn().mockResolvedValue([PROJECT, duplicate]) }),
    )

    const plan = await service.plan('Open AudioNarrator in VS Code')
    expect(plan).toMatchObject({
      kind: 'clarification',
      actionType: 'open_project',
      candidates: [{ detail: PROJECT.path }, { detail: duplicate.path }],
    })
    expect(plan.kind === 'clarification' && plan.message).toContain('multiple folders')
  })

  it('offers similar folders when no exact project matches', async () => {
    const service = new ActionService(
      desktop(),
      () => null,
      () => [],
      fetch,
      resolver({ findSimilar: vi.fn().mockResolvedValue([PROJECT]) }),
    )

    await expect(service.plan('Open audio narrator old in VS Code')).resolves.toMatchObject({
      kind: 'clarification',
      candidates: [{ name: 'AudioNarrator' }],
    })
  })

  it('executes a clarified candidate by stable project id', async () => {
    const adapter = desktop()
    const service = new ActionService(
      adapter,
      () => null,
      () => [],
      fetch,
      resolver({ resolveById: vi.fn().mockResolvedValue(PROJECT) }),
    )

    await expect(
      service.execute({
        type: 'open_project',
        projectName: 'AudioNarrator',
        projectId: PROJECT.id,
      }),
    ).resolves.toEqual({ ok: true, message: 'Opened AudioNarrator in VS Code.' })
    expect(adapter.openProject).toHaveBeenCalledWith(PROJECT)
  })

  it('uses the LLM to map natural project phrasing to a configured alias', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolCall('open_terminal', { project_name: 'AudioNarrator' }))
    const service = new ActionService(desktop(), () => 'sk-key', () => projects, fetchImpl)

    await expect(service.plan('Start a shell in my narrator app')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_terminal', projectName: 'AudioNarrator' } },
    })
  })
})
