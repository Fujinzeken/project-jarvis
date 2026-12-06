import type {
  ActionExecutionResult,
  ActionPlan,
  ActionProposal,
  ActionStep,
  AssistantAction,
} from '../../../shared/actions'
import type {
  ApiKeyUpdateResult,
  Bootstrap,
  ConversationResult,
  SettingsPatch,
  SettingsUpdateResult,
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
}

export interface ActionService {
  plan(transcript: string): Promise<ActionPlan>
  execute(action: AssistantAction): Promise<ActionExecutionResult>
  followUp(transcript: string, steps: ActionStep[]): Promise<ActionProposal | null>
  confirm(confirmationId: string): Promise<ActionExecutionResult>
  cancelConfirmation(confirmationId: string): Promise<boolean>
}

export interface ConversationService {
  respond(transcript: string): Promise<ConversationResult>
}
