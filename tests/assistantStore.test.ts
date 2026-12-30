import { describe, expect, it, vi } from 'vitest'

import type { AppSettings, Bootstrap, SettingsPatch } from '../src/shared/contracts'
import {
  createAssistantStore,
  type AssistantServices,
} from '../src/renderer/src/assistantStore'
import type {
  ActionService,
  AgentService,
  AudioCaptureService,
  CaptureSession,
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
  startWithWindows: false,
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
  tavilyKey: {
    configured: false,
    secureStorageAvailable: true,
    model: 'Tavily Search',
    message: 'Optional. Without a key, web research uses DuckDuckGo.',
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
  const setTavilyKey = vi
    .fn<CredentialsService['setTavilyKey']>()
    .mockResolvedValue({ ok: true, tavilyKey: { ...BOOTSTRAP.tavilyKey, configured: true } })
  const clearTavilyKey = vi
    .fn<CredentialsService['clearTavilyKey']>()
    .mockResolvedValue({ ok: true, tavilyKey: BOOTSTRAP.tavilyKey })
  const execute = vi.fn<ActionService['execute']>().mockResolvedValue({
    ok: true,
    message: 'Opened example.com in your browser.',
  })
  const confirm = vi.fn<ActionService['confirm']>().mockResolvedValue({
    ok: true,
    message: 'Typed the text into Notepad.',
  })
  const cancelConfirmation = vi
    .fn<ActionService['cancelConfirmation']>()
    .mockResolvedValue(true)
  const agent = vi.fn<AgentService['respond']>().mockResolvedValue({
    kind: 'text',
    response: 'A conversational answer.',
    steps: [],
  })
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
    credentials: { setApiKey, clearApiKey, setTavilyKey, clearTavilyKey },
    actions: { execute, confirm, cancelConfirmation },
    agent: { respond: agent },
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
    execute,
    confirm,
    cancelConfirmation,
    agent,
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

  it('speaks the result of a completed agent action', async () => {
    const { store, agent, speak } = harness()
    const action = { type: 'open_url' as const, url: 'https://example.com/' }
    agent.mockResolvedValue({
      kind: 'text',
      response: 'Opened example.com in your browser.',
      steps: [
        {
          action,
          result: { ok: true, message: 'Opened example.com in your browser.' },
        },
      ],
    })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(agent).toHaveBeenCalledWith('Open VS Code')
    expect(store.getState().lastAction).toMatchObject({
      status: 'completed',
      summary: 'Open a web page',
    })
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith('Opened example.com in your browser.')
  })

  it('shows the latest step of a multi-step agent turn', async () => {
    const { store, agent, transcribe, speak } = harness()
    transcribe.mockResolvedValue({
      ok: true,
      transcript: 'Open example.com and then a terminal in AudioNarrator',
    })
    const first = { type: 'open_url' as const, url: 'https://example.com/' }
    const second = {
      type: 'open_terminal' as const,
      projectName: 'AudioNarrator',
      projectId: '8cc8e7c0-39c7-4ff5-920e-18957d36522d',
    }
    agent.mockResolvedValue({
      kind: 'text',
      response: 'Opened example.com in your browser. Opened a terminal in AudioNarrator.',
      steps: [
        { action: first, result: { ok: true, message: 'Opened example.com in your browser.' } },
        { action: second, result: { ok: true, message: 'Opened a terminal in AudioNarrator.' } },
      ],
    })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(agent).toHaveBeenCalledWith('Open example.com and then a terminal in AudioNarrator')
    expect(store.getState().lastAction).toMatchObject({
      status: 'completed',
      summary: 'Open a terminal in AudioNarrator',
    })
    expect(store.getState().response).toBe(
      'Opened example.com in your browser. Opened a terminal in AudioNarrator.',
    )
    expect(speak).toHaveBeenCalledWith(
      'Opened example.com in your browser. Opened a terminal in AudioNarrator.',
    )
  })

  it('holds a transcript for review and runs the corrected text', async () => {
    const { store, agent, transcribe, speak } = harness()
    store.setState({ settings: { ...DEFAULT_SETTINGS, reviewTranscript: true } })
    transcribe.mockResolvedValue({ ok: true, transcript: 'Open notepad' })
    agent.mockResolvedValue({
      kind: 'text',
      response: 'Opened example.com in your browser.',
      steps: [
        {
          action: { type: 'open_url', url: 'https://example.com/' },
          result: { ok: true, message: 'Opened example.com in your browser.' },
        },
      ],
    })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().status).toBe('reviewing')
    expect(store.getState().transcript).toBe('Open notepad')
    expect(agent).not.toHaveBeenCalled()

    store.getState().setTranscript('Open example dot com')
    await store.getState().runTranscript()

    expect(agent).toHaveBeenCalledWith('Open example dot com')
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith('Opened example.com in your browser.')
  })

  it('can reopen the transcript for editing and retry it', async () => {
    const { store, agent, transcribe, speak } = harness()
    transcribe.mockResolvedValue({ ok: true, transcript: 'Open notepad' })
    agent.mockResolvedValue({
      kind: 'text',
      response: 'Opened example.com in your browser.',
      steps: [],
    })

    await store.getState().startListening()
    await store.getState().finishListening()
    expect(store.getState().status).toBe('idle')

    store.getState().beginTranscriptEdit()
    expect(store.getState().status).toBe('reviewing')
    store.getState().setTranscript('Open example dot com')
    await store.getState().runTranscript()

    expect(agent).toHaveBeenLastCalledWith('Open example dot com')
    expect(store.getState().response).toBe('Opened example.com in your browser.')
    expect(speak).toHaveBeenLastCalledWith('Opened example.com in your browser.')
  })

  it('waits for confirmation before executing a text handoff', async () => {
    const { store, agent, confirm, transcribe, execute, speak } = harness()
    const confirmationId = '3ca2d6ad-8b21-4eef-a7c2-00ea3f5bb3a9'
    const proposal = {
      action: { type: 'type_text' as const, text: 'hello world' },
      summary: 'Type text into the active app',
    }
    agent.mockResolvedValue({
      kind: 'confirmation',
      response: 'I’ll type “hello world” into Untitled - Notepad. Say approve or cancel.',
      confirmationId,
      proposal,
      expiresAt: Date.now() + 60_000,
      target: { title: 'Untitled - Notepad', processName: 'notepad' },
      steps: [],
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

  it('shows a failed step without speaking a false success', async () => {
    const { store, agent, speak } = harness()
    const action = { type: 'open_url' as const, url: 'https://example.com/' }
    agent.mockResolvedValue({
      kind: 'text',
      response: 'That web address is invalid or unsafe.',
      steps: [
        { action, result: { ok: false, message: 'That web address is invalid or unsafe.' } },
      ],
    })

    await store.getState().startListening()
    await store.getState().finishListening()

    expect(store.getState().lastAction?.status).toBe('failed')
    expect(store.getState().response).toBe('That web address is invalid or unsafe.')
    expect(speak).not.toHaveBeenCalledWith('Opened example.com in your browser.')
    expect(speak).toHaveBeenCalledWith('That web address is invalid or unsafe.')
  })

  it('asks for clarification and executes an ordinal follow-up choice', async () => {
    const { store, agent, execute, transcribe, speak } = harness()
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
    agent.mockResolvedValue({
      kind: 'clarification',
      response: 'Which folder did you mean?',
      actionType: 'open_project',
      candidates: [firstCandidate, secondCandidate],
      steps: [],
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

    expect(agent).toHaveBeenCalledTimes(1)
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

describe('background research job updates', () => {
  const baseJob = {
    id: 'job-1',
    topic: 'Lagos weather research',
    stage: 'searching' as const,
    detail: 'Searched 1/3 queries',
    queries: ['q1'],
    queriesDone: 1,
    pagesRead: 0,
    sourcesFound: 2,
    startedAt: 1,
    updatedAt: 2,
  }

  it('shows research progress in the notice area', () => {
    const { store } = harness()

    store.getState().handleResearchUpdate({ ...baseJob, status: 'running' })

    expect(store.getState().notice).toBe('Research: Searched 1/3 queries')
    expect(store.getState().researchJob).toMatchObject({ status: 'running' })
  })

  it('speaks a research question with options when waiting for human input', async () => {
    const { store, speak } = harness()

    store.getState().handleResearchUpdate({
      ...baseJob,
      status: 'awaiting_input',
      stage: 'awaiting_input',
      detail: 'Waiting for your answer',
      question: 'Evidence is thin on X. Broaden to include Y?',
      options: ['Broaden', 'Keep scope'],
    })

    await vi.waitFor(() =>
      expect(speak).toHaveBeenCalledWith(
        'Evidence is thin on X. Broaden to include Y? Options: Broaden or Keep scope.',
      ),
    )
    expect(store.getState().response).toContain('Broaden to include Y?')
    expect(store.getState().researchJob?.status).toBe('awaiting_input')
  })

  it('speaks the summary when a job finishes while idle', async () => {
    const { store, speak } = harness()

    store.getState().handleResearchUpdate({
      ...baseJob,
      status: 'completed',
      stage: 'done',
      detail: 'Research complete',
      summary: 'Lagos will be warm and cloudy today.',
      reportPath: 'C:\\reports\\research.md',
    })

    await vi.waitFor(() =>
      expect(speak).toHaveBeenCalledWith('Lagos will be warm and cloudy today.'),
    )
    expect(store.getState().response).toBe('Lagos will be warm and cloudy today.')
    expect(store.getState().researchJob?.status).toBe('completed')
  })

  it('does not interrupt an active request and leaves a notice instead', () => {
    const { store, speak } = harness()
    store.setState({ status: 'executing' })

    store.getState().handleResearchUpdate({
      ...baseJob,
      status: 'completed',
      stage: 'done',
      detail: 'Research complete',
      summary: 'Lagos will be warm and cloudy today.',
    })

    expect(speak).not.toHaveBeenCalled()
    expect(store.getState().notice).toContain('Research finished')
  })
})
