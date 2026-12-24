import { describe, expect, it, vi } from 'vitest'

import { OpenAiResearchReasoner } from '../src/main/researchReasoner'

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
}

const SOURCES = [
  { title: 'AccuWeather Lagos', url: 'https://www.accuweather.com/en/ng/lagos/4607/weather-forecast/4607' },
]

describe('OpenAiResearchReasoner', () => {
  it('plans distinct search queries and cleans duplicates', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      completion(
        '```json\n{"queries":["Lagos weather today","Lagos weather today","Lagos forecast rain","Lagos temperature"]}\n```',
      ),
    )
    const reasoner = new OpenAiResearchReasoner(() => 'sk-test-key', fetchImpl)

    const queries = await reasoner.plan('Lagos weather today')

    expect(queries).toEqual([
      'Lagos weather today',
      'Lagos forecast rain',
      'Lagos temperature',
    ])
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))
    expect(body.model).toBe('gpt-6-luna')
    expect(body.messages[0].content).toContain('research planner')
  })

  it('reflects on gaps and synthesizes a report plus a spoken summary', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(completion('{"moreQueries":["Lagos weather tomorrow"]}'))
      .mockResolvedValueOnce(
        completion(
          JSON.stringify({
            report: 'Lagos will be warm [1].',
            summary: 'Lagos is warm today.',
          }),
        ),
      )
    const reasoner = new OpenAiResearchReasoner(() => 'sk-test-key', fetchImpl)

    await expect(reasoner.reflect('Lagos weather', '[1] AccuWeather')).resolves.toEqual({
      moreQueries: ['Lagos weather tomorrow'],
    })

    const synthesis = await reasoner.synthesize('Lagos weather', 'Findings [1]', SOURCES)
    expect(synthesis).toEqual({ report: 'Lagos will be warm [1].', summary: 'Lagos is warm today.' })

    const body = JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))
    const prompt = String(body.messages[1].content)
    expect(prompt).toContain('[1] AccuWeather Lagos')
    expect(prompt).toContain(SOURCES[0].url)
    expect(body.messages[0].content).toContain('ONLY the supplied findings')
  })

  it('can raise one HITL question with options and suppresses questions on resume', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        completion(
          JSON.stringify({
            moreQueries: [],
            question: 'Evidence is thin on X. Broaden to include Y?',
            options: ['Broaden to include Y', 'Keep current scope', 'Broaden to include Y'],
          }),
        ),
      )
      .mockResolvedValueOnce(
        completion('{"moreQueries":["Y evidence"],"question":"Should I ask again?"}'),
      )
    const reasoner = new OpenAiResearchReasoner(() => 'sk-test-key', fetchImpl)

    await expect(reasoner.reflect('topic', 'digest')).resolves.toEqual({
      moreQueries: [],
      question: {
        text: 'Evidence is thin on X. Broaden to include Y?',
        options: ['Broaden to include Y', 'Keep current scope'],
      },
    })

    const resumed = await reasoner.reflect('topic', 'digest', undefined, {
      context: 'Broaden to include Y',
      allowQuestion: false,
    })
    expect(resumed).toEqual({ moreQueries: ['Y evidence'] })

    const body = JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))
    expect(String(body.messages[1].content)).toContain('Broaden to include Y')
    expect(String(body.messages[0].content)).toContain('Do not ask the user a question')
  })

  it('rejects malformed JSON and missing keys instead of inventing a plan', async () => {
    const malformed = new OpenAiResearchReasoner(
      () => 'sk-test-key',
      vi.fn<typeof fetch>().mockResolvedValue(completion('not json at all')),
    )
    await expect(malformed.plan('anything')).rejects.toThrow()

    const noKey = new OpenAiResearchReasoner(() => null, vi.fn())
    await expect(noKey.plan('anything')).rejects.toThrow('needs an OpenAI API key')
  })
})
