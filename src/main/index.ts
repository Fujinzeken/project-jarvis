import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

import { pathToFileURL } from 'node:url'

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from 'electron'
import { z } from 'zod'

import {
  assistantActionSchema,
  type ActionExecutionResult,
  type AgentTurnResult,
} from '../shared/actions'
import {
  apiKeySchema,
  IPC,
  settingsPatchSchema,
  transcriptionRequestSchema,
  type ApiKeyUpdateResult,
  type AppSettings,
  type SpeechControlAction,
  type SpeechPlaybackResult,
  type SettingsUpdateResult,
  type TavilyKeyUpdateResult,
  type TranscriptionErrorCode,
  type TranscriptionResult,
} from '../shared/contracts'
import { ActionService } from './actions'
import { OpenAiAgentModel } from './agentModel'
import { AgentRuntime } from './agentRuntime'
import { AgentSession } from './agentSession'
import { JsonlTrace } from './agentTrace'
import { WindowsAppService } from './appService'
import { ContactStore } from './contacts'
import { ConversationService } from './conversationService'
import { CredentialStore } from './credentials'
import { WindowsDesktopAdapter } from './desktopAdapter'
import { FileResolver } from './fileResolver'
import { GroundingTools } from './groundingTools'
import { HoldShortcutManager } from './holdShortcut'
import { MemoryStore } from './memoryStore'
import { OpenCodeService } from './openCodeService'
import { createReportSaver, ResearchJobManager } from './researchJobManager'
import { OpenAiResearchReasoner } from './researchReasoner'
import { createSearchProvider } from './searchProvider'
import { createDefaultToolRegistry } from './toolRegistry'
import { WorkspaceProjectResolver } from './projectResolver'
import { WebResearchService } from './researchService'
import { SettingsStore } from './settings'
import { SystemTextToSpeechManager } from './systemTextToSpeech'
import { TelegramMessageService } from './telegramService'
import { WindowsTextHandoffService } from './textHandoff'
import {
  createSpeechToTextProvider,
  type HybridSpeechToTextProvider,
  SttProviderError,
} from './speechToText'

const pendingTranscriptions = new Map<string, { controller: AbortController; ownerId: number }>()
const speechRequestSchema = z.object({
  requestId: z.string().uuid(),
  text: z.string().trim().min(1).max(2_000),
})
const speechControlSchema = z.object({
  requestId: z.string().uuid(),
  action: z.enum(['pause', 'resume', 'stop']),
})
const actionExecuteSchema = z.object({ action: assistantActionSchema })
const actionConfirmationSchema = z.object({
  confirmationId: z.string().uuid(),
})
const agentTurnSchema = z.object({ transcript: z.string().trim().min(1).max(10_000) })

let mainWindow: BrowserWindow | null = null

function transcriptionFailure(code: TranscriptionErrorCode, message: string): TranscriptionResult {
  return { ok: false, code, message }
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const window = mainWindow
  if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id) return false

  const frame = event.senderFrame
  const mainFrame = event.sender.mainFrame
  if (!frame || frame.processId !== mainFrame.processId || frame.routingId !== mainFrame.routingId) return false

  try {
    const frameUrl = new URL(frame.url)
    if (process.env.ELECTRON_RENDERER_URL) {
      return frameUrl.origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
    }
    return frameUrl.href === pathToFileURL(join(__dirname, '../renderer/index.html')).href
  } catch {
    return false
  }
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.')
}

let tray: Tray | null = null
let isQuitting = false
let trayHintShown = false
let readStartWithWindows: (() => boolean) | null = null
let writeStartWithWindows: ((enabled: boolean) => Promise<void>) | null = null

function applyStartWithWindows(enabled: boolean): void {
  if (process.platform !== 'win32') return
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled })
    } else {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
        args: [app.getAppPath()],
      })
    }
  } catch {
    // Login item changes are best effort; the preference is still persisted.
  }
}

function rebuildTrayMenu(): void {
  if (!tray) return
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Jarvis', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: readStartWithWindows?.() ?? false,
        click: (item) => {
          void writeStartWithWindows?.(item.checked)
        },
      },
      { type: 'separator' },
      {
        label: 'Quit Jarvis',
        click: () => {
          isQuitting = true
          app.quit()
        },
      },
    ]),
  )
}

