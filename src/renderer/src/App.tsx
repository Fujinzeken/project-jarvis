import { useEffect, useState, type ReactNode } from 'react'

import { editorLabels, type EditorId, type ProjectConfig } from '../../shared/projects'
import { assistantStore, useAssistantStore } from './store'

const STATUS_COPY = {
  idle: { label: 'Ready', detail: 'Hold Ctrl and speak.' },
  listening: { label: 'Listening', detail: 'Release Ctrl when you’re done.' },
  transcribing: { label: 'Transcribing', detail: 'Turning your voice into text…' },
  reviewing: { label: 'Review transcript', detail: 'Correct the text, then press Run.' },
  planning: { label: 'Planning', detail: 'Understanding what you asked for.' },
  executing: { label: 'Executing', detail: 'Carrying out the approved action.' },
  speaking: { label: 'Speaking', detail: 'Reading the response aloud.' },
  error: { label: 'Needs attention', detail: 'Something interrupted the request.' },
} as const

function Icon({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height={size}
      viewBox="0 0 24 24"
      width={size}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {children}
    </svg>
  )
}

const MicIcon = () => (
  <Icon size={22}>
    <rect height="11" rx="4" width="6" x="9" y="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />
  </Icon>
)

const SettingsIcon = () => (
  <Icon>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </Icon>
)

function Waveform() {
  return (
    <div className="waveform" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5, 6].map((bar) => (
        <span key={bar} style={{ animationDelay: `${bar * 90}ms` }} />
      ))}
    </div>
  )
}

