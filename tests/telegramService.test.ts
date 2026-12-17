import { describe, expect, it } from 'vitest'

import { collapseRepeatedLetters } from '../src/main/telegramService'

describe('Telegram spelling normalization', () => {
  it('collapses doubled letters so STT spellings can be retried', () => {
    expect(collapseRepeatedLetters('Mi Princessa')).toBe('Mi Princesa')
    expect(collapseRepeatedLetters('Mi Princesa')).toBe('Mi Princesa')
    expect(collapseRepeatedLetters('Cybelle')).toBe('Cybele')
  })

  it('preserves normal names, punctuation and case', () => {
    expect(collapseRepeatedLetters('Alex One')).toBe('Alex One')
    expect(collapseRepeatedLetters("Cybele's Uncle 2")).toBe("Cybele's Uncle 2")
  })
})
