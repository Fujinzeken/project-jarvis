import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import { apiKeySchema, type ApiKeyStatus } from '../shared/contracts'

export const OPENAI_TRANSCRIPTION_MODEL = 'gpt-transcribe'

const credentialFileSchema = z.object({
  version: z.literal(1),
  encryptedKey: z.string().min(1).optional(),
  encryptedTavilyKey: z.string().min(1).optional(),
})

export interface SecureStorageAdapter {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(value: string): Promise<Buffer>
  decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export class CredentialStore {
  private apiKey: string | null = null
  private tavilyKey: string | null = null
  private secureStorageAvailable = false

  constructor(
    private readonly filePath: string,
    private readonly secureStorage: SecureStorageAdapter,
  ) {}

  async load(): Promise<string | null> {
    this.secureStorageAvailable = await this.secureStorage.isAsyncEncryptionAvailable()
    if (!this.secureStorageAvailable) return null

    try {
      const stored = credentialFileSchema.parse(JSON.parse(await readFile(this.filePath, 'utf8')))
      this.apiKey = await this.decrypt(stored.encryptedKey)
      this.tavilyKey = await this.decrypt(stored.encryptedTavilyKey)
    } catch {
      this.apiKey = null
      this.tavilyKey = null
    }
    return this.apiKey
  }

  private async decrypt(encoded: string | undefined): Promise<string | null> {
    if (!encoded) return null
    try {
      let decrypted = await this.secureStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
      if (decrypted.shouldReEncrypt) {
        decrypted = await this.secureStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
      }
      const parsedKey = apiKeySchema.safeParse(decrypted.result)
      return parsedKey.success ? parsedKey.data : null
    } catch {
      return null
    }
  }

  getApiKey(): string | null {
    return this.apiKey
  }

  getTavilyKey(): string | null {
    return this.tavilyKey
  }

  getStatus(): ApiKeyStatus {
    return {
      configured: Boolean(this.apiKey),
      secureStorageAvailable: this.secureStorageAvailable,
      model: OPENAI_TRANSCRIPTION_MODEL,
      message: !this.secureStorageAvailable
        ? 'Secure Windows credential storage is unavailable, so an OpenAI key cannot be saved.'
        : this.apiKey
          ? 'Stored securely with Windows DPAPI. OpenAI transcription and action planning are active.'
          : 'Optional. Without a key, Jarvis uses the installed Windows speech recognizer.',
    }
  }

  getTavilyStatus(): ApiKeyStatus {
    return {
      configured: Boolean(this.tavilyKey),
      secureStorageAvailable: this.secureStorageAvailable,
      model: 'Tavily Search',
      message: !this.secureStorageAvailable
        ? 'Secure Windows credential storage is unavailable, so a web-search key cannot be saved.'
        : this.tavilyKey
          ? 'Stored securely with Windows DPAPI. Web research uses Tavily.'
          : 'Optional. Without a key, web research uses DuckDuckGo.',
    }
  }

  async save(apiKey: string): Promise<void> {
    this.secureStorageAvailable = await this.secureStorage.isAsyncEncryptionAvailable()
    if (!this.secureStorageAvailable) {
      throw new Error('Secure Windows credential storage is unavailable.')
    }
    this.apiKey = apiKeySchema.parse(apiKey)
    await this.persist()
  }

  async saveTavilyKey(key: string): Promise<void> {
    this.secureStorageAvailable = await this.secureStorage.isAsyncEncryptionAvailable()
    if (!this.secureStorageAvailable) {
      throw new Error('Secure Windows credential storage is unavailable.')
    }
    this.tavilyKey = apiKeySchema.parse(key)
    await this.persist()
  }

  async clear(): Promise<void> {
    this.apiKey = null
    await this.persist()
  }

  async clearTavilyKey(): Promise<void> {
    this.tavilyKey = null
    await this.persist()
  }

  private async persist(): Promise<void> {
    if (!this.apiKey && !this.tavilyKey) {
      await rm(this.filePath, { force: true }).catch(() => undefined)
      return
    }
    await mkdir(dirname(this.filePath), { recursive: true })
    const payload: Record<string, unknown> = { version: 1 }
    if (this.apiKey) {
      payload.encryptedKey = (
        await this.secureStorage.encryptStringAsync(this.apiKey)
      ).toString('base64')
    }
    if (this.tavilyKey) {
      payload.encryptedTavilyKey = (
        await this.secureStorage.encryptStringAsync(this.tavilyKey)
      ).toString('base64')
    }
    const temporaryPath = join(dirname(this.filePath), `credentials-${process.pid}-${randomUUID()}.tmp`)
    try {
      await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await rename(temporaryPath, this.filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
