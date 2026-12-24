import { z } from 'zod'

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

export interface SearchResponse {
  results: SearchResult[]
  pageText: string
  provider?: 'tavily' | 'duckduckgo'
}

export interface SearchProvider {
  search(query: string): Promise<SearchResponse>
}

const MAX_PAGE_TEXT = 16_000
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const tavilyResponseSchema = z.object({
  answer: z.string().nullable().optional(),
  results: z
    .array(
      z.object({
        title: z.string().default(''),
        url: z.string().default(''),
        content: z.string().default(''),
      }),
    )
    .default([]),
})

/**
 * Tavily is an LLM-oriented search API: it returns clean ranked results, snippets
 * and an optional synthesized answer instead of requiring HTML scraping.
 */
export class TavilySearchProvider implements SearchProvider {
  constructor(
    private readonly apiKey: string | (() => string | null),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async search(query: string): Promise<SearchResponse> {
    const apiKey = typeof this.apiKey === 'function' ? this.apiKey() : this.apiKey
    if (!apiKey) throw new Error('Tavily API key is not configured.')

    const response = await this.fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        search_depth: 'basic',
        max_results: 6,
        include_answer: true,
        include_raw_content: false,
      }),
    })
    if (!response.ok) {
      throw new Error(`Tavily search failed (HTTP ${response.status}).`)
    }

    const parsed = tavilyResponseSchema.parse(await response.json())
    const results = parsed.results
      .filter((result) => result.title.trim() && /^https?:\/\//i.test(result.url))
      .map((result) => ({
        title: result.title.trim(),
        url: result.url,
        snippet: result.content.trim(),
      }))

    const answer = parsed.answer?.trim()
    const pageText = [
      answer ? `Answer: ${answer}` : '',
      ...results.map((result) => `${result.title}\n${result.url}\n${result.snippet}`),
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, MAX_PAGE_TEXT)

    return { results, pageText, provider: 'tavily' }
  }
}

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function stripTags(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function resolveDuckDuckGoUrl(rawHref: string): string {
  const href = decodeHtmlEntities(rawHref)
  if (/^https?:\/\//i.test(href)) return href
  const normalized = href.startsWith('//')
    ? `https:${href}`
    : href.startsWith('/')
      ? `https://duckduckgo.com${href}`
      : null
  if (!normalized) return ''
  try {
    const url = new URL(normalized)
    const target = url.searchParams.get('uddg')
    if (target) return decodeURIComponent(target)
    return normalized
  } catch {
    return ''
  }
}

/**
 * Keyless fallback. Plain HTTP fetch works where the headless browser gets the
 * DuckDuckGo bot challenge; the result markup is parsed defensively.
 */
export class DuckDuckGoHtmlProvider implements SearchProvider {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string): Promise<SearchResponse> {
    const response = await this.fetchImpl(
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
    )
    if (!response.ok) {
      throw new Error(`DuckDuckGo search failed (HTTP ${response.status}).`)
    }
    const html = await response.text()
    if (/Unfortunately, bots use DuckDuckGo too|anomaly-modal/i.test(html)) {
      throw new Error('DuckDuckGo blocked the search request.')
    }

    const snippets = [
      ...html.matchAll(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi),
    ].map((match) => stripTags(match[1]))

    const results: SearchResult[] = []
    for (const match of html.matchAll(
      /<a\b([^>]*class="[^"]*result__a[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi,
    )) {
      const attributes = match[1]
      const href = attributes.match(/href="([^"]*)"/i)?.[1] ?? ''
      const url = resolveDuckDuckGoUrl(href)
      const title = stripTags(match[2])
      if (!title || !/^https?:\/\//i.test(url)) continue
      results.push({
        title,
        url,
        snippet: snippets[results.length] ?? '',
      })
      if (results.length >= 8) break
    }

    if (results.length === 0) {
      throw new Error('DuckDuckGo returned no readable results.')
    }

    const pageText = results
      .map((result) => `${result.title}\n${result.url}\n${result.snippet}`)
      .join('\n\n')
      .slice(0, MAX_PAGE_TEXT)

    return { results, pageText, provider: 'duckduckgo' }
  }
}

/** Tries providers in order and uses the next one when one fails or has no key. */
export class FallbackSearchProvider implements SearchProvider {
  constructor(private readonly providers: SearchProvider[]) {}

  async search(query: string): Promise<SearchResponse> {
    let lastError: unknown
    for (const provider of this.providers) {
      try {
        return await provider.search(query)
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('No search provider is available.')
  }
}

export function createSearchProvider(
  getTavilyKey: () => string | null = () => null,
  fetchImpl: typeof fetch = fetch,
): SearchProvider {
  return new FallbackSearchProvider([
    new TavilySearchProvider(getTavilyKey, fetchImpl),
    new DuckDuckGoHtmlProvider(fetchImpl),
  ])
}