function createTray(): void {
  try {
    tray = new Tray(join(app.getAppPath(), 'resources', 'windows', 'jarvis.ico'))
    tray.setToolTip('Jarvis')
    tray.on('click', () => showMainWindow())
    tray.on('double-click', () => showMainWindow())
    rebuildTrayMenu()
  } catch {
    tray = null
  }
}

function showMainWindow(): void {
  if (!mainWindow) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 430,
    height: 660,
    minWidth: 380,
    minHeight: 540,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0b0d10',
    title: 'Jarvis',
    icon: join(app.getAppPath(), 'resources', 'windows', 'jarvis.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow = window
  window.once('ready-to-show', () => window.show())
  window.on('close', (event) => {
    if (isQuitting || !tray) return
    event.preventDefault()
    window.hide()
    if (!trayHintShown) {
      trayHintShown = true
      try {
        if (Notification.isSupported()) {
          new Notification({
            title: 'Jarvis',
            body: 'Jarvis is still running in the tray. Click the Jarvis tray icon to reopen it.',
          }).show()
        }
      } catch {
        // A missing tray hint is harmless.
      }
    }
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(permission === 'media' && webContents.id === window.webContents.id)
  })

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(
  settings: SettingsStore,
  hotkeys: HoldShortcutManager,
  sttProvider: HybridSpeechToTextProvider,
  credentials: CredentialStore,
  tts: SystemTextToSpeechManager,
  actions: ActionService,
  agent: AgentRuntime,
  onSettingsUpdated?: (settings: AppSettings) => void,
): void {
  let settingsQueue: Promise<void> = Promise.resolve()

  const updateSettings = (input: unknown): Promise<SettingsUpdateResult> => {
    const run = settingsQueue.then(async (): Promise<SettingsUpdateResult> => {
      const parsed = settingsPatchSchema.safeParse(input)
      if (!parsed.success) return { ok: false, message: 'The settings update is invalid.', settings: settings.get() }

      let patch = parsed.data
      if (patch.projects) {
        const seenNames = new Set<string>()
        const seenIds = new Set<string>()
        const normalizedProjects = []
        for (const project of patch.projects) {
          const nameKey = project.name.toLowerCase()
          if (seenNames.has(nameKey) || seenIds.has(project.id)) {
            return { ok: false, message: 'Project names and IDs must be unique.', settings: settings.get() }
          }
          seenNames.add(nameKey)
          seenIds.add(project.id)

          if (!isAbsolute(project.path)) {
            return { ok: false, message: 'Project paths must be absolute folders.', settings: settings.get() }
          }
          const normalizedPath = resolve(project.path)
          try {
            if (!(await stat(normalizedPath)).isDirectory()) throw new Error()
          } catch {
            return { ok: false, message: `Project folder not found: ${normalizedPath}`, settings: settings.get() }
          }
          normalizedProjects.push({ ...project, path: normalizedPath })
        }
        patch = { ...patch, projects: normalizedProjects }
      }

      if (patch.workspaceRoots) {
        const seenRoots = new Set<string>()
        const normalizedRoots = []
        for (const root of patch.workspaceRoots) {
          if (!isAbsolute(root)) {
            return { ok: false, message: 'Workspace roots must be absolute folders.', settings: settings.get() }
          }
          const normalizedRoot = resolve(root)
          const key = normalizedRoot.toLowerCase()
          if (seenRoots.has(key)) {
            return { ok: false, message: 'Workspace roots must be unique.', settings: settings.get() }
          }
          seenRoots.add(key)
          try {
            if (!(await stat(normalizedRoot)).isDirectory()) throw new Error()
          } catch {
            return { ok: false, message: `Workspace root not found: ${normalizedRoot}`, settings: settings.get() }
          }
          normalizedRoots.push(normalizedRoot)
        }
        patch = { ...patch, workspaceRoots: normalizedRoots }
      }

      try {
        const updated = await settings.update(patch)
        sttProvider.setVocabulary(updated.vocabulary)
        applyStartWithWindows(updated.startWithWindows)
        onSettingsUpdated?.(updated)
        return { ok: true, settings: updated }
      } catch {
        return {
          ok: false,
          message: 'Settings could not be saved. Check folder permissions and try again.',
          settings: settings.get(),
        }
      }
    })
    settingsQueue = run.then(() => undefined, () => undefined)
    return run
  }

  const apiKeyFailure = (message: string): ApiKeyUpdateResult => ({
    ok: false,
    message,
    apiKey: credentials.getStatus(),
    provider: sttProvider.getStatus(),
  })

  const tavilyFailure = (message: string): TavilyKeyUpdateResult => ({
    ok: false,
    message,
    tavilyKey: credentials.getTavilyStatus(),
  })

  ipcMain.handle(IPC.bootstrap, (event) => {
    assertTrustedSender(event)
    return {
      settings: settings.get(),
      provider: sttProvider.getStatus(),
      hotkey: hotkeys.getStatus(),
      apiKey: credentials.getStatus(),
      tavilyKey: credentials.getTavilyStatus(),
    }
  })

  ipcMain.handle(IPC.setApiKey, async (event, input: unknown): Promise<ApiKeyUpdateResult> => {
    assertTrustedSender(event)
    const parsed = apiKeySchema.safeParse(input)
    if (!parsed.success) return apiKeyFailure('Enter a valid OpenAI API key.')

    try {
      await credentials.save(parsed.data)
      sttProvider.setApiKey(parsed.data)
      return { ok: true, apiKey: credentials.getStatus(), provider: sttProvider.getStatus() }
    } catch {
      return apiKeyFailure('The API key could not be saved securely. Check Windows credential storage.')
    }
  })

  ipcMain.handle(IPC.clearApiKey, async (event): Promise<ApiKeyUpdateResult> => {
    assertTrustedSender(event)
    try {
      await credentials.clear()
      sttProvider.setApiKey(null)
      return { ok: true, apiKey: credentials.getStatus(), provider: sttProvider.getStatus() }
    } catch {
      return apiKeyFailure('The API key could not be removed. Close Jarvis and try again.')
    }
  })

  ipcMain.handle(
    IPC.setTavilyKey,
    async (event, input: unknown): Promise<TavilyKeyUpdateResult> => {
      assertTrustedSender(event)
      const parsed = apiKeySchema.safeParse(input)
      if (!parsed.success) return tavilyFailure('Enter a valid Tavily API key.')

      try {
        await credentials.saveTavilyKey(parsed.data)
        return { ok: true, tavilyKey: credentials.getTavilyStatus() }
      } catch {
        return tavilyFailure(
          'The Tavily key could not be saved securely. Check Windows credential storage.',
        )
      }
    },
  )

  ipcMain.handle(IPC.clearTavilyKey, async (event): Promise<TavilyKeyUpdateResult> => {
    assertTrustedSender(event)
    try {
      await credentials.clearTavilyKey()
      return { ok: true, tavilyKey: credentials.getTavilyStatus() }
    } catch {
      return tavilyFailure('The Tavily key could not be removed. Close Jarvis and try again.')
    }
  })

  ipcMain.handle(IPC.speakText, (event, input: unknown): Promise<SpeechPlaybackResult> => {
    assertTrustedSender(event)
    const parsed = speechRequestSchema.safeParse(input)
    if (!parsed.success) {
      return Promise.resolve({
        ok: false,
        cancelled: false,
        message: 'The spoken response request is invalid.',
      })
    }
    return tts.speak(parsed.data.requestId, parsed.data.text)
  })

  ipcMain.handle(IPC.controlSpeech, (event, input: unknown): boolean => {
    assertTrustedSender(event)
    const parsed = speechControlSchema.safeParse(input)
    if (!parsed.success) return false
    return tts.control(parsed.data.requestId, parsed.data.action as SpeechControlAction)
  })

  ipcMain.handle(IPC.executeAction, (event, input: unknown): Promise<ActionExecutionResult> => {
    assertTrustedSender(event)
    const parsed = actionExecuteSchema.safeParse(input)
    if (!parsed.success) return Promise.resolve({ ok: false, message: 'That action is not supported.' })
    return actions.execute(parsed.data.action)
  })

  ipcMain.handle(
    IPC.confirmAction,
    async (event, input: unknown): Promise<ActionExecutionResult> => {
      assertTrustedSender(event)
      const parsed = actionConfirmationSchema.safeParse(input)
      if (!parsed.success) {
        return { ok: false, message: 'That confirmation is invalid.' }
      }
      return actions.confirm(parsed.data.confirmationId)
    },
  )

  ipcMain.handle(IPC.cancelConfirmation, (event, input: unknown): boolean => {
    assertTrustedSender(event)
    const parsed = actionConfirmationSchema.safeParse(input)
    if (!parsed.success) return false
    return actions.cancelConfirmation(parsed.data.confirmationId)
  })

  ipcMain.handle(IPC.agentRespond, async (event, input: unknown): Promise<AgentTurnResult> => {
    assertTrustedSender(event)
    const parsed = agentTurnSchema.safeParse(input)
    if (!parsed.success) {
      const message = 'The request is invalid.'
      return { kind: 'error', response: message, message, steps: [] }
    }
    return agent.respond(parsed.data.transcript)
  })

  ipcMain.handle(IPC.chooseDirectory, async (event) => {
    assertTrustedSender(event)
    if (!mainWindow) return null
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a project folder',
      properties: ['openDirectory'],
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.transcribe, async (event, input: unknown): Promise<TranscriptionResult> => {
    assertTrustedSender(event)
    const parsed = transcriptionRequestSchema.safeParse(input)
    if (!parsed.success) {
      return transcriptionFailure(
        'validation',
        parsed.error.issues[0]?.message ?? 'The transcription request is invalid.',
      )
    }

    const request = parsed.data
    if (pendingTranscriptions.has(request.requestId)) {
      return transcriptionFailure('validation', 'This transcription request is already in progress.')
    }

    const controller = new AbortController()
    pendingTranscriptions.set(request.requestId, { controller, ownerId: event.sender.id })
    try {
      return { ok: true, transcript: await sttProvider.transcribe(request, controller.signal) }
    } catch (error) {
      if (error instanceof SttProviderError) return transcriptionFailure(error.code, error.message)
      return transcriptionFailure('unknown', 'Transcription failed unexpectedly. Please try again.')
    } finally {
      pendingTranscriptions.delete(request.requestId)
    }
  })

  ipcMain.handle(IPC.cancelTranscription, (event, input: unknown) => {
    assertTrustedSender(event)
    const requestId = z.string().uuid().safeParse(input)
    if (!requestId.success) return false
    const pending = pendingTranscriptions.get(requestId.data)
    if (!pending || pending.ownerId !== event.sender.id) return false
    pending.controller.abort()
    return true
  })

  ipcMain.handle(IPC.updateSettings, (event, input: unknown): Promise<SettingsUpdateResult> => {
    assertTrustedSender(event)
    return updateSettings(input)
  })
}

app.on('second-instance', () => {
  showMainWindow()
})

app.on('before-quit', () => {
  isQuitting = true
})

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(async () => {
  const desktopPath = app.getPath('desktop')
  const defaultWorkspaceRoots = [
    desktopPath,
    app.getPath('documents'),
    app.getPath('downloads'),
  ]
    .filter((path, index, all) => {
      return existsSync(path) && all.findIndex((item) => item.toLowerCase() === path.toLowerCase()) === index
    })
    .slice(0, 10)
  const legacyWorkspaceRoots = [
    join(desktopPath, 'Work'),
    join(desktopPath, 'work'),
    join(desktopPath, 'projects'),
    join(desktopPath, 'mobile'),
  ].filter((path, index, all) => {
    return existsSync(path) && all.findIndex((item) => item.toLowerCase() === path.toLowerCase()) === index
  })
  const settings = new SettingsStore(
    join(app.getPath('userData'), 'settings.json'),
    defaultWorkspaceRoots,
    legacyWorkspaceRoots,
  )
  const contacts = new ContactStore(join(app.getPath('userData'), 'contacts.json'))
  const credentials = new CredentialStore(join(app.getPath('userData'), 'credentials.json'), safeStorage)
  const sttProvider = createSpeechToTextProvider()
  const tts = new SystemTextToSpeechManager()
  const desktop = new WindowsDesktopAdapter((url) => shell.openExternal(url, { activate: true }))
  const projectResolver = new WorkspaceProjectResolver(() => settings.get().workspaceRoots)
  const fileResolver = new FileResolver(() => settings.get().workspaceRoots)
  const apps = new WindowsAppService()
  const textHandoff = new WindowsTextHandoffService()
  const telegram = new TelegramMessageService()
  const searchProvider = createSearchProvider(() => credentials.getTavilyKey())
  const researcher = new WebResearchService(() => credentials.getApiKey(), searchProvider)
  const conversation = new ConversationService(() => credentials.getApiKey())
  const agentSession = new AgentSession()
  const memory = new MemoryStore(join(app.getPath('userData'), 'memory.json'))
  const agentTrace = new JsonlTrace(join(app.getPath('userData'), 'logs', 'agent-trace.jsonl'))
  const researchJobs = new ResearchJobManager({
    searchProvider,
    reasoner: new OpenAiResearchReasoner(() => credentials.getApiKey(), fetch),
    saveReport: createReportSaver(join(app.getPath('userData'), 'research')),
    memory,
    trace: agentTrace,
    onUpdate: (progress) => {
      mainWindow?.webContents.send(IPC.researchUpdate, progress)
      if (progress.status === 'awaiting_input' && progress.question) {
        const options = progress.options?.length
          ? ` Options: ${progress.options.join(', ')}.`
          : ''
        agentSession.recordAssistant(
          `Research on ${progress.topic} is waiting for your answer: ${progress.question}${options}`,
        )
      } else if (progress.status === 'completed' && progress.summary) {
        agentSession.recordAssistant(
          `Research completed on ${progress.topic}: ${progress.summary}`,
        )
      }
    },
  })
  const openCode = new OpenCodeService(
    () => credentials.getApiKey(),
    fetch,
    (text) => conversation.rememberContext(text),
  )
  const actions = new ActionService(
    desktop,
    () => credentials.getApiKey(),
    () => settings.get().projects,
    fetch,
    projectResolver,
    apps,
    telegram,
    {
      findContact: async (alias) => {
        const contact = contacts.find(alias)[0]
        return contact
          ? { platform: contact.platform, displayName: contact.displayName }
          : null
      },
      remember: (alias, platform, displayName) => contacts.remember(alias, platform, displayName),
    },
    researcher,
    openCode,
    fileResolver,
    undefined,
    textHandoff,
    (action, result) => {
      agentSession.rememberResult(action.type, result.ok, result.message)
      if (result.ok && action.type === 'send_message') {
        memory.rememberContactAlias(action.alias ?? action.recipient, action.recipient)
      }
    },
  )
  const agent = new AgentRuntime({
    model: new OpenAiAgentModel(() => credentials.getApiKey(), fetch),
    registry: createDefaultToolRegistry(),
    grounding: new GroundingTools({
      contacts: telegram,
      windows: apps,
      files: fileResolver,
      sessions: openCode,
      history: telegram,
      memory,
      research: researchJobs,
    }),
    actions,
    session: agentSession,
    memory,
    getProjects: () => settings.get().projects,
    trace: agentTrace,
  })
  const hotkeys = new HoldShortcutManager(
    (phase) => {
      if (phase === 'start') {
        void textHandoff.rememberForeground().catch(() => undefined)
      }
      mainWindow?.webContents.send(IPC.globalHold, phase)
    },
    (status) => mainWindow?.webContents.send(IPC.hotkeyStatus, status),
  )

  app.setAccessibilitySupportEnabled(true)
  await Promise.all([
    settings.load(),
    contacts.load(),
    credentials.load(),
    memory.load(),
    sttProvider.initialize(),
    hotkeys.start(),
  ])
  sttProvider.setApiKey(credentials.getApiKey())
  sttProvider.setVocabulary(settings.get().vocabulary)
  readStartWithWindows = () => settings.get().startWithWindows
  writeStartWithWindows = async (enabled) => {
    try {
      const updated = await settings.update({ startWithWindows: enabled })
      applyStartWithWindows(updated.startWithWindows)
    } catch {
      // Keep the previous login-item state if the setting could not be saved.
    }
    rebuildTrayMenu()
  }
  applyStartWithWindows(settings.get().startWithWindows)
  registerIpc(settings, hotkeys, sttProvider, credentials, tts, actions, agent, () => {
    rebuildTrayMenu()
  })
  createTray()
  createWindow()

  app.on('activate', () => {
    showMainWindow()
  })
  app.on('will-quit', () => {
    tray?.destroy()
    tray = null
    hotkeys.dispose()
    tts.dispose()
    pendingTranscriptions.forEach(({ controller }) => controller.abort())
    pendingTranscriptions.clear()
  })
  })
} else {
  app.quit()
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
