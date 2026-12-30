import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { MemoryStore, MEMORY_MAX_EPISODES } from '../src/main/memoryStore'

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'jarvis-memory-')), 'memory.json')
}

describe('MemoryStore', () => {
  it('persists facts and past-session episodes across reloads', async () => {
    const file = tempFile()
    const store = new MemoryStore(file)
    await store.load()

    store.rememberFact({
      topic: 'Ezanic skincare analysis',
      content: 'We compared azelaic acid 10-20% and salicylic acid 2% for post-acne marks.',
      tags: ['skincare', 'analysis'],
    })
    store.recordEpisode(
      'Speaking about Ezanic, what is your analysis?',
      'Use azelaic acid first; add salicylic acid later if tolerated.',
      ['read_last_messages'],
    )
    await store.flush()

    const reloaded = new MemoryStore(file)
    await reloaded.load()
    expect(reloaded.allFacts()).toHaveLength(1)
    expect(reloaded.allEpisodes()).toHaveLength(1)
    expect(reloaded.allEpisodes()[0].tools).toEqual(['read_last_messages'])
  })

  it('updates an existing fact by topic and merges aliases', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()

    store.rememberFact({
      topic: 'Mi Princesa',
      content: 'Telegram contact with one s.',
      aliases: ['Princesa'],
    })
    const updated = store.rememberFact({
      topic: 'Mi Princesa',
      content: 'Telegram contact, spelled Mi Princesa with one s.',
      aliases: ['Princessa'],
    })

    expect(store.allFacts()).toHaveLength(1)
    expect(updated.aliases).toEqual(expect.arrayContaining(['Princesa', 'Princessa']))
    expect(updated.content).toContain('one s')
  })

  it('resolves previously learned aliases to the canonical contact name', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()
    store.rememberContactAlias('Mi Princessa', 'Mi Princesa')

    expect(store.resolveAlias('Mi Princessa')?.canonical).toBe('Mi Princesa')
    expect(store.resolveAlias('princessa')?.canonical).toBe('Mi Princesa')
    expect(store.resolveAlias('Mi Princesa')?.canonical).toBe('Mi Princesa')
    expect(store.resolveAlias('someone else')).toBeUndefined()
  })

  it('recalls a previous topic when the user only mentions its subject', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()
    store.rememberFact({
      topic: 'Mana Bolt implementation analysis',
      content: 'We analyzed the mana bolt balance and proposed a cooldown fix.',
      aliases: ['mana bolt', 'Fire and Mana Bolt'],
      tags: ['project'],
    })
    store.recordEpisode(
      'Let us analyze the mana bolt numbers',
      'The mana bolt is over-costed at eight mana; lower the cost or raise damage.',
      [],
    )

    const results = store.search('speaking about mana bolt, what was your analysis?')
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].kind).toBe('fact')
    expect(results[0].topic).toContain('Mana Bolt')
    expect(results.some((result) => result.kind === 'episode')).toBe(true)

    const context = store.contextFor('speaking about mana bolt, what was your analysis?')
    expect(context).toContain('saved fact')
    expect(context).toContain('past session')
  })

  it('injects a compact durable summary into prompts', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()
    store.rememberFact({
      topic: 'Response style',
      content: 'The user prefers short, direct answers.',
      pinned: true,
    })

    expect(store.summary()).toContain('Response style')
    expect(store.contextFor('unrelated')).toBe('')
  })

  it('forgets one matching fact and reports candidates when ambiguous', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()
    store.rememberFact({ topic: 'Mana Bolt analysis', content: 'Cost should be lower.' })
    store.rememberFact({ topic: 'Mana Bolt cooldown', content: 'Cooldown should be longer.' })

    const ambiguous = store.forgetFact('mana bolt')
    expect(ambiguous.removed).toEqual([])
    expect(ambiguous.candidates).toEqual(['Mana Bolt analysis', 'Mana Bolt cooldown'])
    expect(store.allFacts()).toHaveLength(2)

    const removed = store.forgetFact('Mana Bolt analysis')
    expect(removed.removed.map((fact) => fact.topic)).toEqual(['Mana Bolt analysis'])
    expect(store.allFacts().map((fact) => fact.topic)).toEqual(['Mana Bolt cooldown'])
    expect(store.forgetFact('nothing here')).toEqual({ removed: [], candidates: [] })
  })

  it('bounds episode memory and supports clearing', async () => {
    const store = new MemoryStore(tempFile())
    await store.load()
    for (let index = 0; index < MEMORY_MAX_EPISODES + 5; index += 1) {
      store.recordEpisode(`question ${index}`, `answer ${index}`, [])
    }
    expect(store.allEpisodes()).toHaveLength(MEMORY_MAX_EPISODES)
    expect(store.allEpisodes()[0].user).toBe('question 5')

    await store.clear()
    expect(store.allFacts()).toEqual([])
    expect(store.allEpisodes()).toEqual([])
  })
})
