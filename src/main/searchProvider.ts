import { chromium, type Browser } from 'playwright-core'

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

export interface SearchResponse {
  results: SearchResult[]
  pageText: string
}

export interface SearchProvider {
  search(query: string): Promise<SearchResponse>
}

export class BingPlaywrightProvider implements SearchProvider {
  async search(query: string): Promise<SearchResponse> {
    let browser: Browser | null = null
    try {
      try {
        browser = await chromium.launch({ channel: 'chrome', headless: true })
      } catch {
        browser = await chromium.launch({ channel: 'msedge', headless: true })
      }

      const page = await browser.newPage({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      })
      await page.goto(
        `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=6`,
        { waitUntil: 'domcontentloaded', timeout: 20_000 },
      )
      await page.waitForTimeout(700)

      const results = await page.locator('li.b_algo').evaluateAll((nodes) =>
        nodes.slice(0, 6).map((node) => {
          const heading = node.querySelector('h2')
          const anchor = heading?.querySelector('a')
          const snippet =
            node.querySelector('.b_caption p') ??
            node.querySelector('.b_lineclamp2') ??
            node.querySelector('.b_algoSlug')
          return {
            title: (heading?.textContent ?? '').trim(),
            url: anchor?.getAttribute('href') ?? '',
            snippet: (snippet?.textContent ?? '').trim(),
          }
        }),
      )
      const bodyText = await page.locator('body').innerText()
      const pageText = [
        results.map((result) => `${result.title}\n${result.snippet}`).join('\n\n'),
        bodyText,
      ]
        .join('\n\n')
        .slice(0, 16_000)

      return {
        results: results.filter((result) => result.title && /^https?:\/\//i.test(result.url)),
        pageText,
      }
    } finally {
      await browser?.close().catch(() => undefined)
    }
  }
}
