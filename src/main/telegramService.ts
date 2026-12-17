import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { app } from 'electron'
import { z } from 'zod'

import type { ClarificationCandidate } from '../shared/actions'

const resultSchema = z.union([
  z.object({ ok: z.literal(true), recipient: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() }),
])
const contactResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    candidates: z.array(z.object({ name: z.string(), detail: z.string() })),
  }),
  z.object({ ok: z.literal(false), message: z.string() }),
])
const recentMessageSchema = z.object({
  direction: z.enum(['me', 'them']),
  sender: z.string(),
  text: z.string(),
  when: z.string().optional(),
})
const historyResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    contact: z.string(),
    messages: z.array(recentMessageSchema),
  }),
  z.object({ ok: z.literal(false), message: z.string() }),
])

export interface TelegramRecentMessage {
  direction: 'me' | 'them'
  sender: string
  text: string
  when?: string
}

/**
 * Collapses runs of the same letter ("Princessa" -> "Princesa"). Used only as
 * a fallback spelling normalization after an exact search returns nothing.
 */
export function collapseRepeatedLetters(value: string): string {
  return value.replace(/([A-Za-z\u00C0-\u024F])\1+/g, '$1')
}

export class TelegramMessageService {
  async send(recipient: string, message: string): Promise<{ recipient: string }> {
    const output = await this.runScript('telegram-message.ps1', [
      '-RecipientBase64',
      Buffer.from(recipient, 'utf8').toString('base64'),
      '-MessageBase64',
      Buffer.from(message, 'utf8').toString('base64'),
    ])

    let parsed: z.infer<typeof resultSchema>
    try {
      parsed = resultSchema.parse(JSON.parse(output.trim()))
    } catch {
      throw new Error('Telegram automation returned an unreadable result.')
    }
    if (!parsed.ok) throw new Error(parsed.message)
    return { recipient: parsed.recipient }
  }

  /**
   * Looks up a contact, retrying once with doubled letters collapsed. Speech
   * recognition frequently writes "Princessa" for "Princesa"; the retry is a
   * generic spelling normalization, not a hardcoded name.
   */
  async findContacts(alias: string): Promise<{
    candidates: ClarificationCandidate[]
    message?: string
    matchedQuery?: string
  }> {
    const direct = await this.searchContacts(alias)
    if (direct.candidates.length > 0) {
      return { ...direct, matchedQuery: alias.trim() }
    }

    const normalized = collapseRepeatedLetters(alias).trim()
    if (
      normalized.length >= 3 &&
      normalized.toLowerCase() !== alias.trim().toLowerCase()
    ) {
      const retry = await this.searchContacts(normalized)
      if (retry.candidates.length > 0) {
        return { ...retry, matchedQuery: normalized }
      }
    }
    return direct
  }

  async readRecentMessages(
    recipient: string,
    count = 3,
  ): Promise<{ contact: string; messages: TelegramRecentMessage[] }> {
    const output = await this.runScript('telegram-history.ps1', [
      '-RecipientBase64',
      Buffer.from(recipient, 'utf8').toString('base64'),
      '-Count',
      String(count),
    ])
    let parsed: z.infer<typeof historyResultSchema>
    try {
      parsed = historyResultSchema.parse(JSON.parse(output.trim()))
    } catch {
      throw new Error('Telegram history reading returned an unreadable result.')
    }
    if (!parsed.ok) throw new Error(parsed.message)
    return { contact: parsed.contact, messages: parsed.messages }
  }

  private async searchContacts(alias: string): Promise<{
    candidates: ClarificationCandidate[]
    message?: string
  }> {
    const output = await this.runScript('telegram-contacts.ps1', [
      '-RecipientBase64',
      Buffer.from(alias, 'utf8').toString('base64'),
    ])
    let parsed: z.infer<typeof contactResultSchema>
    try {
      parsed = contactResultSchema.parse(JSON.parse(output.trim()))
    } catch {
      throw new Error('Telegram contact search returned an unreadable result.')
    }
    if (!parsed.ok) return { candidates: [], message: parsed.message }
    return {
      candidates: parsed.candidates.map((candidate) => ({
        id: candidate.name,
        name: candidate.name,
        detail: candidate.detail,
      })),
    }
  }

  private runScript(script: string, args: string[]): Promise<string> {
    const scriptPath = join(app.getAppPath(), 'resources', 'windows', script)
    return new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          ...args,
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stderr.on('data', (chunk: string) => {
        if (stderr.length < 4_000) stderr += chunk
      })
      child.once('error', () => reject(new Error('Windows could not start Telegram automation.')))
      child.once('exit', () => {
        if (stdout.trim()) resolve(stdout)
        else reject(new Error(stderr.trim() || 'Telegram automation returned no result.'))
      })
    })
  }
}
