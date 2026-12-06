import type { ActionStep, AssistantAction } from '../../../shared/actions'
import type { SettingsPatch, TranscriptionRequest } from '../../../shared/contracts'
import type {
  ActionService,
  ConversationService,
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
}

export const desktopActions: ActionService = {
  plan: (transcript: string) => window.jarvis.planAction(transcript),
  execute: (action: AssistantAction) => window.jarvis.executeAction(action),
  followUp: (transcript: string, steps: ActionStep[]) =>
    window.jarvis.followUpAction(transcript, steps),
  confirm: (confirmationId: string) => window.jarvis.confirmAction(confirmationId),
  cancelConfirmation: (confirmationId: string) =>
    window.jarvis.cancelConfirmation(confirmationId),
}

export const desktopConversation: ConversationService = {
  respond: (transcript: string) => window.jarvis.respondToConversation(transcript),
}
