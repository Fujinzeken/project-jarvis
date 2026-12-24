import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { CredentialStore } from '../src/main/credentials'

const temporaryDirectory = join(process.cwd(), '.test-tmp-credentials')
const credentialPath = join(temporaryDirectory, 'credentials.json')
const TEST_KEY = 'sk-test-key-that-must-never-be-stored-in-plaintext'

const fakeSecureStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (value: string) =>
    Buffer.from(`encrypted:${[...value].reverse().join('')}`),
  decryptStringAsync: async (value: Buffer) => ({
    result: [...value.toString().replace('encrypted:', '')].reverse().join(''),
    shouldReEncrypt: false,
  }),
}

describe('encrypted credential storage', () => {
  afterEach(async () => {
    await rm(temporaryDirectory, { recursive: true, force: true })
  })

  it('persists the key through the secure adapter without plaintext on disk', async () => {
    const store = new CredentialStore(credentialPath, fakeSecureStorage)
    await store.load()
    await store.save(TEST_KEY)

    const raw = await readFile(credentialPath, 'utf8')
    expect(raw).not.toContain(TEST_KEY)
    expect(store.getStatus()).toMatchObject({ configured: true, model: 'gpt-transcribe' })

    const reloaded = new CredentialStore(credentialPath, fakeSecureStorage)
    await expect(reloaded.load()).resolves.toBe(TEST_KEY)
  })

  it('stores a separate Tavily key alongside the OpenAI key without plaintext', async () => {
    const store = new CredentialStore(credentialPath, fakeSecureStorage)
    await store.load()
    await store.save(TEST_KEY)
    await store.saveTavilyKey('tvly-test-key-long-enough')

    const raw = await readFile(credentialPath, 'utf8')
    expect(raw).not.toContain(TEST_KEY)
    expect(raw).not.toContain('tvly-test-key-long-enough')

    const reloaded = new CredentialStore(credentialPath, fakeSecureStorage)
    await reloaded.load()
    expect(reloaded.getTavilyKey()).toBe('tvly-test-key-long-enough')
    expect(reloaded.getTavilyStatus().configured).toBe(true)

    await reloaded.clear()
    expect(reloaded.getTavilyKey()).toBe('tvly-test-key-long-enough')
    await reloaded.clearTavilyKey()
    expect(reloaded.getTavilyKey()).toBeNull()
    await expect(readFile(credentialPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes the credential and reports fallback state', async () => {
    const store = new CredentialStore(credentialPath, fakeSecureStorage)
    await store.load()
    await store.save(TEST_KEY)
    await store.clear()

    expect(store.getApiKey()).toBeNull()
    expect(store.getStatus().configured).toBe(false)
    await expect(readFile(credentialPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
