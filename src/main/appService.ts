import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { app } from 'electron'
import { z } from 'zod'

import type { ClarificationCandidate } from '../shared/actions'

const CACHE_TTL_MS = 60_000
const SKIPPED_SHORTCUTS = /(?:uninstall|unins|release notes|website|readme|documentation|help|license)/i
const APP_ALIASES: Record<string, string> = {
  chrome: 'Chrome',
  msedge: 'Edge',
  code: 'VS Code',
  explorer: 'File Explorer',
  slack: 'Slack',
  notepad: 'Notepad',
  wt: 'Windows Terminal',
  powershell: 'PowerShell',
  cmd: 'Command Prompt',
}

interface InstalledApp {
  id: string
  name: string
  shortcutPath: string
  aliases: string[]
}

interface RunningApp {
  id: string
  name: string
  detail: string
  processName: string
  processId: number
}

const windowsSchema = z.array(
  z.object({
    processName: z.string(),
    title: z.string(),
    processId: z.number(),
  }),
)

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1)
}

function stableId(value: string): string {
  const hash = createHash('sha256').update(value.toLowerCase()).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

function shortcutAliases(name: string): string[] {
  const base = name.replace(/\.lnk$/i, '').trim()
  const aliases = new Set([base, base.replace(/\s+\d{4}$/, '')])
  const withoutVendor = base.replace(/^(?:Google|Microsoft|Mozilla|Adobe|Apple)\s+/i, '')
  aliases.add(withoutVendor)
  aliases.add(withoutVendor.replace(/\s+\d{4}$/, ''))
  return [...aliases].filter((alias) => alias.length >= 2)
}

function matchesAlias(transcriptKey: string, alias: string): boolean {
  const key = compact(alias)
  return key.length >= 3 && transcriptKey.includes(key)
}

function similarScore(transcriptTokens: string[], candidate: string): number {
  const nameTokens = tokens(candidate)
  if (nameTokens.length === 0) return 0
  const matched = nameTokens.filter((nameToken) => transcriptTokens.includes(nameToken)).length
  return matched / nameTokens.length
}

function humanizeProcessName(processName: string): string {
  return (
    APP_ALIASES[processName.toLowerCase()] ??
    processName.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
  )
}

export class WindowsAppService {
  private installedCache: { expiresAt: number; apps: InstalledApp[] } | null = null

  async findMatches(
    transcript: string,
    mode: 'open' | 'focus',
  ): Promise<{ exact: ClarificationCandidate[]; similar: ClarificationCandidate[] }> {
    const transcriptKey = compact(transcript)
    const transcriptTokens = tokens(transcript)

    if (mode === 'focus') {
      const windows = await this.listWindows()
      const byProcess = new Map<string, RunningApp>()
      for (const window of windows) {
        const key = window.processName.toLowerCase()
        if (!byProcess.has(key)) byProcess.set(key, window)
      }
      const candidates = [...byProcess.values()]
      const matches = candidates
        .map((candidate) => ({
          candidate,
          matchLength: Math.max(
            matchesAlias(transcriptKey, candidate.name) ? compact(candidate.name).length : 0,
            matchesAlias(transcriptKey, candidate.processName) ? compact(candidate.processName).length : 0,
          ),
        }))
        .filter((entry) => entry.matchLength > 0)
      const bestLength = Math.max(0, ...matches.map((entry) => entry.matchLength))
      const exact = matches
        .filter((entry) => entry.matchLength === bestLength)
        .map((entry) => this.toCandidate(entry.candidate))
      if (exact.length > 0) return { exact, similar: [] }

      return {
        exact: [],
        similar: candidates
          .filter((candidate) => similarScore(transcriptTokens, candidate.name) >= 0.5)
          .slice(0, 4)
          .map(this.toCandidate),
      }
    }

    const installed = await this.installedApps()
    const matches = installed
      .map((candidate) => ({
        candidate,
        matchLength: Math.max(
          0,
          ...candidate.aliases.map((alias) => (matchesAlias(transcriptKey, alias) ? compact(alias).length : 0)),
        ),
      }))
      .filter((entry) => entry.matchLength > 0)
    const bestLength = Math.max(0, ...matches.map((entry) => entry.matchLength))
    const exact = matches
      .filter((entry) => entry.matchLength === bestLength)
      .map((entry) => this.toCandidate(entry.candidate))
    if (exact.length > 0) return { exact, similar: [] }

    return {
      exact: [],
      similar: installed
        .map((candidate) => ({
          candidate,
          score: Math.max(...candidate.aliases.map((alias) => similarScore(transcriptTokens, alias))),
        }))
        .filter((entry) => entry.score >= 0.5)
        .slice(0, 4)
        .map((entry) => this.toCandidate(entry.candidate)),
    }
  }

  async open(appId: string | undefined, appName: string): Promise<void> {
    const apps = await this.installedApps()
    const matches = appId
      ? apps.filter((candidate) => candidate.id === appId)
      : apps.filter((candidate) => candidate.aliases.some((alias) => compact(alias) === compact(appName)))
    if (matches.length !== 1) {
      throw new Error(`I could not find the installed app “${appName}”.`)
    }

    const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'launch-shortcut.ps1')
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ShortcutPath', matches[0].shortcutPath],
        { windowsHide: true, stdio: 'ignore' },
      )
      child.once('error', () => reject(new Error(`Windows could not launch ${matches[0].name}.`)))
      child.once('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`Windows could not launch ${matches[0].name} from its Start Menu shortcut.`))
      })
    })
  }

  async focus(appId: string | undefined, appName: string): Promise<void> {
    const windows = await this.listWindows()
    const target = appId ?? appName
    const match = windows.find(
      (window) =>
        compact(window.processName) === compact(target) ||
        compact(window.name) === compact(target) ||
        compact(window.name) === compact(appName),
    )
    if (!match) {
      throw new Error(`${appName} does not have an open window to focus.`)
    }

    const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'focus-window.ps1')
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ProcessId', String(match.processId)],
        { windowsHide: true, stdio: 'ignore' },
      )
      child.once('error', () => reject(new Error('Windows could not focus that app.')))
      child.once('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`Windows could not bring ${appName} to the foreground.`))
      })
    })
  }

  async listOpenWindows(): Promise<ClarificationCandidate[]> {
    const windows = await this.listWindows()
    const seen = new Set<string>()
    const candidates: ClarificationCandidate[] = []
    for (const window of windows) {
      const key = window.processName.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push(this.toCandidate(window))
    }
    return candidates
  }

  private toCandidate(app: InstalledApp | RunningApp): ClarificationCandidate {
    return {
      id: app.id,
      name: app.name,
      detail: 'shortcutPath' in app ? 'Installed app' : app.detail,
    }
  }

  private async installedApps(): Promise<InstalledApp[]> {
    if (this.installedCache && this.installedCache.expiresAt > Date.now()) {
      return this.installedCache.apps
    }

    const roots = [
      join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
      join(process.env.ProgramData ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    ].filter((root) => root.length > 3)

    const apps: InstalledApp[] = []
    const seen = new Set<string>()
    for (const root of roots) {
      const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }]
      while (queue.length > 0) {
        const current = queue.shift()!
        let entries
        try {
          entries = await readdir(current.path, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (entry.isDirectory() && current.depth < 3) {
            queue.push({ path: join(current.path, entry.name), depth: current.depth + 1 })
            continue
          }
          if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.lnk')) continue
          const name = entry.name.replace(/\.lnk$/i, '')
          if (SKIPPED_SHORTCUTS.test(name)) continue
          const key = compact(name)
          if (!key || seen.has(key)) continue
          seen.add(key)
          const shortcutPath = join(current.path, entry.name)
          apps.push({
            id: stableId(shortcutPath),
            name,
            shortcutPath,
            aliases: shortcutAliases(name),
          })
        }
      }
    }

    this.installedCache = { expiresAt: Date.now() + CACHE_TTL_MS, apps }
    return apps
  }

  private async listWindows(): Promise<RunningApp[]> {
    const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'focus-window.ps1')
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-List'],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
      )
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.once('error', () => reject(new Error('Windows could not list open windows.')))
      child.once('exit', (code) => {
        if (code === 0) resolve(stdout)
        else reject(new Error('Windows could not list open windows.'))
      })
    })

    if (!output.trim()) return []
    const parsed = windowsSchema.parse(JSON.parse(output))
    return parsed.map((window) => ({
      id: window.processName,
      name: humanizeProcessName(window.processName),
      detail: window.title,
      processName: window.processName,
      processId: window.processId,
    }))
  }
}
