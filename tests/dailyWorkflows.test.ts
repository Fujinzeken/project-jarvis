import { describe, expect, it, vi } from 'vitest'

import {
  ActionService,
  type AppLauncher,
  type CodingAgentBridge,
  type DesktopAdapter,
  type LocalFileResolver,
  type MessageContext,
  type MessageSender,
  type ProjectResolver,
  type TextHandoffService,
  type WebResearcher,
} from '../src/main/actions'
import type { ProjectConfig } from '../src/shared/projects'

const PROJECT: ProjectConfig = {
  id: '6d28f90f-37b1-4f3b-a767-f49f79195c72',
  name: 'AudioNarrator',
  path: 'C:\\dev\\AudioNarrator',
  editor: 'vscode',
}

function desktop(): DesktopAdapter {
  return {
    openUrl: vi.fn().mockResolvedValue(undefined),
    openPath: vi.fn().mockResolvedValue(undefined),
    openProject: vi.fn().mockResolvedValue(undefined),
    openTerminal: vi.fn().mockResolvedValue(undefined),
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
    findContacts: vi.fn().mockResolvedValue({ candidates: [] }),
    ...overrides,
  }
}

function messageContext(overrides: Partial<MessageContext> = {}): MessageContext {
  return {
    findContact: vi.fn().mockResolvedValue(null),
    remember: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

function fileResolver(overrides: Partial<LocalFileResolver> = {}): LocalFileResolver {
  return {
    search: vi.fn().mockResolvedValue([]),
    resolveSafePath: vi.fn().mockResolvedValue('C:\\Docs\\budget.pdf'),
    ...overrides,
  }
}

function codingAgent(overrides: Partial<CodingAgentBridge> = {}): CodingAgentBridge {
  return {
    sendPrompt: vi.fn().mockResolvedValue(undefined),
    readLatestResponse: vi.fn().mockResolvedValue('The latest OpenCode response.'),
    getStatus: vi.fn().mockResolvedValue({
      project: 'jarvis',
      session: 'Markdown document review',
      draft: '',
      working: false,
    }),
    openSession: vi.fn().mockResolvedValue({
      project: 'jarvis',
      session: 'Markdown document review',
      alreadyOpen: false,
    }),
    openProject: vi.fn().mockResolvedValue({ project: 'jarvis', alreadyOpen: false }),
    selectOption: vi.fn().mockResolvedValue('Selected option two.'),
    ...overrides,
  }
}

function textHandoff(): TextHandoffService {
  return {
    rememberForeground: vi.fn().mockResolvedValue(undefined),
    captureForeground: vi.fn().mockResolvedValue({
      handle: '12345',
      processId: 42,
      processName: 'Notepad',
      title: 'Untitled - Notepad',
    }),
    insert: vi.fn().mockResolvedValue({ title: 'Untitled - Notepad' }),
  }
}

function service(overrides: {
  desktop?: DesktopAdapter
  resolver?: ProjectResolver
  apps?: AppLauncher
  messages?: MessageSender
  messageContext?: MessageContext
  researcher?: WebResearcher
  codingAgent?: CodingAgentBridge
  fileResolver?: LocalFileResolver
  textHandoff?: TextHandoffService
} = {}): ActionService {
  return new ActionService(
    overrides.desktop ?? desktop(),
    () => null,
    () => [PROJECT],
    fetch,
    overrides.resolver ?? resolver(),
    overrides.apps ?? apps(),
    overrides.messages ?? messages(),
    overrides.messageContext ?? messageContext(),
    overrides.researcher ?? { research: vi.fn().mockResolvedValue('Research summary.') },
    overrides.codingAgent ?? codingAgent(),
    overrides.fileResolver ?? fileResolver(),
    undefined,
    overrides.textHandoff ?? textHandoff(),
  )
}

describe('safe daily workflow scenarios', () => {
  it('opens and focuses installed apps', async () => {
    const launcher = apps({
      findMatches: vi.fn().mockImplementation(async (transcript: string) => ({
        exact: /chrome/i.test(transcript)
          ? [{ id: 'chrome', name: 'Chrome', detail: 'Google Chrome' }]
          : [{ id: 'code', name: 'Visual Studio Code', detail: 'VS Code' }],
        similar: [],
      })),
    })
    const desktopAdapter = desktop()
    const actions = service({ apps: launcher, desktop: desktopAdapter })

    await expect(actions.plan('Open VS Code')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_app', appName: 'Visual Studio Code' } },
    })
    await expect(
      actions.execute({ type: 'open_app', appId: 'code', appName: 'Visual Studio Code' }),
    ).resolves.toEqual({ ok: true, message: 'Opened Visual Studio Code.' })
    expect(launcher.open).toHaveBeenCalledWith('code', 'Visual Studio Code')

    await expect(actions.plan('Focus Chrome')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'focus_app', appName: 'Chrome' } },
    })
    await expect(
      actions.execute({ type: 'focus_app', appId: 'chrome', appName: 'Chrome' }),
    ).resolves.toEqual({ ok: true, message: 'Focused Chrome.' })
    expect(launcher.focus).toHaveBeenCalledWith('chrome', 'Chrome')
  })

  it('opens a project, its terminal, a URL and a resolved file', async () => {
    const desktopAdapter = desktop()
    const files = fileResolver({
      search: vi.fn().mockResolvedValue([
        {
          id: 'C:\\Docs\\budget.pdf',
          name: 'budget.pdf',
          detail: 'C:\\Docs\\budget.pdf',
          path: 'C:\\Docs\\budget.pdf',
          score: 0.95,
        },
      ]),
    })
    const actions = service({ desktop: desktopAdapter, fileResolver: files })

    await expect(actions.plan('Open the AudioNarrator project in VS Code')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_project', projectName: 'AudioNarrator' } },
    })
    await actions.execute({ type: 'open_project', projectName: 'AudioNarrator' })
    expect(desktopAdapter.openProject).toHaveBeenCalledWith(PROJECT)

    await expect(actions.plan('Open a terminal in AudioNarrator')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_terminal', projectName: 'AudioNarrator' } },
    })
    await actions.execute({ type: 'open_terminal', projectName: 'AudioNarrator' })
    expect(desktopAdapter.openTerminal).toHaveBeenCalledWith(PROJECT)

    await expect(actions.plan('Open example.com')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_url', url: 'https://example.com/' } },
    })
    await actions.execute({ type: 'open_url', url: 'https://example.com/' })
    expect(desktopAdapter.openUrl).toHaveBeenCalledWith('https://example.com/')

    await expect(actions.plan('Find the file called budget pdf')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_path', path: 'C:\\Docs\\budget.pdf' } },
    })
    await actions.execute({ type: 'open_path', path: 'C:\\Docs\\budget.pdf' })
    expect(desktopAdapter.openPath).toHaveBeenCalledWith('C:\\Docs\\budget.pdf')
  })

  it('requires confirmation for text handoff and inserts after approval', async () => {
    const handoff = textHandoff()
    const actions = service({ textHandoff: handoff })

    const plan = await actions.plan('Type this: the build is ready')
    expect(plan).toMatchObject({
      kind: 'confirmation',
      proposal: { action: { type: 'type_text', text: 'the build is ready' } },
      target: { title: 'Untitled - Notepad' },
    })
    if (plan.kind !== 'confirmation') throw new Error('expected confirmation')

    await expect(actions.confirm(plan.confirmationId)).resolves.toEqual({
      ok: true,
      message: 'Typed the text into Untitled - Notepad.',
    })
    expect(handoff.insert).toHaveBeenCalledWith('the build is ready', {
      handle: '12345',
      processId: 42,
      processName: 'Notepad',
      title: 'Untitled - Notepad',
    })
  })

  it('sends an explicit Telegram message', async () => {
    const sender = messages()
    const actions = service({
      messages: sender,
      messageContext: messageContext({
        findContact: vi.fn().mockResolvedValue({
          platform: 'telegram',
          displayName: 'Alex',
        }),
      }),
    })

    await expect(
      actions.plan('Tell Alex on Telegram that the build is ready'),
    ).resolves.toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          type: 'send_message',
          platform: 'telegram',
          recipient: 'Alex',
          message: 'the build is ready',
        },
      },
    })
    await actions.execute({
      type: 'send_message',
      platform: 'telegram',
      recipient: 'Alex',
      alias: 'Alex',
      message: 'the build is ready',
    })
    expect(sender.send).toHaveBeenCalledWith('Alex', 'the build is ready')
  })

  it('runs the OpenCode status, send, read, session and project workflows', async () => {
    const agent = codingAgent()
    const actions = service({ codingAgent: agent })

    await expect(actions.plan('What is OpenCode working on?')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'read_agent_status', agent: 'opencode' } },
    })
    await actions.execute({ type: 'read_agent_status', agent: 'opencode' })
    expect(agent.getStatus).toHaveBeenCalled()

    await expect(actions.plan('Send this to OpenCode: add tests')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'send_agent_prompt', prompt: 'add tests' } },
    })
    await actions.execute({ type: 'send_agent_prompt', agent: 'opencode', prompt: 'add tests' })
    expect(agent.sendPrompt).toHaveBeenCalledWith('add tests')

    await expect(actions.plan("Read the coding agent's response")).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'read_agent_response', agent: 'opencode' } },
    })
    await actions.execute({ type: 'read_agent_response', agent: 'opencode' })
    expect(agent.readLatestResponse).toHaveBeenCalled()

    await expect(
      actions.plan('Open the Markdown document review session in OpenCode'),
    ).resolves.toMatchObject({
      kind: 'action',
      proposal: {
        action: {
          type: 'open_agent_session',
          session: 'Markdown document review',
        },
      },
    })
    await actions.execute({
      type: 'open_agent_session',
      agent: 'opencode',
      session: 'Markdown document review',
    })
    expect(agent.openSession).toHaveBeenCalledWith('Markdown document review')

    await expect(actions.plan('Open the Jarvis project in OpenCode')).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'open_agent_project', project: 'Jarvis' } },
    })
    await actions.execute({
      type: 'open_agent_project',
      agent: 'opencode',
      project: 'Jarvis',
    })
    expect(agent.openProject).toHaveBeenCalledWith('Jarvis')
  })

  it('runs web research and returns an unsupported result for incomplete text handoff', async () => {
    const researcher = { research: vi.fn().mockResolvedValue('A ninja was a covert agent.') }
    const actions = service({ researcher })

    await expect(
      actions.plan('Search ninja on Google and read its meaning'),
    ).resolves.toMatchObject({
      kind: 'action',
      proposal: { action: { type: 'research_web', query: 'ninja' } },
    })
    await expect(actions.execute({ type: 'research_web', query: 'ninja' })).resolves.toEqual({
      ok: true,
      message: 'A ninja was a covert agent.',
    })
    expect(researcher.research).toHaveBeenCalledWith('ninja')

    await expect(actions.plan('Type this')).resolves.toEqual({
      kind: 'unsupported',
      message: 'What should I type?',
    })
  })
})
