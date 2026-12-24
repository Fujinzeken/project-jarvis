import { describe, expect, it, vi } from 'vitest'

import {
  DuckDuckGoHtmlProvider,
  FallbackSearchProvider,
  TavilySearchProvider,
  createSearchProvider,
} from '../src/main/searchProvider'

function tavilyResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

const DDG_HTML = `
<div class="result results_links">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.accuweather.com%2Fen%2Fng%2Flagos%2F4607&amp;rut=abc">Lagos, Lagos, Nigeria Hourly Weather | AccuWeather</a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Hourly weather forecast in Lagos, Nigeria. Check current conditions.</a>
</div>
<div class="result results_links">
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fweather.com%2Fng%2Flagos%2Fcity%2Flagos%2Ftoday&amp;rut=def">Weather Forecast and Conditions for Lagos, Lagos, Nigeria</a>
  <a class="result__snippet">Today&#x27;s Lagos weather forecast and conditions.</a>
</div>
`

describe('TavilySearchProvider', () => {
  it('sends an agent-oriented Tavily request and maps answer and results', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      tavilyResponse({
        answer: 'Lagos is about 31C with a chance of afternoon thunderstorms.',
        results: [
          {
            title: 'Lagos, Nigeria Weather Today | AccuWeather',
            url: 'https://www.accuweather.com/en/ng/lagos/4607/weather-forecast/4607',
            content: 'High 31C, rain chance 55%.',
          },
          {
            title: 'bad result',
            url: 'javascript:alert(1)',
            content: 'ignored',
          },
        ],
      }),
    )
    const provider = new TavilySearchProvider(() => 'tvly-test-key-long-enough', fetchImpl)

    const response = await provider.search('weather Lagos Nigeria today')

    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.tavily.com/search')
    const init = fetchImpl.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tvly-test-key-long-enough' })
    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({
      query: 'weather Lagos Nigeria today',
      include_answer: true,
      max_results: 6,
    })
    expect(response.provider).toBe('tavily')
    expect(response.results).toHaveLength(1)
    expect(response.results[0]).toMatchObject({
      title: 'Lagos, Nigeria Weather Today | AccuWeather',
      snippet: 'High 31C, rain chance 55%.',
    })
    expect(response.pageText).toContain('Answer: Lagos is about 31C')
    expect(response.pageText).toContain('accuweather.com')
  })

  it('fails cleanly without a key so the fallback provider can run', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = new TavilySearchProvider(() => null, fetchImpl)

    await expect(provider.search('weather Lagos')).rejects.toThrow('Tavily API key is not configured.')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('DuckDuckGoHtmlProvider', () => {
  it('parses result links, snippets and decoded redirect URLs', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(DDG_HTML, { status: 200 }))
    const provider = new DuckDuckGoHtmlProvider(fetchImpl)

    const response = await provider.search('weather Lagos Nigeria today')

    expect(String(fetchImpl.mock.calls[0][0])).toContain('html.duckduckgo.com/html/?q=weather')
    expect(response.provider).toBe('duckduckgo')
    expect(response.results).toEqual([
      {
        title: 'Lagos, Lagos, Nigeria Hourly Weather | AccuWeather',
        url: 'https://www.accuweather.com/en/ng/lagos/4607',
        snippet: 'Hourly weather forecast in Lagos, Nigeria. Check current conditions.',
      },
      {
        title: 'Weather Forecast and Conditions for Lagos, Lagos, Nigeria',
        url: 'https://weather.com/ng/lagos/city/lagos/today',
        snippet: "Today's Lagos weather forecast and conditions.",
      },
    ])
    expect(response.pageText).toContain('Lagos, Nigeria Hourly Weather')
  })

  it('rejects a DuckDuckGo bot challenge instead of returning empty results', async () => {
    const provider = new DuckDuckGoHtmlProvider(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('Unfortunately, bots use DuckDuckGo too. Select all squares containing a duck', {
            status: 202,
          }),
        ),
    )

    await expect(provider.search('weather Lagos')).rejects.toThrow('blocked')
  })
})

describe('FallbackSearchProvider', () => {
  it('uses the next provider when the first fails', async () => {
    const fallback = new FallbackSearchProvider([
      { search: vi.fn().mockRejectedValue(new Error('no key')) },
      {
        search: vi.fn().mockResolvedValue({
          results: [{ title: 'ok', url: 'https://example.com', snippet: 'ok' }],
          pageText: 'ok',
          provider: 'duckduckgo',
        }),
      },
    ])

    await expect(fallback.search('anything')).resolves.toMatchObject({ provider: 'duckduckgo' })
  })

  it('creates a Tavily-first provider that can run keyless', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(DDG_HTML, { status: 200 }))

    const response = await createSearchProvider(() => null, fetchImpl).search('weather Lagos')
    expect(response.provider).toBe('duckduckgo')
    expect(String(fetchImpl.mock.calls[0][0])).toContain('duckduckgo.com')
  })
})
