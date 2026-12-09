import { describe, expect, it } from 'vitest'

import { createDefaultToolRegistry } from '../src/main/toolRegistry'

describe('tool registry', () => {
  const registry = createDefaultToolRegistry()

  it('exposes only safe, autonomous tools to the planner', () => {
    const names = registry.toOpenAiTools('win32').map((tool) => tool.function.name)

    expect(names).toEqual(
      expect.arrayContaining([
        'open_url',
        'open_project',
        'open_terminal',
        'open_app',
        'focus_app',
        'research_web',
        'read_agent_response',
        'read_agent_status',
      ]),
    )
    expect(names).not.toContain('send_message')
    expect(names).not.toContain('send_agent_prompt')
    expect(names).not.toContain('open_path')
    expect(names).not.toContain('open_agent_session')
    expect(names).not.toContain('open_agent_project')
    expect(names).not.toContain('select_agent_option')
  })

  it('normalizes tool arguments with the shared URL safety rules', () => {
    expect(registry.buildProposal('open_url', { url: 'example.com' }, 'win32')).toEqual({
      action: { type: 'open_url', url: 'https://example.com/' },
      summary: 'Open example.com in your browser',
    })
    expect(registry.buildProposal('open_url', { url: 'javascript:alert(1)' }, 'win32')).toBeNull()
  })

  it('rejects hidden or unknown tools even if the model asks for them', () => {
    expect(
      registry.buildProposal(
        'send_message',
        { platform: 'telegram', recipient: 'Test', message: 'Hello' },
        'win32',
      ),
    ).toBeNull()
    expect(registry.buildProposal('delete_everything', {}, 'win32')).toBeNull()
  })

  it('builds normalized project and app proposals', () => {
    expect(
      registry.buildProposal('open_terminal', { project_name: 'AudioNarrator' }, 'win32'),
    ).toMatchObject({
      action: { type: 'open_terminal', projectName: 'AudioNarrator' },
      summary: 'Open a terminal in AudioNarrator',
    })
    expect(registry.buildProposal('focus_app', { app_name: 'Chrome' }, 'win32')).toMatchObject({
      action: { type: 'focus_app', appName: 'Chrome' },
      summary: 'Focus Chrome',
    })
  })

  it('exposes every registered tool to the agent runtime', () => {
    const names = registry.toAgentTools('win32').map((tool) => tool.function.name)

    expect(names).toEqual(
      expect.arrayContaining([
        'send_message',
        'send_agent_prompt',
        'type_text',
        'open_path',
        'select_agent_option',
        'open_agent_session',
      ]),
    )
    expect(names).toHaveLength(registry.list().length)
  })

  it('builds high-impact proposals through the agent view only', () => {
    const input = { platform: 'telegram', recipient: 'Mi Princesa', message: 'hello' }

    expect(registry.buildProposal('send_message', input, 'win32')).toBeNull()
    expect(registry.buildAgentProposal('send_message', input, 'win32')).toMatchObject({
      action: { type: 'send_message', recipient: 'Mi Princesa', message: 'hello' },
      summary: 'Send a Telegram message to Mi Princesa',
    })
  })

  it('passes an explicit draft replacement through the agent view', () => {
    expect(
      registry.buildAgentProposal(
        'send_agent_prompt',
        { prompt: 'fix the bug', clear_draft: true },
        'win32',
      ),
    ).toMatchObject({
      action: { type: 'send_agent_prompt', prompt: 'fix the bug', clearDraft: true },
    })
  })
})
