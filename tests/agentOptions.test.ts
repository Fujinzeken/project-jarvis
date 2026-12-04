import { describe, expect, it } from 'vitest'

import { extractOptions, resolveOption } from '../src/main/agentOptions'

describe('OpenCode option parsing', () => {
  const numbered = [
    'Some agent explanation.',
    '1. Use exponential backoff',
    '2. Keep the fixed five-minute backoff',
    '3. Add a hard failure cap',
    'Copy response',
    'Send',
  ].join('\n')

  it('extracts the latest numbered option list and ignores numbered questions', () => {
    const options = extractOptions(
      [
        '1. Should we clear caches on a failed fold?',
        '2. The 5-minute backoff is a fixed sleep. Would you rather use exponential backoff?',
        '',
        numbered,
      ].join('\n'),
    )

    expect(options.map((option) => option.text)).toEqual([
      'Use exponential backoff',
      'Keep the fixed five-minute backoff',
      'Add a hard failure cap',
    ])
  })

  it('resolves ordinals, letters and matching text to a sendable answer', () => {
    const options = extractOptions(numbered)

    expect(resolveOption('two', options)).toMatchObject({
      option: { text: 'Keep the fixed five-minute backoff' },
      sendText: '2. Keep the fixed five-minute backoff',
    })
    expect(resolveOption('hard failure', options).option.text).toBe('Add a hard failure cap')
  })

  it('supports lettered and bulleted option lists', () => {
    const lettered = extractOptions(['A. Keep the fixed backoff', 'B. Use exponential backoff'].join('\n'))
    expect(resolveOption('b', lettered).sendText).toBe('B. Use exponential backoff')

    const bulleted = extractOptions(['\u0007 More reliable', '\u0007 Easier to test'].join('\n'))
    expect(resolveOption('second', bulleted).sendText).toBe('Easier to test')
  })

  it('fails clearly when no option or no list is available', () => {
    expect(() => resolveOption('two', [])).toThrow(/does not currently show/)
    expect(() => resolveOption('nine', extractOptions(numbered))).toThrow(/only shows 3 options/)
    expect(() => resolveOption('something else', extractOptions(numbered))).toThrow(
      /No OpenCode option matches/,
    )
  })
})
