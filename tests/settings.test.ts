import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { SettingsStore } from '../src/main/settings'

describe('settings onboarding state', () => {
  let directory: string
  let filePath: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'jarvis-settings-'))
    filePath = join(directory, 'settings.json')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('starts a new install with onboarding incomplete', async () => {
    const store = new SettingsStore(filePath, ['C:\\Users\\Test\\Desktop'])

    const settings = await store.load()

    expect(settings.onboardingComplete).toBe(false)
    expect(settings.workspaceRoots).toEqual(['C:\\Users\\Test\\Desktop'])
  })

  it('does not interrupt existing installs that predate onboarding', async () => {
    await writeFile(
      filePath,
      JSON.stringify({
        speechEnabled: true,
        projects: [],
        workspaceRoots: ['C:\\dev'],
      }),
      'utf8',
    )
    const store = new SettingsStore(filePath, ['C:\\Users\\Test\\Desktop'])

    const settings = await store.load()

    expect(settings.onboardingComplete).toBe(true)
    expect(settings.workspaceRoots).toEqual(['C:\\dev'])
  })

  it('migrates legacy installs to their previous workspace roots', async () => {
    await writeFile(
      filePath,
      JSON.stringify({ speechEnabled: true, projects: [] }),
      'utf8',
    )
    const store = new SettingsStore(
      filePath,
      ['C:\\Users\\Test\\Desktop'],
      ['C:\\Users\\Test\\Desktop\\Work'],
    )

    const settings = await store.load()

    expect(settings.workspaceRoots).toEqual(['C:\\Users\\Test\\Desktop\\Work'])
    expect(settings.onboardingComplete).toBe(true)
  })

  it('persists onboarding completion', async () => {
    const store = new SettingsStore(filePath, [])
    await store.load()

    const updated = await store.update({ onboardingComplete: true })

    expect(updated.onboardingComplete).toBe(true)
    const reloaded = await new SettingsStore(filePath, []).load()
    expect(reloaded.onboardingComplete).toBe(true)
  })
})
