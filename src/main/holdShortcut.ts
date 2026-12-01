import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'

import { app } from 'electron'

import type { GlobalHoldPhase, HotkeyStatus } from '../shared/contracts'

interface HookEvent {
  event: 'ready' | 'error' | GlobalHoldPhase
  message?: string
}

export class HoldShortcutManager {
  private child: ChildProcessWithoutNullStreams | null = null
  private disposed = false
  private status: HotkeyStatus = { label: 'Hold Ctrl', registered: false }

  constructor(
    private readonly onHold: (phase: GlobalHoldPhase) => void,
    private readonly onStatus: (status: HotkeyStatus) => void,
  ) {}

  start(): Promise<void> {
    if (process.platform !== 'win32') {
      this.updateStatus({
        label: 'Hold Ctrl',
        registered: false,
        message: 'The hold-only global hotkey currently supports Windows only. Use the visible voice button.',
      })
      return Promise.resolve()
    }

    const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'hold-control-hook.ps1')
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    this.child = child

    return new Promise((resolve) => {
      let buffer = ''
      let started = false
      const finishStart = () => {
        if (started) return
        started = true
        clearTimeout(timeout)
        resolve()
      }
      const timeout = setTimeout(() => {
        child.kill()
        this.updateStatus({
          label: 'Hold Ctrl',
          registered: false,
          message: 'The hold Ctrl listener did not start. Use the visible button or restart Jarvis.',
        })
        finishStart()
      }, 10_000)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const event = JSON.parse(line) as HookEvent
            if (event.event === 'ready') {
              this.updateStatus({
                label: 'Hold Ctrl',
                registered: true,
                message: 'Hold either Ctrl key for 350 ms. Release to transcribe; Ctrl chords are ignored.',
              })
              finishStart()
            } else if (event.event === 'error') {
              this.updateStatus({
                label: 'Hold Ctrl',
                registered: false,
                message: 'Windows could not install the hold Ctrl listener. Use the visible voice button.',
              })
              finishStart()
            } else {
              this.onHold(event.event)
            }
          } catch {
            // Only fixed JSON events are accepted; arbitrary helper output is ignored.
          }
        }
      })
      child.stderr.resume()
      child.on('error', () => {
        this.updateStatus({
          label: 'Hold Ctrl',
          registered: false,
          message: 'Windows PowerShell could not start the hold Ctrl listener. Use the visible voice button.',
        })
        finishStart()
      })
      child.on('exit', () => {
        if (this.disposed) return
        this.updateStatus({
          label: 'Hold Ctrl',
          registered: false,
          message: 'The hold Ctrl listener stopped. Use the visible voice button or restart Jarvis.',
        })
        finishStart()
      })
    })
  }

  getStatus(): HotkeyStatus {
    return { ...this.status }
  }

  dispose(): void {
    this.disposed = true
    this.child?.kill()
    this.child = null
  }

  private updateStatus(status: HotkeyStatus): void {
    this.status = status
    this.onStatus({ ...status })
  }
}
