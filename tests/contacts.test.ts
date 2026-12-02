import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ContactStore } from '../src/main/contacts'

const temporaryDirectory = join(process.cwd(), '.test-tmp-contacts')
const contactsPath = join(temporaryDirectory, 'contacts.json')

describe('local contact context', () => {
  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('learns and reloads a contact alias and platform', async () => {
    const store = new ContactStore(contactsPath)
    await store.remember('Alex', 'telegram', 'Alex Example')
    await store.remember('Alex', 'telegram', 'Alex Example')

    expect(store.find('alex')).toHaveLength(1)
    expect(store.find('Alex')[0]).toMatchObject({
      alias: 'Alex',
      platform: 'telegram',
      displayName: 'Alex Example',
      useCount: 2,
    })
    expect(await readFile(contactsPath, 'utf8')).not.toContain('undefined')
  })

  it('returns no platform for unknown aliases', () => {
    const store = new ContactStore(contactsPath)
    expect(store.find('Unknown')).toEqual([])
  })
})
