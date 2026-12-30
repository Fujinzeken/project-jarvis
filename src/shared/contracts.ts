import { z } from 'zod'

import type {
  ActionExecutionResult,
  AgentTurnResult,
  AssistantAction,
} from './actions'
import { projectSchema } from './projects'
import type { ResearchJobProgress } from './research'

export const MAX_RECORDING_MS = 60_000
export const MAX_AUDIO_BYTES = 12 * 1024 * 1024

export { IPC } from './ipc'

export const settingsSchema = z.object({
  speechEnabled: z.boolean(),
  reviewTranscript: z.boolean(),
  startWithWindows: z.boolean(),
  vocabulary: z.array(z.string().trim().min(1).max(60)).max(100),
  projects: z.array(projectSchema).max(20),
  workspaceRoots: z.array(z.string().trim().min(3).max(500)).max(10),
  onboardingComplete: z.boolean(),
})

export const settingsPatchSchema = settingsSchema
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'At least one setting is required.')

export const apiKeySchema = z.string().trim().min(20).max(300)

export const transcriptionRequestSchema = z.object({
  requestId: z.string().uuid(),
  audio: z
    .custom<Uint8Array>((value) => value instanceof Uint8Array, 'Audio must be a Uint8Array.')
    .refine((audio) => audio.byteLength > 44, 'The recording is empty.')
    .refine((audio) => audio.byteLength <= MAX_AUDIO_BYTES, 'The recording is too large.'),
  mimeType: z.literal('audio/wav'),
  durationMs: z.number().int().positive().max(MAX_RECORDING_MS + 5_000),
})

export type AppSettings = z.infer<typeof settingsSchema>
export type SettingsPatch = z.infer<typeof settingsPatchSchema>
export type TranscriptionRequest = z.infer<typeof transcriptionRequestSchema>

export interface ProviderStatus {
  id: string
  label: string
  model: string
  configured: boolean
  message?: string
}

export interface HotkeyStatus {
  label: string
  registered: boolean
  message?: string
}

export interface ApiKeyStatus {
  configured: boolean
  secureStorageAvailable: boolean
  model: string
  message?: string
}

export type GlobalHoldPhase = 'start' | 'finish' | 'cancel'

export interface Bootstrap {
  settings: AppSettings
  provider: ProviderStatus
  hotkey: HotkeyStatus
  apiKey: ApiKeyStatus
  tavilyKey: ApiKeyStatus
}

export type TranscriptionErrorCode =
  | 'cancelled'
  | 'not_configured'
  | 'authentication'
  | 'quota'
  | 'invalid_audio'
  | 'empty'
  | 'timeout'
  | 'unavailable'
  | 'validation'
  | 'unknown'

export type TranscriptionResult =
  | { ok: true; transcript: string }
  | { ok: false; code: TranscriptionErrorCode; message: string }

export type SettingsUpdateResult =
  | { ok: true; settings: AppSettings }
  | { ok: false; message: string; settings: AppSettings }

export type ApiKeyUpdateResult =
  | { ok: true; apiKey: ApiKeyStatus; provider: ProviderStatus }
  | { ok: false; message: string; apiKey: ApiKeyStatus; provider: ProviderStatus }

export type TavilyKeyUpdateResult =
  | { ok: true; tavilyKey: ApiKeyStatus }
  | { ok: false; message: string; tavilyKey: ApiKeyStatus }

export type SpeechControlAction = 'pause' | 'resume' | 'stop'

export type SpeechPlaybackResult =
  | { ok: true }
  | { ok: false; cancelled: boolean; message?: string }

export type ConversationResult =
  | { ok: true; text: string }
  | { ok: false; message: string }

export interface JarvisApi {
  getBootstrap(): Promise<Bootstrap>
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>
  cancelTranscription(requestId: string): Promise<boolean>
  updateSettings(patch: SettingsPatch): Promise<SettingsUpdateResult>
  setApiKey(apiKey: string): Promise<ApiKeyUpdateResult>
  clearApiKey(): Promise<ApiKeyUpdateResult>
  setTavilyKey(apiKey: string): Promise<TavilyKeyUpdateResult>
  clearTavilyKey(): Promise<TavilyKeyUpdateResult>
  speakText(requestId: string, text: string): Promise<SpeechPlaybackResult>
  controlSpeech(requestId: string, action: SpeechControlAction): Promise<boolean>
  executeAction(action: AssistantAction): Promise<ActionExecutionResult>
  confirmAction(confirmationId: string): Promise<ActionExecutionResult>
  cancelConfirmation(confirmationId: string): Promise<boolean>
  respondToAgent(transcript: string): Promise<AgentTurnResult>
  chooseDirectory(): Promise<string | null>
  onGlobalHold(callback: (phase: GlobalHoldPhase) => void): () => void
  onHotkeyStatus(callback: (status: HotkeyStatus) => void): () => void
  onResearchUpdate(callback: (progress: ResearchJobProgress) => void): () => void
}
