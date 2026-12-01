import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import { apiKeySchema, type ApiKeyStatus } from '../shared/contracts'

export const OPENAI_TRANSCRIPTION_MODEL = 'gpt-transcribe'

const credentialFileSchema = z.object({
  version: z.literal(1),
  encryptedKey: z.string().min(1),
})

export interface SecureStorageAdapter {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(value: string): Promise<Buffer>
  decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export class CredentialStore {
  private apiKey: string | null = null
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
      let decrypted = await this.secureStorage.decryptStringAsync(
        Buffer.from(stored.encryptedKey, 'base64'),
      )
      if (decrypted.shouldReEncrypt) {
        decrypted = await this.secureStorage.decryptStringAsync(
          Buffer.from(stored.encryptedKey, 'base64'),
        )
      }
      const parsedKey = apiKeySchema.safeParse(decrypted.result)
      this.apiKey = parsedKey.success ? parsedKey.data : null
    } catch {
      this.apiKey = null
    }
    return this.apiKey
  }

  getApiKey(): string | null {
    return this.apiKey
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

  async save(apiKey: string): Promise<void> {
    this.secureStorageAvailable = await this.secureStorage.isAsyncEncryptionAvailable()
    if (!this.secureStorageAvailable) {
      throw new Error('Secure Windows credential storage is unavailable.')
    }

    const validKey = apiKeySchema.parse(apiKey)
    const encryptedKey = (await this.secureStorage.encryptStringAsync(validKey)).toString('base64')
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporaryPath = join(dirname(this.filePath), `credentials-${process.pid}-${randomUUID()}.tmp`)
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify({ version: 1, encryptedKey }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      await rename(temporaryPath, this.filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
    this.apiKey = validKey
  }

  async clear(): Promise<void> {
    this.apiKey = null
    await rm(this.filePath, { force: true })
  }
}
