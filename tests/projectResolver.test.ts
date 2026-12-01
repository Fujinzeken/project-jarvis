import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { WorkspaceProjectResolver } from '../src/main/projectResolver'

const ROOT = join(process.cwd(), '.test-tmp-projects')
const WORK_ROOT = join(ROOT, 'Work')
const OTHER_ROOT = join(ROOT, 'Other')

describe('workspace project discovery', () => {
  beforeEach(async () => {
    await mkdir(join(WORK_ROOT, 'text-to-audio'), { recursive: true })
    await mkdir(join(WORK_ROOT, 'audionarrator'), { recursive: true })
    await mkdir(join(WORK_ROOT, 'node_modules', 'ignored-project'), { recursive: true })
    await mkdir(join(OTHER_ROOT, 'dashboard'), { recursive: true })
  })

  afterEach(async () => {
    await rm(ROOT, { recursive: true, force: true })
  })

  it('finds a project folder by spoken name', async () => {
    const resolver = new WorkspaceProjectResolver(() => [WORK_ROOT])
    await expect(resolver.resolveFromTranscript('Open text to audio in VS Code')).resolves.toMatchObject({
      name: 'text-to-audio',
      path: join(WORK_ROOT, 'text-to-audio'),
      editor: 'vscode',
    })
  })

  it('treats each workspace root as a container of project folders', async () => {
    const resolver = new WorkspaceProjectResolver(() => [OTHER_ROOT])
    await expect(resolver.resolveByName('dashboard')).resolves.toMatchObject({
      name: 'dashboard',
      path: join(OTHER_ROOT, 'dashboard'),
    })
  })

  it('does not index dependency/build folders', async () => {
    const resolver = new WorkspaceProjectResolver(() => [WORK_ROOT])
    await expect(resolver.resolveByName('ignored project')).resolves.toBeNull()
  })

  it('does not guess when duplicate folder names exist', async () => {
    await mkdir(join(OTHER_ROOT, 'text-to-audio'), { recursive: true })
    const resolver = new WorkspaceProjectResolver(() => [WORK_ROOT, OTHER_ROOT])

    await expect(resolver.resolveByName('text to audio')).resolves.toBeNull()
    await expect(resolver.resolveFromTranscript('Open text to audio')).resolves.toBeNull()
    await expect(resolver.findMatches('Open text to audio')).resolves.toHaveLength(2)
  })

  it('suggests similar project names for clarification', async () => {
    const resolver = new WorkspaceProjectResolver(() => [WORK_ROOT])
    const suggestions = await resolver.findSimilar('Open text audio')

    expect(suggestions.map((project) => project.name)).toContain('text-to-audio')
  })

  it('generates stable project ids for follow-up selection', async () => {
    const first = await new WorkspaceProjectResolver(() => [WORK_ROOT]).resolveByName('text to audio')
    const second = await new WorkspaceProjectResolver(() => [WORK_ROOT]).resolveByName('text-to-audio')

    expect(z.string().uuid().safeParse(first?.id).success).toBe(true)
    expect(first?.id).toBe(second?.id)
  })
})
