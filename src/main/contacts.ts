import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

export const messagePlatformSchema = z.literal('telegram')
export type MessagePlatform = z.infer<typeof messagePlatformSchema>

const contactSchema = z.object({
  id: z.string().uuid(),
  alias: z.string().trim().min(1).max(100),
  platform: messagePlatformSchema,
  displayName: z.string().trim().min(1).max(100),
  lastUsedAt: z.string().datetime(),
  useCount: z.number().int().positive(),
})
const contactFileSchema = z.object({
  version: z.literal(1),
  contacts: z.array(contactSchema).max(200),
})

export type ContactRecord = z.infer<typeof contactSchema>

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export class ContactStore {
  private contacts: ContactRecord[] = []

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    try {
      const stored = contactFileSchema.parse(JSON.parse(await readFile(this.filePath, 'utf8')))
      this.contacts = stored.contacts
    } catch {
      this.contacts = []
    }
  }

  find(alias: string): ContactRecord[] {
    const target = compact(alias)
    if (!target) return []
    return this.contacts
      .filter((contact) => compact(contact.alias) === target)
      .sort((left, right) => right.lastUsedAt.localeCompare(left.lastUsedAt))
  }

  async remember(alias: string, platform: MessagePlatform, displayName: string): Promise<void> {
    const aliasKey = compact(alias)
    if (!aliasKey) return
    const existing = this.contacts.find(
      (contact) => compact(contact.alias) === aliasKey && contact.platform === platform,
    )
    const now = new Date().toISOString()
    if (existing) {
      existing.displayName = displayName
      existing.lastUsedAt = now
      existing.useCount += 1
    } else {
      this.contacts.push({
        id: randomUUID(),
        alias: alias.trim(),
        platform,
        displayName: displayName.trim(),
        lastUsedAt: now,
        useCount: 1,
      })
    }
    await this.persist()
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporaryPath = join(dirname(this.filePath), `contacts-${process.pid}-${randomUUID()}.tmp`)
    try {
      await writeFile(
        temporaryPath,
        `${JSON.stringify({ version: 1, contacts: this.contacts }, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      await rename(temporaryPath, this.filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
}
