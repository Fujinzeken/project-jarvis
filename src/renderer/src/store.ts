import { useStore } from 'zustand'

import { createAssistantStore, type AssistantStoreState } from './assistantStore'
import { BrowserAudioCapture } from './services/audioCapture'
import {
  desktopActions,
  desktopConversation,
  desktopCredentials,
  desktopSettings,
  desktopSpeechToText,
} from './services/desktopServices'
import { SystemTextToSpeech } from './services/systemTextToSpeech'
import { BrowserWavEncoder } from './services/wavEncoder'

export const assistantStore = createAssistantStore({
  capture: new BrowserAudioCapture(),
  encoder: new BrowserWavEncoder(),
  stt: desktopSpeechToText,
  tts: new SystemTextToSpeech(),
  settings: desktopSettings,
  credentials: desktopCredentials,
  actions: desktopActions,
  conversation: desktopConversation,
})

export function useAssistantStore<T>(selector: (state: AssistantStoreState) => T): T {
  return useStore(assistantStore, selector)
}
