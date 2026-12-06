import { describe, expect, it, vi } from 'vitest'

import type { AppSettings, Bootstrap, SettingsPatch } from '../src/shared/contracts'
import {
  createAssistantStore,
  type AssistantServices,
} from '../src/renderer/src/assistantStore'
import type {
  ActionService,
  AudioCaptureService,
  CaptureSession,
  ConversationService,
  CredentialsService,
  RecordedAudio,
  SettingsService,
  SpeechToTextService,
  TextToSpeechService,
} from '../src/renderer/src/services/types'

const REQUEST_ID = '6d28f90f-37b1-4f3b-a767-f49f79195c72'
const DEFAULT_SETTINGS: AppSettings = {
  speechEnabled: true,
  reviewTranscript: false,
  vocabulary: [],
  projects: [],
  workspaceRoots: [],
  onboardingComplete: true,
}
const BOOTSTRAP: Bootstrap = {
  settings: DEFAULT_SETTINGS,
  provider: {
    id: 'windows-system',
    label: 'Windows system speech',
    model: 'Microsoft Speech Recognizer (en-US)',
    configured: true,
  },
  hotkey: { label: 'Hold Ctrl', registered: true },
  apiKey: {
    configured: false,
    secureStorageAvailable: true,
    model: 'gpt-transcribe',
    message: 'Optional. Without a key, Jarvis uses Windows speech.',
  },
}
const CLOUD_PROVIDER = {
  id: 'openai',
  label: 'OpenAI transcription',
  model: 'gpt-transcribe',
  configured: true,
}
const RECORDING: RecordedAudio = {
  blob: new Blob(['recorded audio'], { type: 'audio/webm' }),
  mimeType: 'audio/webm',
  durationMs: 1200,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function harness() {
  const stop = vi.fn<CaptureSession['stop']>().mockResolvedValue(RECORDING)
  const cancelCapture = vi.fn<CaptureSession['cancel']>()
  const session: CaptureSession = { stop, cancel: cancelCapture }
  const startCapture = vi.fn<AudioCaptureService['start']>().mockResolvedValue(session)
  const transcribe = vi.fn<SpeechToTextService['transcribe']>().mockResolvedValue({
    ok: true,
    transcript: 'Open VS Code',
  })
  const cancelTranscription = vi.fn<SpeechToTextService['cancel']>().mockResolvedValue(true)
  const speak = vi.fn<TextToSpeechService['speak']>().mockResolvedValue(undefined)
  const stopSpeech = vi.fn<TextToSpeechService['stop']>()
  const updateSettings = vi.fn<SettingsService['update']>().mockImplementation(
    async (patch: SettingsPatch) => ({
      ok: true,
      settings: { ...DEFAULT_SETTINGS, ...patch },
    }),
  )
  const setApiKey = vi.fn<CredentialsService['setApiKey']>().mockResolvedValue({
    ok: true,
    apiKey: { ...BOOTSTRAP.apiKey, configured: true },
    provider: CLOUD_PROVIDER,
  })
  const clearApiKey = vi.fn<CredentialsService['clearApiKey']>().mockResolvedValue({
    ok: true,
    apiKey: BOOTSTRAP.apiKey,
    provider: BOOTSTRAP.provider,
  })
  const plan = vi.fn<ActionService['plan']>().mockResolvedValue({ kind: 'none' })
  const execute = vi.fn<ActionService['execute']>().mockResolvedValue({
    ok: true,
    message: 'Opened example.com in your browser.',
  })
  const followUp = vi.fn<ActionService['followUp']>().mockResolvedValue(null)
  const confirm = vi.fn<ActionService['confirm']>().mockResolvedValue({
    ok: true,
    message: 'Typed the text into Notepad.',
  })
  const cancelConfirmation = vi
    .fn<ActionService['cancelConfirmation']>()
    .mockResolvedValue(true)
  const conversation = vi
    .fn<ConversationService['respond']>()
    .mockResolvedValue({ ok: true, text: 'A conversational answer.' })
  const services: AssistantServices = {
    capture: { start: startCapture },
    encoder: { encode: vi.fn().mockResolvedValue(new Uint8Array(48)) },
    stt: { transcribe, cancel: cancelTranscription },
    tts: {
      speak,
      stop: stopSpeech,
      pause: vi.fn(),
      resume: vi.fn(),
    },
    settings: {
      load: vi.fn().mockResolvedValue(BOOTSTRAP),
      update: updateSettings,
      chooseDirectory: vi.fn().mockResolvedValue(null),
    },
    credentials: { setApiKey, clearApiKey },
    actions: { plan, execute, followUp, confirm, cancelConfirmation },
    conversation: { respond: conversation },
    createRequestId: () => REQUEST_ID,
  }
  const store = createAssistantStore(services)

  return {
    store,
    services,
    session,
    startCapture,
    stop,
    cancelCapture,
    transcribe,
    cancelTranscription,
    speak,
    stopSpeech,
    updateSettings,
    setApiKey,
    clearApiKey,
    plan,
    execute,
    followUp,
    confirm,
    cancelConfirmation,
    conversation,
  }
}

describe('assistant request lifecycle', () => {
  it('captures, transcribes, displays and speaks a complete request', async () => {
    const { store, startCapture, stop, transcribe, speak } = harness()

    await store.getState().startListening()
    expect(store.getState().status).toBe('listening')
    await store.getState().finishListening()

    expect(startCapture).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
    expect(transcribe).toHaveBeenCalledWith(expect.objectContaining({ requestId: REQUEST_ID }))
    expect(store.getState().transcript).toBe('Open VS Code')
    expect(store.getState().response).toBe('A conversational answer.')
    expect(speak).toHaveBeenCalledWith('A conversational answer.')
    expect(store.getState().status).toBe('idle')
    expect(store.getState().error).toBeNull()
  })

  it('stops speech immediately and ignores the eventual utterance completion', async () => {
    const { store, speak, stopSpeech } = harness()
    const utterance = deferred<void>()
    speak.mockReturnValue(utterance.promise)

    await store.getState().startListening()
    const completion = store.getState().finishListening()
    await vi.waitFor(() => expect(store.getState().status).toBe('speaking'))

    store.getState().stopSpeaking()
    expect(store.getState().status).toBe('idle')
    expect(stopSpeech).toHaveBeenCalled()

    utterance.resolve()
    await completion
    expect(store.getState().status).toBe('idle')
    expect(store.getState().error).toBeNull()
  })

  it('cancels an in-flight transcription and ignores its stale result', async () => {
    const { store, transcribe, cancelTranscription } = harness()
    const response = deferred<Awaited<ReturnType<SpeechToTextService['transcribe']>>>()
    transcribe.mockReturnValue(response.promise)

    await store.getState().startListening()
    const completion = store.getState().finishListening()
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())

    store.getState().cancel()
    expect(cancelTranscription).toHaveBeenCalledWith(REQUEST_ID)
    expect(store.getState().status).toBe('idle')

    response.resolve({ ok: true, transcript: 'stale words' })
    await completion
    expect(store.getState().transcript).toBe('')
    expect(store.getState().response).toBe('')
    expect(store.getState().notice).toBe('Request canceled.')
  })

  it('cancels a microphone session that resolves after the request was canceled', async () => {
    const { store, startCapture, session, cancelCapture, transcribe } = harness()
    const capture = deferred<CaptureSession>()
    startCapture.mockReturnValue(capture.promise)

    const starting = store.getState().startListening()
    store.getState().cancel()
    capture.resolve(session)
    await starting

    expect(cancelCapture).toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
    expect(store.getState().status).toBe('idle')
  })

  it('cancels and releases the retained session while recorder stop is pending', async () => {
    const { store, stop, cancelCapture, transcribe } = harness()
    const recording = deferred<RecordedAudio>()
    stop.mockReturnValue(recording.promise)

    await store.getState().startListening()
    const completion = store.getState().finishListening()
    await vi.waitFor(() => expect(stop).toHaveBeenCalled())

    store.getState().cancel()
    expect(cancelCapture).toHaveBeenCalled()
    recording.reject(new Error('Recording canceled.'))
    await completion

    expect(store.getState().status).toBe('idle')
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('keeps settings from hiding an active microphone request', async () => {
    const { store } = harness()
    store.getState().setSettingsOpen(true)
    expect(store.getState().settingsOpen).toBe(true)

    await store.getState().startListening()
    expect(store.getState().settingsOpen).toBe(false)
    store.getState().setSettingsOpen(true)
    expect(store.getState().settingsOpen).toBe(false)

    store.getState().cancel()
  })

  it('shows an actionable provider failure without claiming success', async () => {
    const { store, transcribe, speak } = harness()
    transcribe.mockResolvedValue({ ok: false, code: 'unavailable', message: 'Check Windows speech settings.' })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().status).toBe('error')
    expect(store.getState().error).toBe('Check Windows speech settings.')
    expect(store.getState().response).toBe('')
    expect(speak).toHaveBeenCalledWith(
      "I couldn't complete that. Check Windows speech settings.",
    )
  })

  it('keeps the response visible without speaking when speech is disabled', async () => {
    const { store, services, speak } = harness()
    services.settings.load = vi.fn().mockResolvedValue({
      ...BOOTSTRAP,
      settings: { ...DEFAULT_SETTINGS, speechEnabled: false },
    })
    await store.getState().bootstrap()

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().status).toBe('idle')
    expect(store.getState().response).toBe('A conversational answer.')
    expect(speak).not.toHaveBeenCalled()
  })

  it('switches to OpenAI when a key is saved and back to Windows when removed', async () => {
    const { store, setApiKey, clearApiKey, services } = harness()
    services.settings.load = vi.fn().mockResolvedValue(BOOTSTRAP)
    await store.getState().bootstrap()
    expect(store.getState().provider?.id).toBe('windows-system')

    expect(await store.getState().saveApiKey('sk-test-key-long-enough')).toBe(true)
    expect(setApiKey).toHaveBeenCalledWith('sk-test-key-long-enough')
    expect(store.getState().provider?.id).toBe('openai')

    expect(await store.getState().clearApiKey()).toBe(true)
    expect(clearApiKey).toHaveBeenCalled()
    expect(store.getState().provider?.id).toBe('windows-system')
  })

  it('executes an approved URL action and speaks its result', async () => {
    const { store, plan, execute, speak } = harness()
    const proposal = {
      action: { type: 'open_url' as const, url: 'https://example.com/' },
      summary: 'Open example.com in your browser',
    }
    plan.mockResolvedValue({ kind: 'action', proposal })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(plan).toHaveBeenCalledWith('Open VS Code')
    expect(execute).toHaveBeenCalledWith(proposal.action)
    expect(store.getState().lastAction).toMatchObject({ status: 'completed', summary: proposal.summary })
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith('Opened example.com in your browser.')
  })

  it('runs a bounded follow-up chain and combines its results', async () => {
    const { store, plan, execute, followUp, transcribe, speak } = harness()
    transcribe.mockResolvedValue({
      ok: true,
      transcript: 'Open example.com and then a terminal in AudioNarrator',
    })
    const first = {
      action: { type: 'open_url' as const, url: 'https://example.com/' },
      summary: 'Open example.com in your browser',
    }
    const second = {
      action: {
        type: 'open_terminal' as const,
        projectName: 'AudioNarrator',
        projectId: '3ca2d6ad-8b21-4eef-a7c2-00ea3f5bb3a9',
      },
      summary: 'Open a terminal in AudioNarrator',
    }
    plan.mockResolvedValue({ kind: 'action', proposal: first })
    followUp.mockResolvedValueOnce(second).mockResolvedValue(null)
    execute
      .mockResolvedValueOnce({ ok: true, message: 'Opened example.com in your browser.' })
      .mockResolvedValueOnce({ ok: true, message: 'Opened a terminal in AudioNarrator.' })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(execute).toHaveBeenCalledTimes(2)
    expect(followUp).toHaveBeenNthCalledWith(
      1,
      'Open example.com and then a terminal in AudioNarrator',
      [
        {
          action: first.action,
          result: { ok: true, message: 'Opened example.com in your browser.' },
        },
      ],
    )
    expect(followUp).toHaveBeenNthCalledWith(
      2,
      'Open example.com and then a terminal in AudioNarrator',
      [
        {
          action: first.action,
          result: { ok: true, message: 'Opened example.com in your browser.' },
        },
        {
          action: second.action,
          result: { ok: true, message: 'Opened a terminal in AudioNarrator.' },
        },
      ],
    )
    expect(store.getState().response).toBe(
      'Opened example.com in your browser. Opened a terminal in AudioNarrator.',
    )
    expect(speak).toHaveBeenCalledWith(
      'Opened example.com in your browser. Opened a terminal in AudioNarrator.',
    )
  })

  it('holds a transcript for review and runs the corrected text', async () => {
    const { store, plan, execute, transcribe, speak } = harness()
    store.setState({ settings: { ...DEFAULT_SETTINGS, reviewTranscript: true } })
    transcribe.mockResolvedValue({ ok: true, transcript: 'Open notepad' })
    plan.mockResolvedValue({
      kind: 'action',
      proposal: {
        action: { type: 'open_url', url: 'https://example.com/' },
        summary: 'Open example.com in your browser',
      },
    })
    execute.mockResolvedValue({ ok: true, message: 'Opened example.com in your browser.' })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().status).toBe('reviewing')
    expect(store.getState().transcript).toBe('Open notepad')
    expect(plan).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()

    store.getState().setTranscript('Open example dot com')
    await store.getState().runTranscript()

    expect(plan).toHaveBeenCalledWith('Open example dot com')
    expect(execute).toHaveBeenCalledWith({
      type: 'open_url',
      url: 'https://example.com/',
    })
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith('Opened example.com in your browser.')
  })

  it('can reopen the transcript for editing and retry it', async () => {
    const { store, plan, execute, transcribe, speak } = harness()
    transcribe.mockResolvedValue({ ok: true, transcript: 'Open notepad' })
    plan.mockResolvedValue({
      kind: 'action',
      proposal: {
        action: { type: 'open_url', url: 'https://example.com/' },
        summary: 'Open example.com in your browser',
      },
    })
    execute.mockResolvedValue({ ok: true, message: 'Opened example.com in your browser.' })

    await store.getState().startListening()
    await store.getState().finishListening()
    expect(store.getState().status).toBe('idle')

    store.getState().beginTranscriptEdit()
    expect(store.getState().status).toBe('reviewing')
    store.getState().setTranscript('Open example dot com')
    await store.getState().runTranscript()

    expect(plan).toHaveBeenLastCalledWith('Open example dot com')
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenLastCalledWith('Opened example.com in your browser.')
  })

  it('waits for confirmation before executing a text handoff', async () => {
    const { store, plan, confirm, transcribe, execute, speak } = harness()
    const confirmationId = '3ca2d6ad-8b21-4eef-a7c2-00ea3f5bb3a9'
    const proposal = {
      action: { type: 'type_text' as const, text: 'hello world' },
      summary: 'Type text into the active app',
    }
    plan.mockResolvedValue({
      kind: 'confirmation',
      confirmationId,
      proposal,
      message: 'I’ll type “hello world” into Untitled - Notepad. Say approve or cancel.',
      expiresAt: Date.now() + 60_000,
      target: { title: 'Untitled - Notepad', processName: 'notepad' },
    })
    transcribe.mockResolvedValue({ ok: true, transcript: 'Type this: hello world' })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().pendingConfirmation).toMatchObject({
      confirmationId,
      proposal,
      target: { title: 'Untitled - Notepad' },
    })
    expect(confirm).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(speak).toHaveBeenCalledWith(
      'I’ll type “hello world” into Untitled - Notepad. Say approve or cancel.',
    )

    transcribe.mockResolvedValue({ ok: true, transcript: 'approve' })
    await store.getState().startListening()
    await store.getState().finishListening()

    expect(confirm).toHaveBeenCalledWith(confirmationId)
    expect(store.getState().pendingConfirmation).toBeNull()
    expect(store.getState().response).toBe('Typed the text into Notepad.')
    expect(speak).toHaveBeenLastCalledWith('Typed the text into Notepad.')
  })

  it('shows a failed action without speaking a false success', async () => {
    const { store, plan, execute, speak } = harness()
    const proposal = {
      action: { type: 'open_url' as const, url: 'https://example.com/' },
      summary: 'Open example.com in your browser',
    }
    plan.mockResolvedValue({ kind: 'action', proposal })
    execute.mockResolvedValue({ ok: false, message: 'That web address is invalid or unsafe.' })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().status).toBe('error')
    expect(store.getState().lastAction?.status).toBe('failed')
    expect(store.getState().error).toBe('That web address is invalid or unsafe.')
    expect(speak).not.toHaveBeenCalledWith('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith(
      "I couldn't complete that. That web address is invalid or unsafe.",
    )
  })

  it('asks for clarification and executes an ordinal follow-up choice', async () => {
    const { store, plan, execute, transcribe, speak } = harness()
    const firstCandidate = {
      id: '3ca2d6ad-8b21-4eef-a7c2-00ea3f5bb3a9',
      name: 'text-to-audio',
      detail: 'C:\\dev\\text-to-audio',
    }
    const secondCandidate = {
      id: '8cc8e7c0-39c7-4ff5-920e-18957d36522d',
      name: 'text-to-audio-old',
      detail: 'C:\\archive\\text-to-audio-old',
    }
    plan.mockResolvedValue({
      kind: 'clarification',
      message: 'Which folder did you mean?',
      actionType: 'open_project',
      candidates: [firstCandidate, secondCandidate],
    })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().pendingClarification?.candidates).toHaveLength(2)
    expect(store.getState().response).toBe('Which folder did you mean?')
    expect(execute).not.toHaveBeenCalled()

    transcribe.mockResolvedValue({ ok: true, transcript: 'the second one' })
    execute.mockResolvedValue({ ok: true, message: 'Opened text-to-audio-old in VS Code.' })
    await store.getState().startListening()
    await store.getState().finishListening()

    expect(plan).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({
      type: 'open_project',
      projectName: 'text-to-audio-old',
      projectId: secondCandidate.id,
    })
    expect(store.getState().pendingClarification).toBeNull()
    expect(store.getState().response).toBe('Opened text-to-audio-old in VS Code.')
    expect(speak).toHaveBeenLastCalledWith('Opened text-to-audio-old in VS Code.')
  })

  it('builds the correct app action from a clarification click', async () => {
    const { store, execute } = harness()
    const candidate = {
      id: 'chrome',
      name: 'Chrome',
      detail: 'GitHub - Google Chrome',
    }
    store.setState({
      pendingClarification: {
        message: 'Which app?',
        actionType: 'focus_app',
        candidates: [candidate],
      },
    })
    execute.mockResolvedValue({ ok: true, message: 'Focused Chrome.' })

    await store.getState().chooseClarification(candidate)

    expect(execute).toHaveBeenCalledWith({
      type: 'focus_app',
      appName: 'Chrome',
      appId: 'chrome',
    })
    expect(store.getState().pendingClarification).toBeNull()
    expect(store.getState().response).toBe('Focused Chrome.')
  })

  it('builds an open-path action from a file clarification choice', async () => {
    const { store, execute } = harness()
    const candidate = {
      id: 'C:\\Docs\\budget.pdf',
      name: 'budget.pdf',
      detail: 'C:\\Docs\\budget.pdf',
    }
    store.setState({
      pendingClarification: {
        message: 'Which file?',
        actionType: 'open_path',
        candidates: [candidate],
      },
    })
    execute.mockResolvedValue({ ok: true, message: 'Opened budget.pdf.' })

    await store.getState().chooseClarification(candidate)

    expect(execute).toHaveBeenCalledWith({
      type: 'open_path',
      path: 'C:\\Docs\\budget.pdf',
    })
    expect(store.getState().response).toBe('Opened budget.pdf.')
  })

  it('builds a Telegram send action from a contact clarification choice', async () => {
    const { store, execute } = harness()
    const candidate = { id: 'Alex One', name: 'Alex One', detail: 'Telegram contact' }
    store.setState({
      pendingClarification: {
        message: 'Which Alex?',
        actionType: 'send_message',
        candidates: [candidate],
        sendContext: {
          platform: 'telegram',
          alias: 'Alex',
          message: 'Hello there.',
        },
      },
    })
    execute.mockResolvedValue({ ok: true, message: 'Message sent to Alex One on Telegram.' })

    await store.getState().chooseClarification(candidate)

    expect(execute).toHaveBeenCalledWith({
      type: 'send_message',
      platform: 'telegram',
      recipient: 'Alex One',
      alias: 'Alex',
      message: 'Hello there.',
    })
    expect(store.getState().response).toBe('Message sent to Alex One on Telegram.')
  })

  it('starts and finishes a request from the global hold control', async () => {
    const { store, transcribe } = harness()

    store.getState().handleGlobalHold('start')
    await vi.waitFor(() => expect(store.getState().status).toBe('listening'))
    store.getState().handleGlobalHold('finish')
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    await vi.waitFor(() => expect(store.getState().status).toBe('idle'))

    expect(store.getState().transcript).toBe('Open VS Code')
  })

  it('handles microphone startup failures visibly', async () => {
    const { store, startCapture } = harness()
    startCapture.mockRejectedValue(new Error('Microphone access was denied.'))

    await store.getState().startListening()

    expect(store.getState().status).toBe('error')
    expect(store.getState().error).toBe('Microphone access was denied.')
  })
})
