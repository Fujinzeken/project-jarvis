import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

import type {
  GlobalHoldPhase,
  HotkeyStatus,
  JarvisApi,
  SettingsPatch,
  TranscriptionRequest,
} from '../shared/contracts'
import { IPC } from '../shared/ipc'

const api: JarvisApi = {
  getBootstrap: () => ipcRenderer.invoke(IPC.bootstrap),
  transcribe: (request: TranscriptionRequest) => ipcRenderer.invoke(IPC.transcribe, request),
  cancelTranscription: (requestId: string) => ipcRenderer.invoke(IPC.cancelTranscription, requestId),
  updateSettings: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  setApiKey: (apiKey: string) => ipcRenderer.invoke(IPC.setApiKey, apiKey),
  clearApiKey: () => ipcRenderer.invoke(IPC.clearApiKey),
  speakText: (requestId: string, text: string) => ipcRenderer.invoke(IPC.speakText, { requestId, text }),
  controlSpeech: (requestId, action) =>
    ipcRenderer.invoke(IPC.controlSpeech, { requestId, action }),
  planAction: (transcript) => ipcRenderer.invoke(IPC.planAction, { transcript }),
  executeAction: (action) => ipcRenderer.invoke(IPC.executeAction, { action }),
  followUpAction: (transcript, steps) =>
    ipcRenderer.invoke(IPC.followUpAction, { transcript, steps }),
  confirmAction: (confirmationId) =>
    ipcRenderer.invoke(IPC.confirmAction, { confirmationId }),
  cancelConfirmation: (confirmationId) =>
    ipcRenderer.invoke(IPC.cancelConfirmation, { confirmationId }),
  respondToConversation: (transcript: string) =>
    ipcRenderer.invoke(IPC.conversationRespond, { transcript }),
  chooseDirectory: () => ipcRenderer.invoke(IPC.chooseDirectory),
  onGlobalHold: (callback) => {
    const listener = (_event: IpcRendererEvent, phase: GlobalHoldPhase) => callback(phase)
    ipcRenderer.on(IPC.globalHold, listener)
    return () => ipcRenderer.removeListener(IPC.globalHold, listener)
  },
  onHotkeyStatus: (callback) => {
    const listener = (_event: IpcRendererEvent, status: HotkeyStatus) => callback(status)
    ipcRenderer.on(IPC.hotkeyStatus, listener)
    return () => ipcRenderer.removeListener(IPC.hotkeyStatus, listener)
  },
}

contextBridge.exposeInMainWorld('jarvis', api)
