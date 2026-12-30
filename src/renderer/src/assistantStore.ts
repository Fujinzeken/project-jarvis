import { createStore } from 'zustand/vanilla'

import type {
  ActionExecutionResult,
  ActionProposal,
  AssistantAction,
  ClarificationActionType,
  ClarificationCandidate,
  ConfirmationTarget,
  SendMessageClarificationContext,
} from '../../shared/actions'
import type { ResearchJobProgress } from '../../shared/research'
import {
  MAX_AUDIO_BYTES,
  type ApiKeyStatus,
  type AppSettings,
  type Bootstrap,
  type GlobalHoldPhase,
  type HotkeyStatus,
  type ProviderStatus,
  type SettingsPatch,
} from '../../shared/contracts'
import type {
  ActionService,
  AgentService,
  AudioCaptureService,
  AudioEncoderService,
  CaptureSession,
  CredentialsService,
  SettingsService,
  SpeechToTextService,
  TextToSpeechService,
} from './services/types'

export type AssistantStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'reviewing'
  | 'planning'
  | 'executing'
  | 'speaking'
  | 'error'

export interface ActionView {
  action: AssistantAction
  summary: string
  status: 'executing' | 'completed' | 'failed'
  message?: string
}

export interface ClarificationView {
  message: string
  actionType: ClarificationActionType
  candidates: ClarificationCandidate[]
  sendContext?: SendMessageClarificationContext
}

export interface ConfirmationView {
  confirmationId: string
  proposal: ActionProposal
  message: string
  expiresAt: number
  target?: ConfirmationTarget
}