function SettingsPanel() {
  const settings = useAssistantStore((state) => state.settings)
  const provider = useAssistantStore((state) => state.provider)
  const hotkey = useAssistantStore((state) => state.hotkey)
  const apiKey = useAssistantStore((state) => state.apiKey)
  const apiKeySaving = useAssistantStore((state) => state.apiKeySaving)
  const tavilyKey = useAssistantStore((state) => state.tavilyKey)
  const tavilyKeySaving = useAssistantStore((state) => state.tavilyKeySaving)
  const saving = useAssistantStore((state) => state.settingsSaving)
  const error = useAssistantStore((state) => state.settingsError)
  const setOpen = useAssistantStore((state) => state.setSettingsOpen)
  const update = useAssistantStore((state) => state.updateSettings)
  const saveApiKey = useAssistantStore((state) => state.saveApiKey)
  const clearApiKey = useAssistantStore((state) => state.clearApiKey)
  const saveTavilyKey = useAssistantStore((state) => state.saveTavilyKey)
  const clearTavilyKey = useAssistantStore((state) => state.clearTavilyKey)
  const testVoice = useAssistantStore((state) => state.testVoice)
  const chooseDirectory = useAssistantStore((state) => state.chooseDirectory)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [tavilyKeyDraft, setTavilyKeyDraft] = useState('')
  const [projectName, setProjectName] = useState('')
  const [projectPath, setProjectPath] = useState('')
  const [projectEditor, setProjectEditor] = useState<EditorId>('vscode')
  const [vocabularyDraft, setVocabularyDraft] = useState('')

  const applyApiKey = async () => {
    if (await saveApiKey(apiKeyDraft.trim())) setApiKeyDraft('')
  }

  const applyTavilyKey = async () => {
    if (await saveTavilyKey(tavilyKeyDraft.trim())) setTavilyKeyDraft('')
  }

  const browseProject = async () => {
    const selected = await chooseDirectory()
    if (selected) setProjectPath(selected)
  }

  const addWorkspaceRoot = async () => {
    const selected = await chooseDirectory()
    if (selected) await update({ workspaceRoots: [...settings.workspaceRoots, selected] })
  }

  const removeWorkspaceRoot = async (root: string) => {
    await update({ workspaceRoots: settings.workspaceRoots.filter((entry) => entry !== root) })
  }

  const addProject = async () => {
    const project: ProjectConfig = {
      id: crypto.randomUUID(),
      name: projectName.trim(),
      path: projectPath.trim(),
      editor: projectEditor,
    }
    if (await update({ projects: [...settings.projects, project] })) {
      setProjectName('')
      setProjectPath('')
      setProjectEditor('vscode')
    }
  }

  const removeProject = async (projectId: string) => {
    await update({ projects: settings.projects.filter((project) => project.id !== projectId) })
  }

  const addVocabulary = async () => {
    const term = vocabularyDraft.trim()
    if (!term) return
    if (settings.vocabulary.some((entry) => entry.toLowerCase() === term.toLowerCase())) {
      setVocabularyDraft('')
      return
    }
    if (settings.vocabulary.length >= 100) return
    if (await update({ vocabulary: [...settings.vocabulary, term] })) {
      setVocabularyDraft('')
    }
  }

  const removeVocabulary = async (term: string) => {
    await update({ vocabulary: settings.vocabulary.filter((entry) => entry !== term) })
  }

  return (
    <section className="settings-panel" aria-label="Settings" role="dialog" aria-modal="true">
      <div className="settings-header">
        <div>
          <span className="eyebrow">PREFERENCES</span>
          <h2>Settings</h2>
        </div>
        <button className="icon-button" onClick={() => setOpen(false)} aria-label="Close settings">
          <Icon><path d="m6 6 12 12M18 6 6 18" /></Icon>
        </button>
      </div>

      <div className="settings-body">
        {error && <div className="inline-error" role="alert">{error}</div>}

        <div className="setting-block">
          <label>Workspace roots</label>
          <p>Jarvis finds project folders by name under these approved roots. You do not need to add every project.</p>

          {settings.workspaceRoots.length > 0 && (
            <div className="project-list">
              {settings.workspaceRoots.map((root) => (
                <div className="project-item" key={root}>
                  <div className="project-item-main">
                    <code>{root}</code>
                  </div>
                  <button
                    className="text-button"
                    disabled={saving}
                    onClick={() => void removeWorkspaceRoot(root)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <button className="small-button root-add-button" disabled={saving} onClick={() => void addWorkspaceRoot()}>
            Add workspace root
          </button>
        </div>

        <div className="setting-block">
          <label>Pinned projects (optional)</label>
          <p>Use these to give a project a custom alias or choose an editor other than VS Code. Discovered folders use VS Code.</p>

          {settings.projects.length > 0 && (
            <div className="project-list">
              {settings.projects.map((project) => (
                <div className="project-item" key={project.id}>
                  <div className="project-item-main">
                    <strong>{project.name}</strong>
                    <span>{editorLabels[project.editor]}</span>
                    <code>{project.path}</code>
                  </div>
                  <button
                    className="text-button"
                    disabled={saving}
                    onClick={() => void removeProject(project.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="project-form">
            <input
              aria-label="Project name"
              placeholder="Project name"
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              maxLength={60}
            />
            <div className="project-path-row">
              <input
                aria-label="Project folder"
                placeholder="C:\path\to\project"
                value={projectPath}
                onChange={(event) => setProjectPath(event.target.value)}
                maxLength={500}
              />
              <button className="small-button" disabled={saving} onClick={() => void browseProject()}>
                Browse
              </button>
            </div>
            <div className="project-path-row">
              <select
                aria-label="Editor"
                value={projectEditor}
                onChange={(event) => setProjectEditor(event.target.value as EditorId)}
              >
                <option value="vscode">VS Code</option>
                <option value="cursor">Cursor</option>
                <option value="windsurf">Windsurf</option>
              </select>
              <button
                className="small-button"
                disabled={saving || !projectName.trim() || !projectPath.trim()}
                onClick={() => void addProject()}
              >
                Add project
              </button>
            </div>
          </div>
        </div>

        <div className="setting-block">
          <label>Global voice control</label>
          <div className="hotkey-display">
            <kbd>{hotkey?.label ?? 'Hold Ctrl'}</kbd>
            <span className={`status-dot ${hotkey?.registered ? 'ready' : 'warning'}`} />
          </div>
          <p>Hold either Ctrl key for 350 ms and speak. Release to transcribe. Normal Ctrl shortcuts are left alone.</p>
          {hotkey && !hotkey.registered && <span className="field-help">{hotkey.message}</span>}
        </div>

        <div className="setting-block">
          <label htmlFor="api-key">OpenAI API key</label>
          <p>Optional. Used for higher-accuracy transcription and natural-language action planning. Without a key, Windows speech and local URL parsing are used.</p>
          {apiKey?.configured ? (
            <div className="api-key-active">
              <span><span className="status-dot ready" /> Key saved securely</span>
              <button
                className="text-button"
                disabled={apiKeySaving}
                onClick={() => void clearApiKey()}
              >
                Remove key
              </button>
            </div>
          ) : (
            <div className="shortcut-editor">
              <input
                id="api-key"
                type="password"
                value={apiKeyDraft}
                onChange={(event) => setApiKeyDraft(event.target.value)}
                placeholder="sk-…"
                autoComplete="off"
                spellCheck={false}
                disabled={!apiKey?.secureStorageAvailable || apiKeySaving}
              />
              <button
                className="small-button"
                disabled={!apiKey?.secureStorageAvailable || apiKeySaving || apiKeyDraft.trim().length < 20}
                onClick={() => void applyApiKey()}
              >
                {apiKeySaving ? 'Saving…' : 'Save key'}
              </button>
            </div>
          )}
          <span className="field-help">
            {apiKey?.message ?? 'The key is encrypted with Windows DPAPI and is never shown again.'}
          </span>
        </div>

        <div className="setting-block">
          <label htmlFor="tavily-key">Tavily web search API key</label>
          <p>Optional. Powers web research through Tavily (clean results and extracted content). Without a key, Jarvis falls back to DuckDuckGo.</p>
          {tavilyKey?.configured ? (
            <div className="api-key-active">
              <span><span className="status-dot ready" /> Key saved securely</span>
              <button
                className="text-button"
                disabled={tavilyKeySaving}
                onClick={() => void clearTavilyKey()}
              >
                Remove key
              </button>
            </div>
          ) : (
            <div className="shortcut-editor">
              <input
                id="tavily-key"
                type="password"
                value={tavilyKeyDraft}
                onChange={(event) => setTavilyKeyDraft(event.target.value)}
                placeholder="tvly-."
                autoComplete="off"
                spellCheck={false}
                disabled={!tavilyKey?.secureStorageAvailable || tavilyKeySaving}
              />
              <button
                className="small-button"
                disabled={!tavilyKey?.secureStorageAvailable || tavilyKeySaving || tavilyKeyDraft.trim().length < 20}
                onClick={() => void applyTavilyKey()}
              >
                {tavilyKeySaving ? 'Saving…' : 'Save key'}
              </button>
            </div>
          )}
          <span className="field-help">
            {tavilyKey?.message ?? 'The key is encrypted with Windows DPAPI and is never shown again.'}
          </span>
        </div>

        <div className="setting-block">
          <label htmlFor="vocabulary-term">Technical vocabulary</label>
          <p>Help cloud transcription recognize project names, tool names, file names and code terms. Windows speech may ignore these hints.</p>

          {settings.vocabulary.length > 0 && (
            <div className="project-list">
              {settings.vocabulary.map((term) => (
                <div className="project-item" key={term}>
                  <div className="project-item-main">
                    <code>{term}</code>
                  </div>
                  <button
                    className="text-button"
                    disabled={saving}
                    onClick={() => void removeVocabulary(term)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="shortcut-editor">
            <input
              id="vocabulary-term"
              value={vocabularyDraft}
              onChange={(event) => setVocabularyDraft(event.target.value)}
              placeholder="OpenCode, AudioNarrator, FFmpeg…"
              maxLength={60}
            />
            <button
              className="small-button"
              disabled={
                saving ||
                !vocabularyDraft.trim() ||
                settings.vocabulary.length >= 100
              }
              onClick={() => void addVocabulary()}
            >
              Add term
            </button>
          </div>
          <span className="field-help">Up to 100 terms. Used by OpenAI transcription.</span>
        </div>

        <div className="setting-row">
          <div>
            <label htmlFor="review-transcript">Review transcript before running</label>
            <p>Show an editable transcript and wait for Run instead of executing immediately. Edit and Retry remain available when this is off.</p>
          </div>
          <button
            id="review-transcript"
            className={`switch ${settings.reviewTranscript ? 'on' : ''}`}
            role="switch"
            aria-checked={settings.reviewTranscript}
            disabled={saving}
            onClick={() => void update({ reviewTranscript: !settings.reviewTranscript })}
          >
            <span />
          </button>
        </div>

        <div className="setting-row">
          <div>
            <label htmlFor="start-with-windows">Start with Windows</label>
            <p>Launch Jarvis automatically when you sign in. Closing the window keeps Jarvis running in the system tray.</p>
          </div>
          <button
            id="start-with-windows"
            className={`switch ${settings.startWithWindows ? 'on' : ''}`}
            role="switch"
            aria-checked={settings.startWithWindows}
            disabled={saving}
            onClick={() => void update({ startWithWindows: !settings.startWithWindows })}
          >
            <span />
          </button>
        </div>

        <div className="setting-row">
          <div>
            <label htmlFor="speech-enabled">Spoken responses</label>
            <p>Use the installed system voice to read responses aloud.</p>
            <button className="text-button" onClick={testVoice}>Test system voice</button>
          </div>
          <button
            id="speech-enabled"
            className={`switch ${settings.speechEnabled ? 'on' : ''}`}
            role="switch"
            aria-checked={settings.speechEnabled}
            disabled={saving}
            onClick={() => void update({ speechEnabled: !settings.speechEnabled })}
          >
            <span />
          </button>
        </div>

        <div className="provider-card">
          <div className="provider-card-heading">
            <span className={`status-dot ${provider?.configured ? 'ready' : 'warning'}`} />
            <strong>{provider?.label ?? 'Windows speech-to-text'}</strong>
          </div>
          <code>{provider?.model ?? 'Checking system speech…'}</code>
          <p>{provider?.message ?? 'Loading provider settings…'}</p>
        </div>

        <button
          className="text-button setup-again-button"
          disabled={saving}
          onClick={() => void update({ onboardingComplete: false })}
        >
          Run setup again
        </button>
      </div>
    </section>
  )
}

function OnboardingPanel() {
  const settings = useAssistantStore((state) => state.settings)
  const provider = useAssistantStore((state) => state.provider)
  const apiKey = useAssistantStore((state) => state.apiKey)
  const apiKeySaving = useAssistantStore((state) => state.apiKeySaving)
  const saving = useAssistantStore((state) => state.settingsSaving)
  const error = useAssistantStore((state) => state.settingsError)
  const update = useAssistantStore((state) => state.updateSettings)
  const chooseDirectory = useAssistantStore((state) => state.chooseDirectory)
  const saveApiKey = useAssistantStore((state) => state.saveApiKey)
  const [step, setStep] = useState(0)
  const [apiKeyDraft, setApiKeyDraft] = useState('')

  const addRoot = async () => {
    const selected = await chooseDirectory()
    if (selected && !settings.workspaceRoots.includes(selected)) {
      await update({ workspaceRoots: [...settings.workspaceRoots, selected] })
    }
  }

  const removeRoot = async (root: string) => {
    await update({ workspaceRoots: settings.workspaceRoots.filter((entry) => entry !== root) })
  }

  const applyApiKey = async () => {
    if (await saveApiKey(apiKeyDraft.trim())) setApiKeyDraft('')
  }

  return (
    <section
      className="settings-panel onboarding-panel"
      aria-label="Welcome to Jarvis"
      role="dialog"
      aria-modal="true"
    >
      <div className="settings-header">
        <div>
          <span className="eyebrow">FIRST RUN</span>
          <h2>Welcome to Jarvis</h2>
        </div>
        <span className="onboarding-step">{step + 1} / 3</span>
      </div>

      <div className="settings-body">
        {error && <div className="inline-error" role="alert">{error}</div>}

        {step === 0 && (
          <>
            <div className="onboarding-hero">
              <div className="brand-mark">J</div>
              <p>Your voice-first desktop assistant. Hold a key, speak naturally, and Jarvis acts or answers.</p>
            </div>
            <div className="setting-block">
              <label>How it works</label>
              <ul className="onboarding-list">
                <li><strong>Hold either Ctrl key</strong> for a moment, speak, then release.</li>
                <li>Jarvis transcribes that one request and discards the audio.</li>
                <li>Press <kbd>Esc</kbd> to cancel listening, planning or speaking.</li>
                <li>Keyboard and mouse stay available for everything else.</li>
              </ul>
            </div>
            <div className="onboarding-note">
              Nothing is recorded in the background. A request only starts while you hold the key or press the microphone button.
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <div className="setting-block">
              <label>Where may Jarvis look?</label>
              <p>Choose the folders that contain your projects and documents. Jarvis searches only these approved roots—never the whole disk.</p>

              {settings.workspaceRoots.length > 0 ? (
                <div className="project-list">
                  {settings.workspaceRoots.map((root) => (
                    <div className="project-item" key={root}>
                      <div className="project-item-main">
                        <code>{root}</code>
                      </div>
                      <button
                        className="text-button"
                        disabled={saving}
                        onClick={() => void removeRoot(root)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="onboarding-note warning">
                  Add at least one folder so Jarvis can find projects and files.
                </div>
              )}

              <button className="small-button root-add-button" disabled={saving} onClick={() => void addRoot()}>
                Add a folder
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="setting-block">
              <label>Speech and planning</label>
              <p>Cloud speech is optional. Without a key, Jarvis uses the Windows speech recognizer and local command parsing.</p>
              <div className="provider-card">
                <div className="provider-card-heading">
                  <span className={`status-dot ${provider?.configured ? 'ready' : 'warning'}`} />
                  <strong>{provider?.label ?? 'Windows system speech'}</strong>
                </div>
                <code>{provider?.model ?? 'Checking system speech…'}</code>
                <p>{provider?.message ?? 'Loading provider settings…'}</p>
              </div>
            </div>

            <div className="setting-block">
              <label htmlFor="onboarding-api-key">OpenAI API key (optional)</label>
              <p>Adds higher-accuracy transcription, natural-language tool planning and web summaries. Encrypted locally with Windows DPAPI.</p>
              {apiKey?.configured ? (
                <div className="api-key-active">
                  <span><span className="status-dot ready" /> Key saved securely</span>
                </div>
              ) : (
                <div className="shortcut-editor">
                  <input
                    id="onboarding-api-key"
                    type="password"
                    value={apiKeyDraft}
                    onChange={(event) => setApiKeyDraft(event.target.value)}
                    placeholder="sk-…"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!apiKey?.secureStorageAvailable || apiKeySaving}
                  />
                  <button
                    className="small-button"
                    disabled={!apiKey?.secureStorageAvailable || apiKeySaving || apiKeyDraft.trim().length < 20}
                    onClick={() => void applyApiKey()}
                  >
                    {apiKeySaving ? 'Saving…' : 'Save key'}
                  </button>
                </div>
              )}
              <span className="field-help">
                {apiKey?.message ?? 'You can add or remove the key later in Settings.'}
              </span>
            </div>

            <div className="setting-row">
              <div>
                <label htmlFor="onboarding-speech">Spoken responses</label>
                <p>Read answers aloud with the installed Windows voice.</p>
              </div>
              <button
                id="onboarding-speech"
                className={`switch ${settings.speechEnabled ? 'on' : ''}`}
                role="switch"
                aria-checked={settings.speechEnabled}
                disabled={saving}
                onClick={() => void update({ speechEnabled: !settings.speechEnabled })}
              >
                <span />
              </button>
            </div>
          </>
        )}

        <div className="onboarding-actions">
          {step > 0 ? (
            <button className="text-button" onClick={() => setStep(step - 1)}>Back</button>
          ) : <span />}
          {step < 2 ? (
            <button
              className="small-button onboarding-next"
              disabled={saving || (step === 1 && settings.workspaceRoots.length === 0)}
              onClick={() => setStep(step + 1)}
            >
              Continue
            </button>
          ) : (
            <button
              className="small-button onboarding-next"
              disabled={saving}
              onClick={() => void update({ onboardingComplete: true })}
            >
              {saving ? 'Saving…' : 'Finish setup'}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

export function App() {
  const status = useAssistantStore((state) => state.status)
  const transcript = useAssistantStore((state) => state.transcript)
  const response = useAssistantStore((state) => state.response)
  const lastAction = useAssistantStore((state) => state.lastAction)
  const pendingClarification = useAssistantStore((state) => state.pendingClarification)
  const chooseClarification = useAssistantStore((state) => state.chooseClarification)
  const pendingConfirmation = useAssistantStore((state) => state.pendingConfirmation)
  const confirmAction = useAssistantStore((state) => state.confirmAction)
  const cancelConfirmation = useAssistantStore((state) => state.cancelConfirmation)
  const runTranscript = useAssistantStore((state) => state.runTranscript)
  const beginTranscriptEdit = useAssistantStore((state) => state.beginTranscriptEdit)
  const setTranscript = useAssistantStore((state) => state.setTranscript)
  const error = useAssistantStore((state) => state.error)
  const notice = useAssistantStore((state) => state.notice)
  const speechPaused = useAssistantStore((state) => state.speechPaused)
  const settingsOpen = useAssistantStore((state) => state.settingsOpen)
  const provider = useAssistantStore((state) => state.provider)
  const hotkey = useAssistantStore((state) => state.hotkey)
  const settings = useAssistantStore((state) => state.settings)
  const bootstrapped = useAssistantStore((state) => state.bootstrapped)
  const startListening = useAssistantStore((state) => state.startListening)
  const finishListening = useAssistantStore((state) => state.finishListening)
  const cancel = useAssistantStore((state) => state.cancel)
  const stopSpeaking = useAssistantStore((state) => state.stopSpeaking)
  const replaySpeaking = useAssistantStore((state) => state.replaySpeaking)
  const toggleSpeechPause = useAssistantStore((state) => state.toggleSpeechPause)
  const dismissError = useAssistantStore((state) => state.dismissError)
  const setSettingsOpen = useAssistantStore((state) => state.setSettingsOpen)

  useEffect(() => {
    void assistantStore.getState().bootstrap()
    const removeHoldListener = window.jarvis.onGlobalHold((phase) => {
      assistantStore.getState().handleGlobalHold(phase)
    })
    const removeHotkeyStatusListener = window.jarvis.onHotkeyStatus((status) => {
      assistantStore.getState().setHotkeyStatus(status)
    })
    const removeResearchListener = window.jarvis.onResearchUpdate((progress) => {
      assistantStore.getState().handleResearchUpdate(progress)
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const state = assistantStore.getState()
      if (state.status === 'listening' || state.status === 'transcribing') state.cancel()
      else if (state.settingsOpen) state.setSettingsOpen(false)
      else if (!state.settings.onboardingComplete) return
      else if (state.status !== 'idle') state.cancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      removeHoldListener()
      removeHotkeyStatusListener()
      removeResearchListener()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const statusCopy = STATUS_COPY[status]
  const busy =
    status === 'listening' ||
    status === 'transcribing' ||
    status === 'planning' ||
    status === 'executing'
  const primaryBusy = status === 'transcribing' || status === 'planning' || status === 'executing'

  const primaryAction = () => {
    if (status === 'listening') void finishListening()
    else if (!primaryBusy) void startListening()
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">J</div>
          <div>
            <h1>JARVIS</h1>
            <span>VOICE ASSISTANT</span>
          </div>
        </div>
        <button
          className="icon-button"
          aria-label="Open settings"
          disabled={busy || status === 'speaking'}
          onClick={() => setSettingsOpen(true)}
        >
          <SettingsIcon />
        </button>
      </header>

      <section className="assistant-content">
        <div className="status-block" role="status" aria-live="polite">
          <div className={`status-pill ${status}`}>
            <span className="status-dot" />
            {statusCopy.label}
          </div>
          <h2>{statusCopy.detail}</h2>
          <p>{status === 'idle' ? 'Hold, speak, and release. Try “Open localhost:3000 in my browser.”' : status === 'error' ? 'Review the message below, then try again.' : status === 'reviewing' ? 'Edit the transcript above, then press Run or Re-record.' : 'You can cancel at any time.'}</p>
        </div>

        {status === 'listening' && <Waveform />}

        <div className={`primary-control-wrap ${status}`}>
          {status === 'listening' && <span className="listening-ring" aria-hidden="true" />}
          <button
            className={`primary-control ${status}`}
            onClick={primaryAction}
            disabled={primaryBusy}
            aria-label={status === 'listening' ? 'Finish recording and transcribe' : 'Start voice request'}
          >
            {primaryBusy ? <span className="spinner" /> : status === 'listening' ? (
              <Icon size={22}><rect height="10" rx="2" width="10" x="7" y="7" fill="currentColor" stroke="none" /></Icon>
            ) : <MicIcon />}
          </button>
        </div>

        <button className="primary-label" onClick={primaryAction} disabled={primaryBusy}>
          {status === 'listening'
            ? 'Finish & transcribe'
            : status === 'transcribing'
              ? 'Transcribing…'
              : status === 'planning'
                ? 'Planning…'
                : status === 'executing'
                  ? 'Executing…'
                  : status === 'reviewing'
                    ? 'Re-record'
                    : status === 'speaking'
                      ? 'New voice request'
                      : 'Start talking'}
        </button>
        <span className="shortcut-hint">
          <kbd>{hotkey?.label ?? 'Hold Ctrl'}</kbd>
        </span>

        {busy && <button className="text-button cancel-button" onClick={cancel}>Cancel request <span>Esc</span></button>}

        {notice && <div className="notice" role="status">{notice}</div>}
        {error && (
          <div className="error-card" role="alert">
            <div className="error-title"><Icon size={17}><path d="M12 8v5M12 17h.01M10.3 3.8 2.6 17.2A2 2 0 0 0 4.3 20.2h15.4a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z" /></Icon><strong>Request interrupted</strong></div>
            <p>{error}</p>
            <div className="error-actions">
              {transcript && (
                <button className="text-button" onClick={beginTranscriptEdit}>
                  Edit transcript
                </button>
              )}
              {transcript && (
                <button className="text-button" onClick={() => void runTranscript()}>
                  Retry
                </button>
              )}
              <button className="text-button" onClick={dismissError}>Dismiss</button>
            </div>
          </div>
        )}

        <section className={`transcript-card ${transcript ? 'has-content' : ''}`} aria-label="Transcript">
          <div className="card-label"><span>YOUR VOICE</span>{transcript && <span className="tiny-check">✓</span>}</div>
          {status === 'reviewing' ? (
            <>
              <textarea
                className="transcript-editor"
                aria-label="Edit transcript"
                value={transcript}
                onChange={(event) => setTranscript(event.target.value)}
                rows={4}
                maxLength={10_000}
              />
              <div className="transcript-actions">
                <button className="small-button" onClick={() => void runTranscript()}>
                  Run
                </button>
                <button className="text-button" onClick={() => void startListening()}>
                  Re-record
                </button>
              </div>
            </>
          ) : (
            <>
              <p aria-live="polite">
                {transcript || (status === 'listening' ? 'Your words will appear here after you finish.' : status === 'transcribing' ? 'Listening back to the recording…' : 'Your transcript will appear here.')}
              </p>
              {transcript && status === 'error' && !pendingConfirmation && !pendingClarification && (
                <div className="transcript-actions">
                  <button className="text-button" onClick={beginTranscriptEdit}>
                    Edit
                  </button>
                  <button className="text-button" onClick={() => void runTranscript()}>
                    Retry
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        {pendingConfirmation && (
          <section className="confirmation-card" aria-label="Confirm action">
            <div className="card-label">
              <span>CONFIRM ACTION</span>
              <span className="action-status">WAITING</span>
            </div>
            <p>{pendingConfirmation.message}</p>
            {pendingConfirmation.target && (
              <code>{pendingConfirmation.target.title}</code>
            )}
            {pendingConfirmation.proposal.action.type === 'type_text' && (
              <p className="message-preview">{pendingConfirmation.proposal.action.text}</p>
            )}
            <div className="confirmation-actions">
              <button className="small-button" onClick={() => void confirmAction()}>
                Approve
              </button>
              <button className="text-button" onClick={() => void cancelConfirmation()}>
                Cancel
              </button>
            </div>
            <span className="candidate-help">Or say “approve” / “cancel”. Expires automatically.</span>
          </section>
        )}

        {pendingClarification && (
          <section className="clarification-card" aria-label="Project clarification">
            <div className="card-label">
              <span>PROJECT MATCHES</span>
              <span className="action-status">CHOOSE ONE</span>
            </div>
            <p>{pendingClarification.message}</p>
            <div className="candidate-list">
              {pendingClarification.candidates.map((candidate, index) => (
                <button
                  className="candidate-button"
                  key={candidate.id}
                  onClick={() => void chooseClarification(candidate)}
                >
                  <span className="candidate-number">{index + 1}</span>
                  <span className="candidate-main">
                    <strong>{candidate.name}</strong>
                    <code>{candidate.detail}</code>
                  </span>
                </button>
              ))}
            </div>
            <span className="candidate-help">Click one, or say “the first one.”</span>
          </section>
        )}

        {lastAction && (
          <section className={`action-card ${lastAction.status}`} aria-label="Action">
            <div className="card-label">
              <span>ACTION</span>
              <span className="action-status">
                {lastAction.status === 'executing' ? 'RUNNING' : lastAction.status === 'completed' ? 'DONE' : 'FAILED'}
              </span>
            </div>
            <div className="action-row">
              <span className="action-glyph"><Icon size={16}><path d="M14 4h6v6M20 4l-8 8M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5" /></Icon></span>
              <div>
                <strong>{lastAction.summary}</strong>
                {lastAction.action.type === 'open_url' ? (
                  <code>{lastAction.action.url}</code>
                ) : lastAction.action.type === 'send_message' ? (
                  <code>{lastAction.action.recipient} · Telegram</code>
                ) : lastAction.action.type === 'research_web' ? (
                  <code>{lastAction.action.query}</code>
                ) : lastAction.action.type === 'send_agent_prompt' ? (
                  <code>OpenCode · prompt</code>
                ) : lastAction.action.type === 'read_agent_response' ||
                  lastAction.action.type === 'read_agent_status' ? (
                  <code>OpenCode</code>
                ) : lastAction.action.type === 'open_agent_session' ? (
                  <code>{lastAction.action.session}</code>
                ) : lastAction.action.type === 'open_agent_project' ? (
                  <code>{lastAction.action.project}</code>
                ) : lastAction.action.type === 'select_agent_option' ? (
                  <code>{lastAction.action.option}</code>
                ) : lastAction.action.type === 'type_text' ? (
                  <code>{lastAction.action.targetApp ?? 'active app'}</code>
                ) : lastAction.action.type === 'copy_text' ? (
                  <code>clipboard</code>
                ) : lastAction.action.type === 'open_path' ? (
                  <code>{lastAction.action.path}</code>
                ) : 'projectName' in lastAction.action ? (
                  <code>{lastAction.action.projectName}</code>
                ) : (
                  <code>{lastAction.action.appName}</code>
                )}
              </div>
            </div>
            {lastAction.action.type === 'send_message' && (
              <p className="message-preview">{lastAction.action.message}</p>
            )}
            {lastAction.action.type === 'send_agent_prompt' && (
              <p className="message-preview">{lastAction.action.prompt}</p>
            )}
            {lastAction.action.type === 'type_text' && (
              <p className="message-preview">{lastAction.action.text}</p>
            )}
            {lastAction.message && <p>{lastAction.message}</p>}
          </section>
        )}

        {response && (
          <section className="response-card" aria-label="Assistant response">
            <div className="card-label"><span>JARVIS</span><span className="speaker-label">{settings.speechEnabled ? 'SPOKEN RESPONSE' : 'SPEECH OFF'}</span></div>
            <p>{response}</p>
            <div className="speech-controls">
              {status === 'speaking' ? (
                <>
                  <button className="text-button" onClick={toggleSpeechPause}>{speechPaused ? 'Resume' : 'Pause'}</button>
                  <button className="text-button" onClick={stopSpeaking}>Stop</button>
                </>
              ) : (
                <button className="text-button" disabled={!settings.speechEnabled} onClick={replaySpeaking}>Replay</button>
              )}
            </div>
          </section>
        )}

        {provider && !provider.configured && (
          <button className="setup-banner" onClick={() => setSettingsOpen(true)}>
            <span className="status-dot warning" />
            <span><strong>Windows speech needs setup</strong><small>Open Settings for installation instructions.</small></span>
            <Icon size={16}><path d="m9 18 6-6-6-6" /></Icon>
          </button>
        )}
        {hotkey && !hotkey.registered && (
          <button className="setup-banner" onClick={() => setSettingsOpen(true)}>
            <span className="status-dot warning" />
            <span><strong>Hold Ctrl is unavailable</strong><small>Use the visible button or restart Jarvis.</small></span>
            <Icon size={16}><path d="m9 18 6-6-6-6" /></Icon>
          </button>
        )}
      </section>

      <footer className="app-footer">
        <span><Icon size={13}><rect height="8" rx="3" width="5" x="9.5" y="3" /><path d="M6 10a6 6 0 0 0 12 0M12 16v3" /></Icon> {provider?.id === 'openai' ? 'OpenAI active' : 'Local speech'}</span>
        <span>Push-to-talk · M2</span>
      </footer>

      {settingsOpen && <SettingsPanel />}
      {bootstrapped && !settings.onboardingComplete && <OnboardingPanel />}
    </main>
  )
}
