import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
}))

import {
  OpenCodeApiRequestError,
  OpenCodeApiUnavailableError,
  type OpenCodeApi,
} from '../src/main/openCodeApi'
import { OpenCodeService } from '../src/main/openCodeService'

function harness(overrides: Partial<OpenCodeApi> = {}) {
  const api = {
    findSession: vi.fn().mockResolvedValue({
      id: 'ses_1',
      title: 'Markdown document review',
      projectID: 'project_1',
      directory: 'C:\\dev\\jarvis',
    }),
    sendPrompt: vi.fn().mockResolvedValue(undefined),
    latestAssistantMessages: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as OpenCodeApi

  const service = new OpenCodeService(() => null, fetch, () => undefined, api)
  const run = vi.fn()
  ;(service as unknown as { run: typeof run }).run = run
  return { service, api, run }
}

function status(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    session: 'Markdown document review',
    project: 'jarvis',
    draft: '',
    working: false,
    ...overrides,
  }
}

describe('OpenCode service API path', () => {
  it('sends prompts through the local API when the active session resolves', async () => {
    const { service, api, run } = harness()
    run.mockResolvedValue(status())

    await service.sendPrompt('Add the tests.')

    expect(api.findSession).toHaveBeenCalledWith('Markdown document review', 'jarvis')
    expect(api.sendPrompt).toHaveBeenCalledWith('ses_1', 'Add the tests.')
    expect(run).not.toHaveBeenCalledWith('send', expect.anything())
  })

  it('refuses a real draft unless the user explicitly replaces it', async () => {
    const { service, api, run } = harness()
    run.mockResolvedValue(status({ draft: 'unsent words' }))

    await expect(service.sendPrompt('Add the tests.')).rejects.toThrow(/already has a draft/)
    expect(api.sendPrompt).not.toHaveBeenCalled()

    run.mockImplementation(async (mode: string) => {
      if (mode === 'status') return status({ draft: 'unsent words' })
      if (mode === 'clear-draft') return { ok: true }
      return { ok: false, message: 'unexpected send fallback' }
    })
    await service.sendPrompt('Add the tests.', { clearDraft: true })
    expect(run).toHaveBeenCalledWith('clear-draft')
    expect(api.sendPrompt).toHaveBeenCalledWith('ses_1', 'Add the tests.')
  })

  it('falls back to the desktop bridge only when the local API is unavailable', async () => {
    const { service, api, run } = harness({
      findSession: vi.fn().mockRejectedValue(new OpenCodeApiUnavailableError()),
    })
    run.mockImplementation(async (mode: string) => {
      if (mode === 'status') return status()
      if (mode === 'send') return { ok: true }
      return { ok: true }
    })

    await service.sendPrompt('Add the tests.')
    expect(run).toHaveBeenCalledWith('send', { prompt: 'Add the tests.', clearDraft: undefined })
    expect(api.sendPrompt).not.toHaveBeenCalled()
  })

  it('does not duplicate a send when the API request itself fails', async () => {
    const { service, api, run } = harness({
      sendPrompt: vi.fn().mockRejectedValue(new OpenCodeApiRequestError('HTTP 500')),
    })
    run.mockResolvedValue(status())

    await expect(service.sendPrompt('Add the tests.')).rejects.toThrow('HTTP 500')
    expect(run).not.toHaveBeenCalledWith('send', expect.anything())
    expect(api.sendPrompt).toHaveBeenCalledOnce()
  })

  it('reads and summarizes the latest assistant messages without reading the UI', async () => {
    const latestAssistantMessages = vi
      .fn()
      .mockResolvedValue(['The latest answer from OpenCode.'])
    const { run } = harness({ latestAssistantMessages })
    run.mockResolvedValue(status())
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'Spoken summary.' } }] }), {
        status: 200,
      }),
    )
    const contextual = new OpenCodeService(() => 'sk-test', fetchImpl, () => undefined, {
      findSession: vi.fn().mockResolvedValue({
        id: 'ses_1',
        title: 'Markdown document review',
        projectID: 'project_1',
        directory: 'C:\\dev\\jarvis',
      }),
      sendPrompt: vi.fn(),
      latestAssistantMessages,
    } as unknown as OpenCodeApi)
    ;(contextual as unknown as { run: typeof run }).run = run

    await expect(contextual.readLatestResponse()).resolves.toBe('Spoken summary.')
    expect(latestAssistantMessages).toHaveBeenCalledWith('ses_1', 5)
    expect(run).not.toHaveBeenCalledWith('read')
  })

  it('resolves and sends a chosen option through the API', async () => {
    const latestAssistantMessages = vi
      .fn()
      .mockResolvedValue(['1. Use exponential backoff\n2. Keep the fixed backoff'])
    const { service, api, run } = harness({ latestAssistantMessages })
    run.mockResolvedValue(status())

    await expect(service.selectOption('two')).resolves.toBe(
      'Selected option 2 (“Keep the fixed backoff”) in OpenCode.',
    )
    expect(api.sendPrompt).toHaveBeenCalledWith('ses_1', '2. Keep the fixed backoff')
  })

  it('does not treat an ordinary latest message as an option list', async () => {
    const latestAssistantMessages = vi.fn().mockResolvedValue(['OK'])
    const { service, api, run } = harness({ latestAssistantMessages })
    run.mockResolvedValue(status())

    await expect(service.selectOption('two')).rejects.toThrow(
      /does not currently show a numbered or lettered option list/,
    )
    expect(api.sendPrompt).not.toHaveBeenCalled()
  })

  it('fails closed instead of reading old transcript bullets when the latest turn has no text', async () => {
    const latestAssistantMessages = vi.fn().mockResolvedValue([])
    const { service, api, run } = harness({ latestAssistantMessages })
    run.mockResolvedValue(status())

    await expect(service.selectOption('two')).rejects.toThrow(
      /does not currently show a numbered or lettered option list/,
    )
    expect(run).not.toHaveBeenCalledWith('read')
    expect(api.sendPrompt).not.toHaveBeenCalled()
  })
})
