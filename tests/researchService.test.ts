import { describe, expect, it, vi } from 'vitest'

import { WebResearchService } from '../src/main/researchService'
import type { SearchProvider } from '../src/main/searchProvider'

function completion(text: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
    status: 200,
  })
}

const provider: SearchProvider = {
  search: vi.fn().mockResolvedValue({
    results: [
      {
        title: 'Ninja - Wikipedia',
        url: 'https://en.wikipedia.org/wiki/Ninja',
        snippet: 'A ninja was a covert agent in feudal Japan.',
      },
    ],
    pageText: 'A ninja was a covert agent or mercenary in feudal Japan.',
  }),
}

describe('web research', () => {
  it('opens the visible search and summarizes provider results', async () => {
    const openBrowser = vi.fn().mockResolvedValue(undefined)
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(completion('A ninja was a covert agent.'))
    const service = new WebResearchService(
      () => 'sk-test-key',
      provider,
      fetchImpl,
      openBrowser,
    )

    await expect(service.research('ninja')).resolves.toBe('A ninja was a covert agent.')
    expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('google.com/search'))
    const init = fetchImpl.mock.calls[0][1] as RequestInit
    expect(String(init.body)).toContain('wikipedia.org')
  })

  it('reports browser extraction failure without inventing an answer', async () => {
    const service = new WebResearchService(
      () => 'sk-test-key',
      { search: vi.fn().mockRejectedValue(new Error('browser unavailable')) },
      vi.fn(),
      vi.fn().mockResolvedValue(undefined),
    )

    await expect(service.research('ninja')).resolves.toContain('could not read')
  })

  it('still opens the browser when summarization is unavailable', async () => {
    const openBrowser = vi.fn().mockResolvedValue(undefined)
    const service = new WebResearchService(
      () => null,
      provider,
      vi.fn(),
      openBrowser,
    )

    await expect(service.research('ninja')).resolves.toContain('needs an OpenAI key')
    expect(openBrowser).toHaveBeenCalledOnce()
  })
})
