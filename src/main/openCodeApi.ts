import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, basename, resolve } from 'node:path'

export interface OpenCodeSession {
  id: string
  title: string
  projectID: string
  directory: string
  time?: { created?: number; updated?: number; viewed?: number }
  outcome?: string
}

export interface OpenCodeProject {
  id: string
  canonical: string
}

export type OpenCodeActiveSessions = Record<string, { type: string }>

export class OpenCodeApiUnavailableError extends Error {
  constructor(message = 'The local OpenCode API is unavailable.') {
    super(message)
    this.name = 'OpenCodeApiUnavailableError'
  }
}

export class OpenCodeApiRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenCodeApiRequestError'
  }
}

type ApiRunner = (cliPath: string, args: string[]) => Promise<string>

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function appDataDirectory(): string {
  return process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
}

async function discoverCli(): Promise<string | null> {
  const root = join(appDataDirectory(), 'ai.opencode.desktop', 'cli')
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return null
  }

  const candidates = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name, 'opencode-cli.exe'))
    .filter((path) => existsSync(path))

  const score = (path: string): number[] => {
    const match = path.match(/(\d+)\.(\d+)\.(\d+)/)
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0]
  }
  candidates.sort((left, right) => {
    const a = score(left)
    const b = score(right)
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  })
  return candidates.at(-1) ?? null
}

function runCli(cliPath: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cliPath, ['api', ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timeout = setTimeout(() => {
      child.kill()
      reject(new OpenCodeApiUnavailableError('The local OpenCode API timed out.'))
    }, 30_000)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < 8_000) stderr += chunk
    })
    child.once('error', () => {
      clearTimeout(timeout)
      reject(new OpenCodeApiUnavailableError('Could not start the OpenCode CLI.'))
    })
    child.once('exit', (code) => {
      clearTimeout(timeout)
      if (code === 0) {
        resolvePromise(stdout)
      } else {
        reject(
          new OpenCodeApiRequestError(
            stderr.trim() || stdout.trim() || 'The OpenCode API request failed.',
          ),
        )
      }
    })
  })
}

export class OpenCodeApi {
  private cachedCli: string | null | undefined

  constructor(
    private readonly discover: () => Promise<string | null> = discoverCli,
    private readonly run: ApiRunner = runCli,
  ) {}

  async listSessions(): Promise<OpenCodeSession[]> {
    const response = await this.api<{ data: OpenCodeSession[] }>(['GET', '/api/session'])
    return Array.isArray(response?.data) ? response.data : []
  }

  async listProjects(): Promise<OpenCodeProject[]> {
    const response = await this.api<OpenCodeProject[]>(['GET', '/api/project'])
    return Array.isArray(response) ? response : []
  }

  async activeSessions(): Promise<OpenCodeActiveSessions> {
    const response = await this.api<{ data: OpenCodeActiveSessions }>(['session.active'])
    return response?.data ?? {}
  }

  async sendPrompt(sessionID: string, text: string): Promise<void> {
    await this.api(['session.prompt', '--param', `sessionID=${sessionID}`, '--data', JSON.stringify({ text })])
  }

  async latestAssistantMessages(sessionID: string, limit = 5): Promise<string[]> {
    const response = await this.api<{ data: Array<{ content?: Array<{ type: string; text?: string }> }> }>([
      'GET',
      `/api/session/${encodeURIComponent(sessionID)}/message?limit=${limit}&order=desc&type=assistant`,
    ])
    const messages = Array.isArray(response?.data) ? response.data : []
    return messages
      .map((message) =>
        (message.content ?? [])
          .filter((part) => part.type === 'text' && part.text)
          .map((part) => part.text)
          .join('\n')
          .trim(),
      )
      .filter(Boolean)
  }

  async findSession(query: string, projectName = ''): Promise<OpenCodeSession | null> {
    const sessions = await this.listSessions()
    const queryKey = compact(query)
    if (!queryKey) return null

    let matches = sessions.filter((session) => {
      const titleKey = compact(session.title)
      return titleKey === queryKey || titleKey.includes(queryKey) || queryKey.includes(titleKey)
    })

    if (projectName) {
      const projectKey = compact(projectName)
      const narrowed = matches.filter((session) => compact(basename(session.directory)) === projectKey)
      if (narrowed.length > 0) matches = narrowed
    }

    if (matches.length === 0) return null
    const exact = matches.filter((session) => compact(session.title) === queryKey)
    const chosen = exact.length > 0 ? exact : matches
    if (chosen.length > 1) {
      const sorted = [...chosen].sort((left, right) => (right.time?.viewed ?? 0) - (left.time?.viewed ?? 0))
      return sorted[0]
    }
    return chosen[0]
  }

  async findProject(query: string): Promise<OpenCodeProject | null> {
    const projects = await this.listProjects()
    const queryKey = compact(query)
    if (!queryKey) return null
    const matches = projects.filter((project) => {
      const name = compact(basename(project.canonical))
      const path = compact(project.canonical)
      return name === queryKey || name.includes(queryKey) || queryKey.includes(name) || path.includes(queryKey)
    })
    if (matches.length === 1) return matches[0]
    const exact = matches.filter((project) => compact(basename(project.canonical)) === queryKey)
    if (exact.length === 1) return exact[0]
    return matches[0] ?? null
  }

  private async api<T = unknown>(args: string[]): Promise<T | null> {
    if (this.cachedCli === undefined) this.cachedCli = await this.discover()
    if (!this.cachedCli) throw new OpenCodeApiUnavailableError()
    const output = (await this.run(this.cachedCli, args)).trim()
    if (!output) return null
    try {
      return JSON.parse(output) as T
    } catch {
      throw new OpenCodeApiRequestError('The OpenCode API returned unreadable JSON.')
    }
  }

  static sessionDirectory(session: OpenCodeSession): string {
    return resolve(session.directory)
  }
}
