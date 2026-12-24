import type { AssistantAction } from '../../../shared/actions'
import type { SettingsPatch, TranscriptionRequest } from '../../../shared/contracts'
import type {
  ActionService,
  AgentService,
  CredentialsService,
  SettingsService,
  SpeechToTextService,
} from './types'

export const desktopSpeechToText: SpeechToTextService = {
  transcribe: (request: TranscriptionRequest) => window.jarvis.transcribe(request),
  cancel: (requestId: string) => window.jarvis.cancelTranscription(requestId),
}

export const desktopSettings: SettingsService = {
  load: () => window.jarvis.getBootstrap(),
  update: (patch: SettingsPatch) => window.jarvis.updateSettings(patch),
  chooseDirectory: () => window.jarvis.chooseDirectory(),
}

export const desktopCredentials: CredentialsService = {
  setApiKey: (apiKey: string) => window.jarvis.setApiKey(apiKey),
  clearApiKey: () => window.jarvis.clearApiKey(),
  setTavilyKey: (apiKey: string) => window.jarvis.setTavilyKey(apiKey),
  clearTavilyKey: () => window.jarvis.clearTavilyKey(),
}

export const desktopActions: ActionService = {
  execute: (action: AssistantAction) => window.jarvis.executeAction(action),
  confirm: (confirmationId: string) => window.jarvis.confirmAction(confirmationId),
  cancelConfirmation: (confirmationId: string) =>
    window.jarvis.cancelConfirmation(confirmationId),
}

export const desktopAgent: AgentService = {
  respond: (transcript: string) => window.jarvis.respondToAgent(transcript),
}
