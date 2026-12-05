import { describe, expect, it, vi } from 'vitest'

import {
  OpenCodeApi,
  OpenCodeApiRequestError,
  OpenCodeApiUnavailableError,
} from '../src/main/openCodeApi'

function harness(stdout: string) {
  const discover = vi.fn().mockResolvedValue('C:\\OpenCode\\opencode-cli.exe')
  const run = vi.fn().mockResolvedValue(stdout)
  return { api: new OpenCodeApi(discover, run), discover, run }
}

describe('OpenCode local API client', () => {
  it('lists sessions and projects through the CLI API', async () => {
    const { api, run } = harness(
      JSON.stringify({
        data: [
          {
            id: 'ses_1',
            title: 'Markdown document review',
            projectID: 'project_1',
            directory: 'C:\\dev\\jarvis',
          },
        ],
      }),
    )

    await expect(api.listSessions()).resolves.toEqual([
      {
        id: 'ses_1',
        title: 'Markdown document review',
        projectID: 'project_1',
        directory: 'C:\\dev\\jarvis',
      },
    ])
    expect(run).toHaveBeenCalledWith('C:\\OpenCode\\opencode-cli.exe', ['GET', '/api/session'])
  })

  it('sends a prompt to a session without UI automation', async () => {
    const { api, run } = harness(JSON.stringify({ data: { id: 'msg_1' } }))

    await api.sendPrompt('ses_1', 'Add the tests.')

    expect(run).toHaveBeenCalledWith('C:\\OpenCode\\opencode-cli.exe', [
      'session.prompt',
      '--param',
      'sessionID=ses_1',
      '--data',
      JSON.stringify({ text: 'Add the tests.' }),
    ])
  })

  it('reads the latest assistant text and ignores empty tool-only messages', async () => {
    const { api } = harness(
      JSON.stringify({
        data: [
          { content: [{ type: 'text', text: 'The latest answer.' }] },
          { content: [{ type: 'tool', id: 'call_1' }] },
        ],
      }),
    )

    await expect(api.latestAssistantMessages('ses_1', 5)).resolves.toEqual(['The latest answer.'])
  })

  it('resolves a session by title and project directory', async () => {
    const { api } = harness(
      JSON.stringify({
        data: [
          {
            id: 'ses_other',
            title: 'Markdown document review',
            projectID: 'project_2',
            directory: 'C:\\dev\\other',
          },
          {
            id: 'ses_jarvis',
            title: 'Markdown document review',
            projectID: 'project_1',
            directory: 'C:\\dev\\jarvis',
          },
        ],
      }),
    )

    await expect(api.findSession('markdown document review', 'jarvis')).resolves.toMatchObject({
      id: 'ses_jarvis',
    })
  })

  it('fails clearly when the CLI is not installed or the request errors', async () => {
    const unavailable = new OpenCodeApi(
      vi.fn().mockResolvedValue(null),
      vi.fn(),
    )
    await expect(unavailable.listSessions()).rejects.toBeInstanceOf(OpenCodeApiUnavailableError)

    const failing = new OpenCodeApi(
      vi.fn().mockResolvedValue('C:\\OpenCode\\opencode-cli.exe'),
      vi.fn().mockRejectedValue(new OpenCodeApiRequestError('HTTP 500')),
    )
    await expect(failing.listSessions()).rejects.toBeInstanceOf(OpenCodeApiRequestError)
  })
})
