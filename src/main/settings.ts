import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  settingsPatchSchema,
  settingsSchema,
  type AppSettings,
  type SettingsPatch,
} from '../shared/contracts'

export class SettingsStore {
  private settings: AppSettings

  constructor(
    private readonly filePath: string,
    defaultWorkspaceRoots: string[] = [],
    private readonly legacyWorkspaceRoots: string[] = [],
  ) {
    this.settings = {
      speechEnabled: true,
      reviewTranscript: false,
      startWithWindows: false,
      vocabulary: [],
      projects: [],
      workspaceRoots: defaultWorkspaceRoots,
      onboardingComplete: false,
    }
  }

  async load(): Promise<AppSettings> {
    try {
      const stored: unknown = JSON.parse(await readFile(this.filePath, 'utf8'))
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        const parsed = settingsSchema.safeParse({ ...this.settings, ...stored })
        if (parsed.success) {
          this.settings = parsed.data
          // Existing installs predate onboarding; do not interrupt them on upgrade.
          if (!Object.prototype.hasOwnProperty.call(stored, 'onboardingComplete')) {
            this.settings.onboardingComplete = true
          }
          // Preserve the previous machine's defaults when upgrading, without
          // imposing those folder names on fresh installs.
          if (
            !Object.prototype.hasOwnProperty.call(stored, 'workspaceRoots') &&
            this.legacyWorkspaceRoots.length > 0
          ) {
            this.settings.workspaceRoots = [...this.legacyWorkspaceRoots]
          }
        }
      }
    } catch {
      // Missing or invalid settings fall back to safe defaults without blocking startup.
    }

    return this.get()
  }

  get(): AppSettings {
    return { ...this.settings }
  }

  async update(patch: SettingsPatch): Promise<AppSettings> {
    const validPatch = settingsPatchSchema.parse(patch)
    const next = settingsSchema.parse({ ...this.settings, ...validPatch })
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporaryPath = join(dirname(this.filePath), `settings-${process.pid}-${randomUUID()}.tmp`)
    try {
      await writeFile(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      await rename(temporaryPath, this.filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
    this.settings = next
    return this.get()
  }
}
