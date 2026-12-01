import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { ProjectConfig } from '../shared/projects'

const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  'dist',
  'build',
  'coverage',
  'target',
  '__pycache__',
  '.cache',
])
const CACHE_TTL_MS = 60_000

const STOPWORDS = new Set([
  'open',
  'start',
  'launch',
  'the',
  'a',
  'an',
  'in',
  'at',
  'for',
  'me',
  'my',
  'project',
  'projects',
  'repo',
  'repository',
  'folder',
  'terminal',
  'window',
  'session',
  'vs',
  'vscode',
  'cursor',
  'windsurf',
  'visual',
  'studio',
  'code',
  'please',
])

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
}

function projectId(path: string): string {
  const hash = createHash('sha256').update(path.toLowerCase()).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

export class WorkspaceProjectResolver {
  private cache: { rootKey: string; expiresAt: number; projects: ProjectConfig[] } | null = null

  constructor(private readonly getRoots: () => string[]) {}

  async resolveFromTranscript(transcript: string): Promise<ProjectConfig | null> {
    const matches = await this.findMatches(transcript)
    return matches.length === 1 ? matches[0] : null
  }

  async findMatches(transcript: string): Promise<ProjectConfig[]> {
    const projects = await this.index()
    const transcriptKey = compact(transcript)
    let bestLength = 0
    const matches: ProjectConfig[] = []

    for (const project of projects) {
      const nameKey = compact(project.name)
      if (nameKey.length < 4 || !transcriptKey.includes(nameKey)) continue
      if (nameKey.length > bestLength) {
        bestLength = nameKey.length
        matches.length = 0
        matches.push(project)
      } else if (nameKey.length === bestLength) {
        matches.push(project)
      }
    }
    return matches
  }

  async findSimilar(transcript: string, limit = 4): Promise<ProjectConfig[]> {
    const projects = await this.index()
    const queryTokens = tokens(transcript)
    if (queryTokens.length === 0) return []
    const queryCompact = queryTokens.join('')

    const scored = projects
      .map((project) => {
        const nameTokens = tokens(project.name)
        if (nameTokens.length === 0) return { project, score: 0 }
        const nameCompact = compact(project.name)
        const exactTokenMatches = nameTokens.filter((nameToken) =>
          queryTokens.includes(nameToken),
        ).length
        const tokenScore = exactTokenMatches / nameTokens.length
        const compactScore =
          nameCompact === queryCompact
            ? 1
            : nameCompact.length >= 4 &&
                queryCompact.length >= 4 &&
                (nameCompact.includes(queryCompact) || queryCompact.includes(nameCompact))
              ? 0.95
              : 0
        return { project, score: Math.max(tokenScore, compactScore) }
      })
      .filter((entry) => entry.score >= 0.5)
      .sort((left, right) => right.score - left.score || left.project.name.length - right.project.name.length)

    return scored.slice(0, limit).map((entry) => entry.project)
  }

  async resolveByName(name: string): Promise<ProjectConfig | null> {
    const target = compact(name)
    if (!target) return null
    const matches = (await this.index()).filter((project) => compact(project.name) === target)
    return matches.length === 1 ? matches[0] : null
  }

  async resolveById(id: string): Promise<ProjectConfig | null> {
    return (await this.index()).find((project) => project.id === id) ?? null
  }

  private async index(): Promise<ProjectConfig[]> {
    const roots = [...new Set(this.getRoots())]
    const rootKey = roots.join('|').toLowerCase()
    if (this.cache && this.cache.rootKey === rootKey && this.cache.expiresAt > Date.now()) {
      return this.cache.projects
    }

    const projects: ProjectConfig[] = []
    const seenPaths = new Set<string>()

    for (const root of roots) {
      let entries
      try {
        entries = await readdir(root, { withFileTypes: true })
      } catch {
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) continue
        const path = join(root, entry.name)
        const key = path.toLowerCase()
        if (seenPaths.has(key)) continue
        seenPaths.add(key)
        projects.push({
          id: projectId(path),
          name: entry.name,
          path,
          editor: 'vscode',
        })
      }
    }

    this.cache = { rootKey, expiresAt: Date.now() + CACHE_TTL_MS, projects }
    return projects
  }
}
