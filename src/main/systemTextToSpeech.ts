import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'

import { app } from 'electron'

import type { SpeechControlAction, SpeechPlaybackResult } from '../shared/contracts'

interface ActiveSpeech {
  id: string
  child: ChildProcessWithoutNullStreams
  timeout: ReturnType<typeof setTimeout>
  settled: boolean
  resolve: (result: SpeechPlaybackResult) => void
}

export class SystemTextToSpeechManager {
  private active: ActiveSpeech | null = null

  speak(requestId: string, text: string): Promise<SpeechPlaybackResult> {
    if (this.active) this.complete(this.active, { ok: false, cancelled: true })

    const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'system-tts.ps1')
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    )

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.complete(this.active!, {
          ok: false,
          cancelled: false,
          message: 'System speech timed out before the response finished.',
        })
      }, Math.min(120_000, 20_000 + text.length * 120))

      const active: ActiveSpeech = { id: requestId, child, timeout, settled: false, resolve }
      this.active = active
      let outputBuffer = ''

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        outputBuffer += chunk
        const lines = outputBuffer.split(/\r?\n/)
        outputBuffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const event = JSON.parse(line) as { event?: string; message?: string }
            if (event.event === 'done') this.complete(active, { ok: true })
            else if (event.event === 'error') {
              this.complete(active, {
                ok: false,
                cancelled: false,
                message: 'Windows could not play the response with the system voice.',
              })
            }
          } catch {
            // The helper emits only fixed JSON events; ignore arbitrary output.
          }
        }
      })
      child.stderr.resume()
      child.on('error', () => {
        this.complete(active, {
          ok: false,
          cancelled: false,
          message: 'Windows PowerShell could not start the system voice.',
        })
      })
      child.on('close', () => {
        if (!active.settled) {
          this.complete(active, {
            ok: false,
            cancelled: false,
            message: 'The system voice stopped before the response finished.',
          })
        }
      })
      child.stdin.on('error', () => {
        this.complete(active, {
          ok: false,
          cancelled: false,
          message: 'The response could not be sent to the system voice.',
        })
      })
      child.stdin.write(`${Buffer.from(text, 'utf8').toString('base64')}\n`)
    })
  }

  control(requestId: string, action: SpeechControlAction): boolean {
    const active = this.active
    if (!active || active.id !== requestId || active.settled) return false

    if (action === 'stop') {
      this.complete(active, { ok: false, cancelled: true })
      return true
    }

    try {
      active.child.stdin.write(`${action}\n`)
      return true
    } catch {
      return false
    }
  }

  dispose(): void {
    if (this.active) this.complete(this.active, { ok: false, cancelled: true })
  }

  private complete(active: ActiveSpeech, result: SpeechPlaybackResult): void {
    if (active.settled) return
    active.settled = true
    clearTimeout(active.timeout)
    if (this.active === active) this.active = null
    try {
      active.child.stdin.end()
      active.child.kill()
    } catch {
      // The process has already exited.
    }
    active.resolve(result)
  }
}
