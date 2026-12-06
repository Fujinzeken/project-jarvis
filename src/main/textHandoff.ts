import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { app } from 'electron'
import { z } from 'zod'

import type { TextHandoffService, TextHandoffTarget } from './actions'

const foregroundSchema = z.object({
  handle: z.string(),
  processId: z.number(),
  processName: z.string(),
  title: z.string(),
})

const insertSchema = z.union([
  z.object({ ok: z.literal(true), targetTitle: z.string() }),
  z.object({ ok: z.literal(false), message: z.string() }),
])

function runScript<T>(script: string, args: string[], schema: z.ZodType<T>): Promise<T> {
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
    const timeout = setTimeout(() => {
      child.kill()
      reject(new Error('The text handoff helper timed out.'))
    }, 20_000)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 4_000) stderr += chunk
    })
    child.once('error', () => {
      clearTimeout(timeout)
      reject(new Error('Windows could not start the text handoff helper.'))
    })
    child.once('exit', () => {
      clearTimeout(timeout)
      try {
        resolve(schema.parse(JSON.parse(stdout.trim())))
      } catch {
        reject(new Error(stderr.trim() || 'The text handoff helper returned an unreadable result.'))
      }
    })
  })
}

export class WindowsTextHandoffService implements TextHandoffService {
  async captureForeground(): Promise<TextHandoffTarget | null> {
    const result = await runScript('foreground-window.ps1', [], foregroundSchema)
    if (result.handle === '0' || !result.title) return null
    if (result.processName.toLowerCase() === 'electron' && result.title.trim().toLowerCase() === 'jarvis') {
      return null
    }
    return result
  }

  async insert(text: string, target: TextHandoffTarget): Promise<{ title: string }> {
    const result = await runScript(
      'type-text.ps1',
      [
        '-TextBase64',
        Buffer.from(text, 'utf8').toString('base64'),
        '-TargetHandle',
        target.handle,
        '-TargetProcessId',
        String(target.processId),
        '-TargetTitle',
        target.title,
      ],
      insertSchema,
    )
    if (!result.ok) throw new Error(result.message)
    return { title: result.targetTitle || target.title }
  }
}
