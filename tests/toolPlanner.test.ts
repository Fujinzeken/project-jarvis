import { describe, expect, it, vi } from 'vitest'

import { OpenAiToolPlanner } from '../src/main/toolPlanner'
import { createDefaultToolRegistry } from '../src/main/toolRegistry'
import type { ActionStep } from '../src/shared/actions'
import type { ProjectConfig } from '../src/shared/projects'

const PROJECT: ProjectConfig = {
  id: '6d28f90f-37b1-4f3b-a767-f49f79195c72',
  name: 'AudioNarrator',
  path: 'C:\\dev\\AudioNarrator',
  editor: 'vscode',
}

function toolResponse(name: string, args: Record<string, unknown>): Response {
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

function noToolResponse(): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: null } }] }), {
    status: 200,
  })
}

describe('structured tool planner', () => {
  it('parses one function call and builds a validated proposal', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolResponse('open_url', { url: 'example.com' }))
    const planner = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      fetchImpl,
    )

    await expect(planner.plan('Open example dot com', [])).resolves.toEqual({
      action: { type: 'open_url', url: 'https://example.com/' },
      summary: 'Open example.com in your browser',
    })

    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.tools).toHaveLength(8)
    expect(body.tool_choice).toBe('auto')
    expect(body.parallel_tool_calls).toBe(false)
    expect(body.messages[1]).toEqual({ role: 'user', content: 'Open example dot com' })
  })

  it('returns no proposal when the model chooses conversation', async () => {
    const planner = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      vi.fn<typeof fetch>().mockResolvedValue(noToolResponse()),
    )

    await expect(planner.plan('Tell me a joke', [])).resolves.toBeNull()
  })

  it('rejects malformed tool arguments and unknown tools', async () => {
    const malformed = new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              tool_calls: [
                { id: 'call_1', type: 'function', function: { name: 'open_url', arguments: '{' } },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    )
    const planner = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      vi.fn<typeof fetch>().mockResolvedValue(malformed),
    )
    await expect(planner.plan('Open something', [])).resolves.toBeNull()

    const hidden = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          toolResponse('send_message', { platform: 'telegram', recipient: 'A', message: 'B' }),
        ),
    )
    await expect(hidden.plan('Message someone', [])).resolves.toBeNull()
  })

  it('passes prior tool results back for a bounded follow-up', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(toolResponse('open_terminal', { project_name: 'AudioNarrator' }))
    const planner = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      fetchImpl,
    )
    const steps: ActionStep[] = [
      {
        action: { type: 'open_project', projectName: 'AudioNarrator', projectId: PROJECT.id },
        result: { ok: true, message: 'Opened AudioNarrator in VS Code.' },
      },
    ]

    await expect(
      planner.planFollowUp('Open AudioNarrator and then a terminal', steps, [PROJECT]),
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
    expect(body.messages[0].content).toContain('step 2 of at most 3')
  })

  it('never runs more than three steps', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const planner = new OpenAiToolPlanner(
      'sk-test-key-long-enough',
      createDefaultToolRegistry(),
      fetchImpl,
    )
    const steps: ActionStep[] = [1, 2, 3].map((index) => ({
      action: { type: 'read_agent_response', agent: 'opencode' },
      result: { ok: true, message: `Step ${index}` },
    }))

    await expect(planner.planFollowUp('Read OpenCode then continue', steps, [])).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
