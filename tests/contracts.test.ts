import { describe, expect, it } from 'vitest'

import {
  MAX_AUDIO_BYTES,
  settingsPatchSchema,
  transcriptionRequestSchema,
} from '../src/shared/contracts'

const validRequest = {
  requestId: '6d28f90f-37b1-4f3b-a767-f49f79195c72',
  audio: new Uint8Array(48),
  mimeType: 'audio/wav',
  durationMs: 1500,
}

describe('IPC contract validation', () => {
  it('accepts a valid bounded audio request', () => {
    expect(transcriptionRequestSchema.safeParse(validRequest).success).toBe(true)
  })

  it('rejects an unsupported recording format', () => {
    const result = transcriptionRequestSchema.safeParse({ ...validRequest, mimeType: 'audio/x-arbitrary' })
    expect(result.success).toBe(false)
  })

  it('rejects empty audio', () => {
    const result = transcriptionRequestSchema.safeParse({ ...validRequest, audio: new Uint8Array() })
    expect(result.success).toBe(false)
  })

  it('rejects oversized audio before it reaches a provider', () => {
    const result = transcriptionRequestSchema.safeParse({
      ...validRequest,
      audio: new Uint8Array(MAX_AUDIO_BYTES + 1),
    })
    expect(result.success).toBe(false)
  })

  it('rejects malformed request identifiers and excessive durations', () => {
    expect(transcriptionRequestSchema.safeParse({ ...validRequest, requestId: 'not-a-uuid' }).success).toBe(false)
    expect(transcriptionRequestSchema.safeParse({ ...validRequest, durationMs: 100_000 }).success).toBe(false)
  })

  it('rejects empty and malformed settings updates', () => {
    expect(settingsPatchSchema.safeParse({}).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ speechEnabled: 'yes' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ globalShortcut: 'x' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ speechEnabled: false }).success).toBe(true)
  })

  it('validates configured project records strictly', () => {
    const project = {
      id: 'f7d539e9-32e0-4dda-a38b-69c7a38176df',
      name: 'AudioNarrator',
      path: 'C:\\dev\\AudioNarrator',
      editor: 'vscode',
    }
    expect(settingsPatchSchema.safeParse({ projects: [project] }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ projects: [{ ...project, editor: 'notepad' }] }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ projects: [{ ...project, id: 'not-a-uuid' }] }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ workspaceRoots: ['C:\\dev'] }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ workspaceRoots: ['', 123] }).success).toBe(false)
    expect(
      settingsPatchSchema.safeParse({ vocabulary: ['OpenCode', 'AudioNarrator'] }).success,
    ).toBe(true)
    expect(settingsPatchSchema.safeParse({ vocabulary: [''] }).success).toBe(false)
  })
})
