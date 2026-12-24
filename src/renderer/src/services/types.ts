import type {
  ActionExecutionResult,
  AgentTurnResult,
  AssistantAction,
} from '../../../shared/actions'
import type {
  ApiKeyUpdateResult,
  Bootstrap,
  SettingsPatch,
  SettingsUpdateResult,
  TavilyKeyUpdateResult,
  TranscriptionRequest,
  TranscriptionResult,
} from '../../../shared/contracts'

export type CapturedAudioMimeType =
  | 'audio/webm;codecs=opus'
  | 'audio/webm'
  | 'audio/mp4'
  | 'audio/ogg;codecs=opus'
  | 'audio/ogg'

export interface RecordedAudio {
  blob: Blob
  mimeType: CapturedAudioMimeType
  durationMs: number
}

export interface CaptureCallbacks {
  onMaxDuration: () => void
  onError: (error: Error) => void
}

export interface CaptureSession {
  stop(): Promise<RecordedAudio>
  cancel(): void
}

export interface AudioCaptureService {
  start(callbacks: CaptureCallbacks): Promise<CaptureSession>
}

export interface AudioEncoderService {
  encode(blob: Blob): Promise<Uint8Array>
}

export interface SpeechToTextService {
  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>
  cancel(requestId: string): Promise<boolean>
}

export interface TextToSpeechService {
  speak(text: string): Promise<void>
  stop(): void
  pause(): void
  resume(): void
}

export interface SettingsService {
  load(): Promise<Bootstrap>
  update(patch: SettingsPatch): Promise<SettingsUpdateResult>
  chooseDirectory(): Promise<string | null>
}

export interface CredentialsService {
  setApiKey(apiKey: string): Promise<ApiKeyUpdateResult>
  clearApiKey(): Promise<ApiKeyUpdateResult>
  setTavilyKey(apiKey: string): Promise<TavilyKeyUpdateResult>
  clearTavilyKey(): Promise<TavilyKeyUpdateResult>
}

export interface ActionService {
  execute(action: AssistantAction): Promise<ActionExecutionResult>
  confirm(confirmationId: string): Promise<ActionExecutionResult>
  cancelConfirmation(confirmationId: string): Promise<boolean>
}

export interface AgentService {
  respond(transcript: string): Promise<AgentTurnResult>
}
