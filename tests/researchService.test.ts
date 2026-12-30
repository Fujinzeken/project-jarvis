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
  it('summarizes provider results without opening browser tabs', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(completion('A ninja was a covert agent.'))
    const service = new WebResearchService(() => 'sk-test-key', provider, fetchImpl)

    await expect(service.research('ninja')).resolves.toBe('A ninja was a covert agent.')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const init = fetchImpl.mock.calls[0][1] as RequestInit
    expect(String(init.body)).toContain('wikipedia.org')
  })

  it('reports provider failure without inventing an answer', async () => {
    const service = new WebResearchService(
      () => 'sk-test-key',
      { search: vi.fn().mockRejectedValue(new Error('provider unavailable')) },
      vi.fn(),
    )

    const result = await service.research('ninja')
    expect(result).toContain('could not read')
    expect(result).not.toContain('Google')
  })

  it('explains when summarization needs an OpenAI key', async () => {
    const service = new WebResearchService(() => null, provider, vi.fn())

    await expect(service.research('ninja')).resolves.toContain('needs an OpenAI key')
  })

  it('returns a condensed excerpt without claiming it opened a page', async () => {
    const service = new WebResearchService(
      () => 'sk-test-key',
      provider,
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 })),
    )

    const result = await service.research('ninja')
    expect(result).toContain('Here is what I could read')
    expect(result).not.toContain('opened Google')
  })
})
