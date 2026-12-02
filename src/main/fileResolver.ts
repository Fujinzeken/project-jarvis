import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'

import type { ClarificationCandidate } from '../shared/actions'

const CACHE_TTL_MS = 30_000
const MAX_DEPTH = 6
const MAX_ENTRIES = 10_000
const BLOCKED_EXTENSIONS = new Set([
  '.bat',
  '.cmd',
  '.com',
  '.exe',
  '.js',
  '.jse',
  '.lnk',
  '.msi',
  '.ps1',
  '.scr',
  '.vbs',
  '.wsf',
])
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
const STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'my',
  'file',
  'files',
  'folder',
  'folders',
  'document',
  'documents',
  'called',
  'named',
  'open',
  'show',
  'find',
  'locate',
  'me',
  'please',
])

export interface FileMatch {
  id: string
  name: string
  detail: string
  path: string
  score: number
}

interface IndexedFile {
  path: string
  name: string
  compactName: string
  tokens: string[]
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
}

function isInsideRoot(path: string, root: string): boolean {
  const relation = relative(resolve(root), resolve(path))
  return relation !== '' && !relation.startsWith('..') && !isAbsolute(relation)
}

export class FileResolver {
  private cache: { rootKey: string; expiresAt: number; files: IndexedFile[] } | null = null

  constructor(private readonly getRoots: () => string[]) {}

  async search(query: string, limit = 6): Promise<FileMatch[]> {
    const queryTokens = tokens(query)
    if (queryTokens.length === 0) return []
    const queryCompact = queryTokens.join('')
    const files = await this.index()

    return files
      .map((file) => {
        let score = 0
        if (file.compactName === queryCompact) score = 1
        else if (queryCompact.length >= 3 && file.compactName.includes(queryCompact)) score = 0.95
        else {
          const matched = queryTokens.filter((token) =>
            file.tokens.some(
              (fileToken) =>
                fileToken === token ||
                (token.length >= 3 && fileToken.includes(token)) ||
                (fileToken.length >= 3 && token.includes(fileToken)),
            ),
          ).length
          score = matched / queryTokens.length
        }
        return {
          id: file.path,
          name: file.name,
          detail: file.path,
          path: file.path,
          score,
        }
      })
      .filter((file) => file.score >= 0.6)
      .sort((left, right) => right.score - left.score || left.name.length - right.name.length)
      .slice(0, limit)
  }

  async resolveSafePath(path: string): Promise<string> {
    if (!isAbsolute(path)) throw new Error('The selected path is not absolute.')
    const roots = this.getRoots()
    if (!roots.some((root) => isInsideRoot(path, root))) {
      throw new Error('The selected path is outside the approved workspace roots.')
    }

    const normalized = resolve(path)
    let resolved: string
    let info
    try {
      resolved = await realpath(normalized)
      info = await stat(resolved)
    } catch {
      throw new Error('That file or folder no longer exists.')
    }
    if (!info.isFile() && !info.isDirectory()) {
      throw new Error('That path is not a regular file or folder.')
    }
    if (info.isFile() && BLOCKED_EXTENSIONS.has(extname(resolved).toLowerCase())) {
      throw new Error('Jarvis will not open executable or script files.')
    }
    if (!roots.some((root) => isInsideRoot(resolved, root))) {
      throw new Error('The selected path resolves outside the approved workspace roots.')
    }
    return resolved
  }

  private async index(): Promise<IndexedFile[]> {
    const roots = [...new Set(this.getRoots().map((root) => resolve(root)))]
    const rootKey = roots.join('|').toLowerCase()
    if (this.cache && this.cache.rootKey === rootKey && this.cache.expiresAt > Date.now()) {
      return this.cache.files
    }

    const files: IndexedFile[] = []
    const seen = new Set<string>()
    for (const root of roots) {
      const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }]
      while (queue.length > 0 && files.length < MAX_ENTRIES) {
        const current = queue.shift()!
        let entries
        try {
          entries = await readdir(current.path, { withFileTypes: true })
        } catch {
          continue
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue
          if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) continue
          const path = join(current.path, entry.name)
          const key = path.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          if (entry.isFile() || entry.isDirectory()) {
            files.push({
              path,
              name: entry.name,
              compactName: compact(entry.name),
              tokens: tokens(entry.name),
            })
          }
          if (entry.isDirectory() && current.depth + 1 < MAX_DEPTH) {
            queue.push({ path, depth: current.depth + 1 })
          }
          if (files.length >= MAX_ENTRIES) break
        }
      }
    }
    this.cache = { rootKey, expiresAt: Date.now() + CACHE_TTL_MS, files }
    return files
  }
}

export function fileMatchesToCandidates(matches: FileMatch[]): ClarificationCandidate[] {
  return matches.map((match) => ({
    id: match.path,
    name: match.name || basename(match.path),
    detail: match.path,
  }))
}