function confirmationIntent(transcript: string): 'approve' | 'cancel' | null {
  const text = transcript.trim().toLowerCase().replace(/[.?!]+$/, '')
  if (/^(?:approve|confirm|yes|yeah|do it|insert it|type it|go ahead|okay|ok)$/.test(text)) {
    return 'approve'
  }
  if (/^(?:cancel|no|stop|don't|do not|never mind|nevermind)$/.test(text)) {
    return 'cancel'
  }
  return null
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function selectClarificationCandidate(
  candidates: ClarificationCandidate[],
  transcript: string,
): ClarificationCandidate | null {
  const compactTranscript = compact(transcript)
  const nameMatches = candidates.filter(
    (candidate) => compact(candidate.name).length >= 3 && compactTranscript.includes(compact(candidate.name)),
  )
  if (nameMatches.length === 1) return nameMatches[0]

  const ordinalPatterns = [
    /\b(?:the\s+)?first(?:\s+one)?\b|\b(?:number|option)\s+one\b|^\s*one\s*[.!?]?\s*$/i,
    /\b(?:the\s+)?second(?:\s+one)?\b|\b(?:number|option)\s+two\b|^\s*two\s*[.!?]?\s*$/i,
    /\b(?:the\s+)?third(?:\s+one)?\b|\b(?:number|option)\s+three\b|^\s*three\s*[.!?]?\s*$/i,
    /\b(?:the\s+)?fourth(?:\s+one)?\b|\b(?:number|option)\s+four\b|^\s*four\s*[.!?]?\s*$/i,
  ]
  for (let index = 0; index < Math.min(candidates.length, ordinalPatterns.length); index += 1) {
    if (ordinalPatterns[index].test(transcript)) return candidates[index]
  }
  return null
}

function clarificationAction(
  actionType: ClarificationActionType,
  candidate: ClarificationCandidate,
  sendContext?: SendMessageClarificationContext,
): AssistantAction | null {
  if (actionType === 'send_message') {
    if (!sendContext) return null
    return {
      type: 'send_message',
      platform: sendContext.platform,
      recipient: candidate.name,
      alias: sendContext.alias,
      message: sendContext.message,
    }
  }
  if (actionType === 'open_path') {
    return { type: 'open_path', path: candidate.id }
  }
  if (actionType === 'open_app' || actionType === 'focus_app') {
    return { type: actionType, appName: candidate.name, appId: candidate.id }
  }
  return { type: actionType, projectName: candidate.name, projectId: candidate.id }
}

function clarificationSummary(
  actionType: ClarificationActionType,
  candidate: ClarificationCandidate,
): string {
  if (actionType === 'send_message') return `Send a Telegram message to ${candidate.name}`
  if (actionType === 'open_path') return `Open ${candidate.name}`
  if (actionType === 'open_terminal') return `Open a terminal in ${candidate.name}`
  if (actionType === 'focus_app') return `Focus ${candidate.name}`
  return `Open ${candidate.name}`
}

function summarizeAction(action: AssistantAction): string {
  switch (action.type) {
    case 'send_message':
      return `Send a Telegram message to ${action.recipient}`
    case 'type_text':
      return action.targetApp ? `Type text into ${action.targetApp}` : 'Type text into the active app'
    case 'copy_text':
      return 'Copy text to the clipboard'
    case 'open_url':
      return 'Open a web page'
    case 'open_project':
      return `Open ${action.projectName}`
    case 'open_terminal':
      return `Open a terminal in ${action.projectName}`
    case 'open_app':
      return `Open ${action.appName}`
    case 'focus_app':
      return `Focus ${action.appName}`
    case 'open_path':
      return 'Open a file or folder'
    case 'research_web':
      return `Search for "${action.query}"`
    case 'send_agent_prompt':
      return 'Send a prompt to OpenCode'
    case 'read_agent_response':
      return 'Read the latest OpenCode response'
    case 'read_agent_status':
      return 'Read the OpenCode status'
    case 'open_agent_session':
      return `Open the OpenCode session "${action.session}"`
    case 'open_agent_project':
      return `Select the OpenCode project "${action.project}"`
    case 'select_agent_option':
      return `Choose the OpenCode option "${action.option}"`
    default:
      return 'Completed an action'
  }
}

export interface AssistantServices {
  capture: AudioCaptureService
  encoder: AudioEncoderService
  stt: SpeechToTextService
  tts: TextToSpeechService
  settings: SettingsService
  credentials: CredentialsService
  actions: ActionService
  agent: AgentService
  createRequestId?: () => string
}

export interface AssistantStoreState {
  status: AssistantStatus
  transcript: string
  response: string
  lastAction: ActionView | null
  pendingClarification: ClarificationView | null
  pendingConfirmation: ConfirmationView | null
  researchJob: ResearchJobProgress | null
  error: string | null
  notice: string | null
  speechPaused: boolean
  settingsOpen: boolean
  settingsSaving: boolean
  settingsError: string | null
  settings: AppSettings
  bootstrapped: boolean
  provider: ProviderStatus | null
  hotkey: HotkeyStatus | null
  apiKey: ApiKeyStatus | null
  apiKeySaving: boolean
  tavilyKey: ApiKeyStatus | null
  tavilyKeySaving: boolean
  bootstrap: () => Promise<void>
  startListening: () => Promise<void>
  finishListening: () => Promise<void>
  handleGlobalHold: (phase: GlobalHoldPhase) => void
  handleResearchUpdate: (progress: ResearchJobProgress) => void
  setHotkeyStatus: (status: HotkeyStatus) => void
  chooseClarification: (candidate: ClarificationCandidate) => Promise<void>
  confirmAction: () => Promise<void>
  cancelConfirmation: () => Promise<void>
  runTranscript: (text?: string) => Promise<void>
  beginTranscriptEdit: () => void
  setTranscript: (text: string) => void
  cancel: () => void
  stopSpeaking: () => void
  replaySpeaking: () => void
  testVoice: () => void
  toggleSpeechPause: () => void
  dismissError: () => void
  setSettingsOpen: (open: boolean) => void
  updateSettings: (patch: SettingsPatch) => Promise<boolean>
  chooseDirectory: () => Promise<string | null>
  saveApiKey: (apiKey: string) => Promise<boolean>
  clearApiKey: () => Promise<boolean>
  saveTavilyKey: (apiKey: string) => Promise<boolean>
  clearTavilyKey: () => Promise<boolean>
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function createAssistantStore(services: AssistantServices) {
  return createStore<AssistantStoreState>((set, get) => {
    let operation = 0
    let captureSession: CaptureSession | null = null
    let transcriptionId: string | null = null
    let finishRequested = false
    let confirmationTimer: ReturnType<typeof setTimeout> | null = null
    let announcingError = false
    const createRequestId = services.createRequestId ?? (() => crypto.randomUUID())

    const clearConfirmationTimer = () => {
      if (confirmationTimer) {
        clearTimeout(confirmationTimer)
        confirmationTimer = null
      }
    }

    const setPendingConfirmation = (pending: ConfirmationView | null) => {
      clearConfirmationTimer()
      if (pending) {
        confirmationTimer = setTimeout(() => {
          if (get().pendingConfirmation?.confirmationId === pending.confirmationId) {
            set({
              pendingConfirmation: null,
              notice: 'That confirmation expired. Ask again if you still want it.',
            })
          }
        }, Math.max(0, pending.expiresAt - Date.now()))
      }
      set({ pendingConfirmation: pending })
    }

    const fail = (message: string) => {
      set({ status: 'error', error: message, notice: null, speechPaused: false })
      if (!get().settings.speechEnabled || announcingError) return
      announcingError = true
      services.tts.stop()
      void services.tts
        .speak(`I couldn't complete that. ${message}`)
        .catch(() => undefined)
        .finally(() => {
          announcingError = false
        })
    }

    const speakResponse = async (text: string, activeOperation: number) => {
      set({ status: 'speaking', speechPaused: false, error: null, settingsOpen: false })
      try {
        await services.tts.speak(text)
        if (operation === activeOperation && get().status === 'speaking') {
          set({ status: 'idle', speechPaused: false })
        }
      } catch (error) {
        if (operation === activeOperation) fail(errorMessage(error, 'The response could not be spoken.'))
      }
    }

    const runProposal = async (
      proposal: ActionProposal,
      activeOperation: number,
    ): Promise<ActionExecutionResult | null> => {
      set({ status: 'executing', lastAction: { ...proposal, status: 'executing' } })
      const execution = await services.actions.execute(proposal.action)
      if (operation !== activeOperation) return null
      if (!execution.ok) {
        set({ lastAction: { ...proposal, status: 'failed', message: execution.message } })
        fail(execution.message)
        return null
      }
      set({ lastAction: { ...proposal, status: 'completed', message: execution.message } })
      return execution
    }

    const processTranscript = async (
      transcript: string,
      activeOperation: number,
    ): Promise<void> => {
      setTimeout(() => {
        if (
          operation === activeOperation &&
          (get().status === 'planning' || get().status === 'executing')
        ) {
          set({ notice: 'Still working. Some actions take a little longer.' })
        }
      }, 5_000)

      const confirmation = get().pendingConfirmation
      if (confirmation) {
        const intent = confirmationIntent(transcript)
        if (intent === 'approve') {
          await get().confirmAction()
          return
        }
        if (intent === 'cancel') {
          await get().cancelConfirmation()
          return
        }
        const response = 'Say approve to insert the text, or cancel.'
        set({ response, error: null, notice: null })
        if (get().settings.speechEnabled) await speakResponse(response, activeOperation)
        else set({ status: 'idle' })
        return
      }

      const pending = get().pendingClarification
      if (pending) {
        const selected = selectClarificationCandidate(pending.candidates, transcript)
        if (selected) {
          const selectedAction = clarificationAction(
            pending.actionType,
            selected,
            pending.sendContext,
          )
          if (!selectedAction) {
            set({ pendingClarification: null })
            fail('That clarification is missing its message details.')
            return
          }
          set({ pendingClarification: null })
          const result = await runProposal(
            {
              action: selectedAction,
              summary: clarificationSummary(pending.actionType, selected),
            },
            activeOperation,
          )
          if (!result) return
          set({ response: result.message, error: null, notice: null })
          if (get().settings.speechEnabled) await speakResponse(result.message, activeOperation)
          else set({ status: 'idle' })
          return
        }
        set({ pendingClarification: null })
      }

      const turn = await services.agent.respond(transcript)
      if (operation !== activeOperation) return

      if (turn.steps.length > 0) {
        const last = turn.steps[turn.steps.length - 1]
        set({
          lastAction: {
            action: last.action,
            summary: summarizeAction(last.action),
            status: last.result.ok ? 'completed' : 'failed',
            message: last.result.message,
          },
        })
      }

      if (turn.kind === 'error') {
        fail(turn.message)
        return
      }

      const response = turn.response
      if (turn.kind === 'confirmation') {
        setPendingConfirmation({
          confirmationId: turn.confirmationId,
          proposal: turn.proposal,
          message: turn.response,
          expiresAt: turn.expiresAt,
          target: turn.target,
        })
        set({ response, error: null, notice: null })
        if (get().settings.speechEnabled) await speakResponse(response, activeOperation)
        else set({ status: 'idle' })
        return
      }

      if (turn.kind === 'clarification') {
        set({
          pendingClarification: {
            message: turn.response,
            actionType: turn.actionType,
            candidates: turn.candidates,
            sendContext: turn.sendContext,
          },
          response,
          error: null,
          notice: null,
        })
        if (get().settings.speechEnabled) await speakResponse(response, activeOperation)
        else set({ status: 'idle' })
        return
      }

      set({ response, error: null, notice: null })
      if (get().settings.speechEnabled) await speakResponse(response, activeOperation)
      else set({ status: 'idle' })
    }

    return {
      status: 'idle',
      transcript: '',
      response: '',
      lastAction: null,
      pendingClarification: null,
      pendingConfirmation: null,
      researchJob: null,
      error: null,
      notice: null,
      speechPaused: false,
      settingsOpen: false,
      settingsSaving: false,
      settingsError: null,
      settings: {
        speechEnabled: true,
        reviewTranscript: false,
        startWithWindows: false,
        vocabulary: [],
        projects: [],
        workspaceRoots: [],
        onboardingComplete: false,
      },
      bootstrapped: false,
      provider: null,
      hotkey: null,
      apiKey: null,
      apiKeySaving: false,
      tavilyKey: null,
      tavilyKeySaving: false,

      bootstrap: async () => {
        try {
          const bootstrap: Bootstrap = await services.settings.load()
          set({
            settings: bootstrap.settings,
            provider: bootstrap.provider,
            hotkey: bootstrap.hotkey,
            apiKey: bootstrap.apiKey,
            tavilyKey: bootstrap.tavilyKey ?? null,
            bootstrapped: true,
            settingsError: bootstrap.hotkey.registered ? null : bootstrap.hotkey.message,
          })
        } catch (error) {
          fail(errorMessage(error, 'Jarvis could not load its settings. Restart the app and try again.'))
        }
      },

      startListening: async () => {
        const status = get().status
        if (
          status === 'listening' ||
          status === 'transcribing' ||
          status === 'planning' ||
          status === 'executing'
        ) {
          return
        }

        const activeOperation = ++operation
        finishRequested = false
        transcriptionId = null
        services.tts.stop()
        set({
          status: 'listening',
          transcript: '',
          response: '',
          lastAction: null,
          error: null,
          notice: null,
          speechPaused: false,
          settingsOpen: false,
        })

        try {
          const session = await services.capture.start({
            onMaxDuration: () => {
              if (operation !== activeOperation || get().status !== 'listening') return
              set({ notice: 'Recording limit reached. Transcribing the captured audio.' })
              void get().finishListening()
            },
            onError: (error) => {
              if (operation !== activeOperation) return
              ++operation
              captureSession?.cancel()
              captureSession = null
              fail(error.message)
            },
          })

          if (operation !== activeOperation) {
            session.cancel()
            return
          }

          captureSession = session
          if (finishRequested) void get().finishListening()
        } catch (error) {
          if (operation === activeOperation) {
            captureSession = null
            fail(errorMessage(error, 'The microphone could not be started.'))
          }
        }
      },

      finishListening: async () => {
        if (get().status !== 'listening') return
        if (!captureSession) {
          finishRequested = true
          return
        }

        const session = captureSession
        finishRequested = false
        const activeOperation = operation
        const requestId = createRequestId()
        transcriptionId = requestId
        set({ status: 'transcribing', error: null, speechPaused: false })

        try {
          const recording = await session.stop()
          if (operation !== activeOperation) return
          if (recording.blob.size > MAX_AUDIO_BYTES) {
            throw new Error('The recording is too large to transcribe. Keep requests under one minute.')
          }

          const audio = await services.encoder.encode(recording.blob)
          if (operation !== activeOperation) return
          const result = await services.stt.transcribe({
            requestId,
            audio,
            mimeType: 'audio/wav',
            durationMs: recording.durationMs,
          })
          if (operation !== activeOperation) return

          if (!result.ok) {
            if (result.code !== 'cancelled') fail(result.message)
            return
          }

          const transcript = result.transcript.trim()
          if (!transcript) {
            fail('No speech was detected. Try again and speak a little closer to the microphone.')
            return
          }

          if (get().settings.reviewTranscript) {
            set({
              transcript,
              status: 'reviewing',
              error: null,
              notice: null,
              lastAction: null,
            })
            return
          }

          set({ transcript, error: null, notice: null, status: 'planning', lastAction: null })
          await processTranscript(transcript, activeOperation)
        } catch (error) {
          if (operation === activeOperation) {
            fail(errorMessage(error, 'The request could not be completed. Please try again.'))
          }
        } finally {
          if (captureSession === session) captureSession = null
          if (transcriptionId === requestId) transcriptionId = null
        }
      },

      handleGlobalHold: (phase) => {
        const status = get().status
        if (phase === 'cancel') {
          if (status !== 'idle') get().cancel()
          return
        }
        if (phase === 'finish') {
          if (status === 'listening') void get().finishListening()
          return
        }
        if (status === 'transcribing' || status === 'planning' || status === 'executing') {
          set({ notice: 'Finish the current request before starting another one.' })
        } else if (status !== 'listening') {
          void get().startListening()
        }
      },

      handleResearchUpdate: (progress) => {
        set({ researchJob: progress })
        if (progress.status === 'awaiting_input') {
          const question = progress.question?.trim() || 'The research needs your input.'
          const options = (progress.options ?? []).filter(Boolean)
          const prompt = options.length
            ? `${question} Options: ${options.join(' or ')}.`
            : question
          const current = get()
          if (current.status === 'idle') {
            const activeOperation = ++operation
            services.tts.stop()
            set({ response: prompt, error: null, notice: null })
            void speakResponse(prompt, activeOperation)
          } else {
            set({ notice: `Research needs your input: ${question}` })
          }
          return
        }
        if (progress.status === 'running') {
          set({ notice: `Research: ${progress.detail}` })
          return
        }
        if (progress.status === 'completed') {
          const summary =
            progress.summary?.trim() || `Research on ${progress.topic} is complete.`
          const current = get()
          set({ notice: null })
          if (current.status === 'idle') {
            const activeOperation = ++operation
            services.tts.stop()
            set({ response: summary, error: null, notice: null })
            void speakResponse(summary, activeOperation)
          } else {
            set({
              notice: `Research finished: ${progress.topic}. Ask me to read the findings when ready.`,
            })
          }
          return
        }
        if (progress.status === 'cancelled') {
          set({ notice: 'Research cancelled.' })
          return
        }
        set({ notice: `Research failed: ${progress.error ?? progress.detail}` })
      },

      setHotkeyStatus: (hotkey) => set({ hotkey }),

      chooseClarification: async (candidate) => {
        const pending = get().pendingClarification
        if (!pending) return
        const selectedAction = clarificationAction(
          pending.actionType,
          candidate,
          pending.sendContext,
        )
        if (!selectedAction) {
          set({ pendingClarification: null })
          fail('That clarification is missing its message details.')
          return
        }
        const activeOperation = ++operation
        services.tts.stop()
        set({ pendingClarification: null, error: null, notice: null })
        const result = await runProposal(
          {
            action: selectedAction,
            summary: clarificationSummary(pending.actionType, candidate),
          },
          activeOperation,
        )
        if (!result) return
        set({ response: result.message })
        if (get().settings.speechEnabled) await speakResponse(result.message, activeOperation)
        else set({ status: 'idle' })
      },

      confirmAction: async () => {
        const pending = get().pendingConfirmation
        if (!pending) return
        const activeOperation = ++operation
        clearConfirmationTimer()
        services.tts.stop()
        set({
          pendingConfirmation: null,
          status: 'executing',
          lastAction: { ...pending.proposal, status: 'executing' },
          error: null,
          notice: null,
        })

        try {
          const result = await services.actions.confirm(pending.confirmationId)
          if (operation !== activeOperation) return
          if (!result.ok) {
            set({
              lastAction: { ...pending.proposal, status: 'failed', message: result.message },
            })
            fail(result.message)
            return
          }
          set({
            lastAction: { ...pending.proposal, status: 'completed', message: result.message },
            response: result.message,
            error: null,
            notice: null,
          })
          if (get().settings.speechEnabled) await speakResponse(result.message, activeOperation)
          else set({ status: 'idle' })
        } catch (error) {
          if (operation === activeOperation) {
            fail(errorMessage(error, 'The confirmed action could not be completed.'))
          }
        }
      },

      cancelConfirmation: async () => {
        const pending = get().pendingConfirmation
        if (!pending) return
        clearConfirmationTimer()
        set({ pendingConfirmation: null, error: null, notice: null })
        await services.actions.cancelConfirmation(pending.confirmationId).catch(() => false)

        const response = 'Canceled.'
        set({ response })
        if (get().settings.speechEnabled) {
          const activeOperation = ++operation
          services.tts.stop()
          await speakResponse(response, activeOperation)
        } else {
          set({ status: 'idle' })
        }
      },

      runTranscript: async (text?: string) => {
        const transcript = (text ?? get().transcript).trim()
        if (!transcript) {
          fail('There is no transcript to run.')
          return
        }
        const status = get().status
        if (status === 'listening' || status === 'transcribing') return

        const activeOperation = ++operation
        services.tts.stop()
        set({
          transcript,
          status: 'planning',
          error: null,
          notice: null,
          lastAction: null,
        })
        try {
          await processTranscript(transcript, activeOperation)
        } catch (error) {
          if (operation === activeOperation) {
            fail(errorMessage(error, 'The corrected request could not be completed.'))
          }
        }
      },

      beginTranscriptEdit: () => {
        const status = get().status
        if (
          status === 'listening' ||
          status === 'transcribing' ||
          status === 'executing' ||
          get().pendingConfirmation ||
          get().pendingClarification
        ) {
          return
        }
        ++operation
        captureSession?.cancel()
        captureSession = null
        services.tts.stop()
        set({
          status: 'reviewing',
          error: null,
          notice: null,
          lastAction: null,
        })
      },

      setTranscript: (text) => set({ transcript: text.slice(0, 10_000) }),

      cancel: () => {
        const previousStatus = get().status
        const pendingConfirmation = get().pendingConfirmation
        if (pendingConfirmation) {
          void services.actions
            .cancelConfirmation(pendingConfirmation.confirmationId)
            .catch(() => false)
        }
        clearConfirmationTimer()
        ++operation
        finishRequested = false
        captureSession?.cancel()
        captureSession = null
        if (transcriptionId) void services.stt.cancel(transcriptionId).catch(() => false)
        transcriptionId = null
        services.tts.stop()
        set({
          status: 'idle',
          lastAction: null,
          pendingClarification: null,
          pendingConfirmation: null,
          error: null,
          notice: previousStatus === 'idle' ? null : 'Request canceled.',
          speechPaused: false,
        })
      },

      stopSpeaking: () => {
        if (get().status !== 'speaking') return
        ++operation
        services.tts.stop()
        set({ status: 'idle', speechPaused: false, notice: null })
      },

      replaySpeaking: () => {
        const response = get().response
        if (!response) return
        const activeOperation = ++operation
        services.tts.stop()
        set({ error: null, notice: null })
        void speakResponse(response, activeOperation)
      },

      testVoice: () => {
        const activeOperation = ++operation
        services.tts.stop()
        set({
          error: null,
          notice: null,
          response: 'This is the Jarvis system voice.',
          speechPaused: false,
        })
        void speakResponse('This is the Jarvis system voice.', activeOperation)
      },

      toggleSpeechPause: () => {
        if (get().status !== 'speaking') return
        if (get().speechPaused) {
          services.tts.resume()
          set({ speechPaused: false })
        } else {
          services.tts.pause()
          set({ speechPaused: true })
        }
      },

      dismissError: () => {
        if (get().status === 'error') set({ status: 'idle', error: null })
      },

      setSettingsOpen: (open) => {
        const status = get().status
        if (
          open &&
          (status === 'listening' ||
            status === 'transcribing' ||
            status === 'planning' ||
            status === 'executing' ||
            status === 'speaking')
        ) {
          return
        }
        set({ settingsOpen: open, settingsError: null })
      },

      updateSettings: async (patch) => {
        set({ settingsSaving: true, settingsError: null })
        let result
        try {
          result = await services.settings.update(patch)
        } catch (error) {
          set({
            settingsSaving: false,
            settingsError: errorMessage(error, 'Settings could not be updated. Please try again.'),
          })
          return false
        }
        if (!result.ok) {
          set({ settingsSaving: false, settingsError: result.message, settings: result.settings })
          return false
        }

        set({ settingsSaving: false, settings: result.settings, settingsError: null })
        if (!result.settings.speechEnabled && get().status === 'speaking') get().stopSpeaking()
        return true
      },

      chooseDirectory: async () => {
        try {
          return await services.settings.chooseDirectory()
        } catch (error) {
          set({ settingsError: errorMessage(error, 'The folder picker could not be opened.') })
          return null
        }
      },

      saveApiKey: async (apiKey) => {
        set({ apiKeySaving: true, settingsError: null })
        try {
          const result = await services.credentials.setApiKey(apiKey)
          if (!result.ok) {
            set({ apiKeySaving: false, settingsError: result.message, apiKey: result.apiKey, provider: result.provider })
            return false
          }
          set({ apiKeySaving: false, apiKey: result.apiKey, provider: result.provider, settingsError: null })
          return true
        } catch (error) {
          set({
            apiKeySaving: false,
            settingsError: errorMessage(error, 'The API key could not be saved securely.'),
          })
          return false
        }
      },

      clearApiKey: async () => {
        set({ apiKeySaving: true, settingsError: null })
        try {
          const result = await services.credentials.clearApiKey()
          if (!result.ok) {
            set({ apiKeySaving: false, settingsError: result.message, apiKey: result.apiKey, provider: result.provider })
            return false
          }
          set({ apiKeySaving: false, apiKey: result.apiKey, provider: result.provider, settingsError: null })
          return true
        } catch (error) {
          set({
            apiKeySaving: false,
            settingsError: errorMessage(error, 'The API key could not be removed.'),
          })
          return false
        }
      },

      saveTavilyKey: async (apiKey) => {
        set({ tavilyKeySaving: true, settingsError: null })
        try {
          const result = await services.credentials.setTavilyKey(apiKey)
          if (!result.ok) {
            set({ tavilyKeySaving: false, settingsError: result.message, tavilyKey: result.tavilyKey })
            return false
          }
          set({ tavilyKeySaving: false, tavilyKey: result.tavilyKey, settingsError: null })
          return true
        } catch (error) {
          set({
            tavilyKeySaving: false,
            settingsError: errorMessage(error, 'The Tavily key could not be saved securely.'),
          })
          return false
        }
      },

      clearTavilyKey: async () => {
        set({ tavilyKeySaving: true, settingsError: null })
        try {
          const result = await services.credentials.clearTavilyKey()
          if (!result.ok) {
            set({ tavilyKeySaving: false, settingsError: result.message, tavilyKey: result.tavilyKey })
            return false
          }
          set({ tavilyKeySaving: false, tavilyKey: result.tavilyKey, settingsError: null })
          return true
        } catch (error) {
          set({
            tavilyKeySaving: false,
            settingsError: errorMessage(error, 'The Tavily key could not be removed.'),
          })
          return false
        }
      },
    }
  })
}

export type AssistantStore = ReturnType<typeof createAssistantStore>
