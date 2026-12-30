# Milestone 0 — platform and current architecture

## Repository and host

- The repository began with only `voice-first-desktop-assistant-brief.md`; there was no existing application stack to preserve.
- Target host: 64-bit Windows 11 Pro.
- Node.js is available through `fnm`; Rust and Cargo are not installed.
- This machine has Microsoft Speech Recognizer 8.0 en-US and Microsoft David Desktop installed. A local System.Speech probe completed without any network provider.

## Electron vs Tauri

**Electron remains the best fit for this milestone.** It provides Chromium microphone capture and system speech synthesis, a React development loop, and Node child-process APIs for the two small Windows helpers. It avoids introducing a Rust toolchain and keeps the implementation in TypeScript plus self-contained PowerShell/C# Windows adapters.

Tauri would reduce installation size and idle memory use, but would not remove the need for Windows-specific recognition and modifier-key hooks. Electron's larger download and memory footprint are accepted for the prototype. Packaging and auto-update work remain out of scope.

## Windows capabilities and limitations

### Hold-only global hotkey

Electron `globalShortcut` supports accelerator key-down events, but not modifier-only holds or global key-up events. The app uses a Windows `WH_KEYBOARD_LL` helper hosted by PowerShell instead:

- Hold left or right Ctrl for 350 ms to emit `start`.
- Release Ctrl to emit `finish`.
- Pressing another key while Ctrl is down marks a chord; a pending hold is abandoned and an active request emits `cancel` rather than transcribe accidental speech.
- Events are passed to Electron as fixed JSON lines. Key names, key codes, typed content, and keyboard history are not logged or transmitted.
- The helper is terminated on shutdown. If it fails, the visible voice button remains functional and the UI shows the unavailable state. A single-instance lock prevents two Jarvis windows from recording on the same hold.

macOS hold-Command support requires a different native adapter and is not claimed.

### Speech-to-text

The default provider is Windows `System.Speech.Recognition.SpeechRecognitionEngine` using its installed default desktop recognizer. The app works in this mode without an account, API key, or network connection.

An optional OpenAI provider uses the current `gpt-transcribe` file model. A key saved through Settings selects OpenAI automatically. If no key is stored, the hybrid provider routes requests to Windows. If a key is present but the API fails, the actionable error is shown; the app does not silently mask an invalid key or exhausted quota.

User-managed technical vocabulary is stored in settings and forwarded by `HybridSpeechToTextProvider` to the active cloud provider. `OpenAiSpeechToTextProvider` appends up to 50 terms (1,200 characters) to the transcription prompt so the decoder is biased toward project names, tools, file names and code identifiers. This is a hint, not a grammar or an exact-match guarantee. The Windows recognizer does not expose custom vocabulary, so the terms do not change local acoustic recognition.

Chromium `MediaRecorder` produces WebM/Opus where supported. The renderer decodes the recording with Web Audio, resamples it to mono 16 kHz PCM using `OfflineAudioContext`, and encodes a WAV byte array.

- **Windows:** the main process sends WAV bytes as base64 over stdin to a short-lived PowerShell process, which recognizes directly from a `MemoryStream`. No audio file is written.
- **OpenAI:** the main process sends the WAV bytes as multipart form data to `/v1/audio/transcriptions`. Only the main process sees the key.

Both paths have a 45-second timeout and process/network cancellation. Keys are encrypted with Electron `safeStorage` (Windows DPAPI) before being written as ciphertext. The renderer can set or clear a key but can never read it back.

### Portable local file tools

`FileResolver` indexes files/folders beneath user-approved workspace roots, skipping dependency/build folders and symlinks. Search uses compact-name and token matching, returns canonical-path candidates through the standard clarification UI, and never silently chooses between ambiguous paths. Before opening, the main process resolves real paths, verifies they remain inside approved roots, rejects executable/script extensions, and opens only regular files or directories. New installs use Electron's OS-known desktop/documents/downloads paths rather than user-specific folder names. OS-index integration is still future work.

### Agent runtime and typed tools

`AgentRuntime` is the single decision loop. Every transcript goes to `gpt-6-luna` with the full tool catalog, the session summary and the recent turns. The model either answers, calls one or more typed tools, or calls `ask_user` to ask one short question and store the partial request. There is no regex gate deciding that an utterance is "just chat".

`ToolRegistry` is the capability catalog. A tool definition carries its model-facing name/description/JSON schema, risk tier, platform list, proposal builder and spoken summary. The model never receives code execution, shell access or arbitrary file APIs. All registered tools are visible to the model; risk is enforced when the proposal is executed, not by hiding the capability.

`GroundingTools` provides read-only lookups the model must use before naming something: `find_contacts`, `list_open_windows`, `search_files`, `list_agent_sessions` and `read_last_messages`. They return real candidates or recent chat context, so the model can resolve "mi princesa", "the other Chrome window", "the Fire and Mana session", or whether a pronoun refers to the recipient or a third party. `read_last_messages` opens the verified Telegram chat and reads the last three (max five) messages through UI Automation; it never touches the composer and never sends.

`AgentSession` keeps a bounded in-memory turn history (16 turns, 15 minutes), the last recipient/app/project/session/file, and any pending request slots. This is what makes pronouns, "send it to her" and a follow-up like "tell her I love her" resolve to the same task.

`MemoryStore` is the durable layer at `userData/memory.json`. It stores bounded facts (topic/content/aliases/canonical/pinned), automatically recorded turn episodes, and learned name/spelling aliases. Each turn injects a compact fact summary and keyword-relevant memories into the prompt, and the model can call `search_memory`/`remember_memory`. The model transport uses the OpenAI Responses API with `reasoning.effort = low`, since `/v1/chat/completions` rejects reasoning with function tools for `gpt-6-luna`.

`ResearchJobManager` runs long-running research in the background. `start_research_job` returns a job id immediately; the job plans queries, searches, reads pages with domain limits, reflects on gaps, synthesizes a cited report, saves it under `userData/research/`, and remembers the summary. Progress flows to the renderer over the `research:update` IPC event; completion is spoken when the app is idle, otherwise shown as a notice. `get_research_status` and `cancel_research_job` expose status and cancellation. At the gap-reflection step the reasoner may raise one decision question with options; the job then enters `awaiting_input`, the renderer speaks the question, and `answer_research_job` resumes the job with the user's answer included in subsequent reflection and synthesis context. The awaiting question is also recorded into agent session history so a bare voice reply resolves to the right job. The same `SearchProvider` (Tavily-first, DuckDuckGo fallback) is used by quick `research_web` lookups and by the job loop.

A turn allows at most four tool steps. Each result is appended to the model context, so the model can verify, retry or explain rather than claiming success blindly. Duplicate calls are detected and not re-executed. `type_text` and other medium/high-risk tools still go through policy and confirmation.

`JsonlTrace` writes one line per turn to `userData/logs/agent-trace.jsonl`: transcript, model decision, tool name/arguments, result and duration. It is local, capped and rotated, and contains no audio.

### First-run onboarding

`SettingsStore` adds `onboardingComplete`. A missing settings file starts incomplete and shows the setup flow; an existing settings file without the flag is treated as already onboarded so upgrades are not interrupted. Existing installs that also lack `workspaceRoots` migrate to the previous `Desktop\Work`, `Desktop\projects` and `Desktop\mobile` folders when present, while fresh installs receive OS-known folders. The renderer shows three steps: hold-to-talk/privacy, approved workspace roots (at least one), and speech/provider configuration. **Settings → Run setup again** clears the flag. Workspace roots are revalidated in the main process exactly as before.

### Transcript review and retry

Transcription and request processing are separate store operations. `finishListening` produces a transcript, then either calls the shared `processTranscript` path immediately or enters a `reviewing` state when `reviewTranscript` is enabled. In review mode the transcript card becomes an editable textarea with **Run** and **Re-record**; Run feeds the corrected text into the same planner/executor path.

`beginTranscriptEdit` cancels in-flight planning or speech and reopens the transcript for editing. After a failed request, **Edit** and **Retry** are available without enabling review mode. Retry is not shown after a successful action, so a completed message or other side effect is not accidentally repeated. Clarification and confirmation handling still runs inside `processTranscript`, so corrected text can resolve those states normally.

Failures are announced through the same system TTS path when spoken responses are enabled, while the visible error card keeps the actionable text plus Edit/Retry/Dismiss. A five-second watchdog inside `processTranscript` sets a “Still working” notice only while the request is still planning or executing, then the normal completion path clears it. Stale watchdog timers are ignored through the operation token.

### Confirmation state machine and text handoff

Medium-risk actions are not executed directly. `ActionService.finalizeProposal` wraps a proposed action in a pending confirmation when the policy says it requires approval. The pending action is held in main-process memory with a random ID, the exact action, and a 60-second expiry. The renderer receives only a confirmation ID, a display proposal, the captured target and the message. Direct `executeAction` calls for these actions are still blocked by policy; only `confirmAction(confirmationId)` can execute the stored action. `cancelConfirmation` or expiry removes it.

Generic text handoff is the first confirmed action:

1. The deterministic parser turns “type/paste/write/insert this …” into a `type_text` proposal. A named target app (“type this into Telegram: …”) is carried as `targetApp`.
2. On global hold-start, the main process remembers the external foreground window (handle, process ID, process name and title) before Jarvis takes focus. Planning captures the current foreground if it is external, or falls back to the remembered target for up to ten minutes. If a target app was named, the app launcher focuses that running app first and the bridge verifies its title/process before accepting the target. If there is still no target, planning fails closed.
3. The renderer previews the exact text and target and waits for “approve”, “cancel”, or the buttons.
4. On approval, `type-text.ps1` restores the captured window, verifies the focused control belongs to that process, refuses password fields and non-text controls, saves and replaces the clipboard, sends Ctrl+V, waits, restores the clipboard, and checks that the control text changed when the control exposes TextPattern or ValuePattern before reporting success.

The action is medium risk and is deliberately absent from the model-selectable tool set. The confirmation flow is generic, so future medium/high-risk primitives can reuse it.

### OpenCode coding-agent bridge

The OpenCode adapter is hybrid: the installed desktop app runs an authenticated local service (`opencode-cli.exe serve --service`), and `OpenCodeApi` drives it through the installed `opencode-cli.exe api` command. Windows UI Automation is used for desktop-only concerns such as reading the visible active session, opening a session tab, or creating a project session.

`OpenCodeApi` provides:

- full session and project lists (`GET /api/session`, `GET /api/project`);
- running-state lookup (`session.active`);
- focus-free prompt admission (`session.prompt`);
- latest assistant-message reads (`GET /api/session/:id/message?limit=…&order=desc&type=assistant`).

The desktop bridge retains these modes:

- `status` reads the active session title, the project button beside it, the composer value and whether a Stop/background-work control is visible.
- `open-session` first checks the active session title, then open tab hyperlinks. If either matches it switches/reports without searching. Otherwise it opens `Search sessions`, selects a visible recent row, or types the requested title into the palette’s focused input and selects the filtered result. It verifies the active session title after switching.
- `open-project` first checks the active project name and reports it as already active when it matches. Otherwise it opens Home, prefers the project’s most recent session row and verifies the active project; if the project has no visible session it selects the project row and creates a session from that row’s `New session` button.
- `read` extracts the largest visible chat document through `TextPattern` as a fallback.
- `clear-draft` clears the composer via `ValuePattern` without focus.
- `send` is the fallback path: it refuses to overwrite a non-empty draft unless the action carries `clearDraft`, pastes the prompt through the clipboard, invokes Send/Enter, and verifies the composer cleared.

For normal sends and reads, `OpenCodeService` resolves the visible active session title through `status`, maps it to a session ID through the API, and then sends or reads over the API—no focus change. Draft checks still use the visible composer; an explicit `clearDraft` action clears it through `clear-draft` before the API send. If the API is unavailable, the service falls back to the verified UI path. Opening a session that is not already a tab still uses the desktop search view to show it.

Reading also asks `gpt-6-luna` to summarize the latest assistant messages; that summary is added to the in-memory conversation context. Option selection reads only the latest assistant message, requires at least two numbered/lettered/bulleted choices, resolves ordinals, letters or matching text, and sends the chosen option through the API. If the latest turn has no current option list, it fails closed rather than reusing older transcript bullets. Claude Code and Cline adapters are still pending.

### Conversational tutor

Conversation is now an explicit model decision inside the same agent loop, not a separate fallback service. When no tool is needed, the model answers with a voice-oriented tutoring prompt using the shared session history (16 turns, 15 minutes) and the recent entity memory. Text answers are displayed and sent through the existing TTS path. Talk alone cannot create or authorize a desktop action; only a typed tool call can, and that still passes validation, policy and confirmation.

### Text-to-speech

Chromium's `speechSynthesis` produced no audible output in this Electron setup even though it reported completion. TTS therefore uses Windows `System.Speech.Synthesis.SpeechSynthesizer` through a PowerShell-hosted helper process. The helper reads base64 text on stdin, plays asynchronously through the default audio device, and accepts pause/resume/stop commands. Completion is returned to the main process as a fixed JSON event, and cancellation terminates the helper.

The app does not force a remote voice or call a TTS API. No TTS credential or usage cost exists. **Settings → Test system voice** exercises the same path used by real responses.

### Desktop actions

Actions are proposed by the model and executed through the same defense-in-depth path:

1. The transcript enters `AgentRuntime` with the full tool catalog, session summary and recent turns.
2. The model either answers, calls a grounding tool, calls an action tool, or asks one clarifying question.
3. Grounding tools resolve real contacts, windows, files and OpenCode sessions before a name is used.
4. `ToolRegistry.buildAgentProposal` validates the arguments into a typed `AssistantAction`.
5. `ActionService.resolveMessageRequest` resolves Telegram contacts exactly. Zero matches returns "contact not found"; multiple or fuzzy matches become a clarification with the message body preserved.
6. `ActionService.validateProposal` resolves projects, apps, sessions and file paths against configured and indexed data.
7. `ActionService.finalizeProposal` applies policy. Low-risk tools execute; medium-risk tools create an expiring confirmation and do not execute until approved.
8. The executor calls the desktop adapter, Telegram UI Automation, the OpenCode bridge or the researcher. No shell command execution exists.
9. The result is returned to the model, which can verify, retry or explain. A turn is capped at four steps and duplicate actions are not re-executed.
10. `JsonlTrace` records the turn, decision, tool call and result locally for debugging.

URL targets are normalized to HTTP(S); local hostnames default to HTTP, public domains to HTTPS. Project actions carry only a name, never a path or command. Installed apps are indexed from Start Menu shortcuts; focus targets come from visible titled windows. Telegram uses Windows UI Automation against the already-authenticated desktop app, verifies the active chat title, refuses to overwrite a draft, and aborts without claiming success if verification fails. Web research queries a swappable provider: Tavily when a key is saved (via DPAPI), otherwise DuckDuckGo HTML over plain HTTP. Lookups do not open browser tabs; page content is untrusted data and cannot authorize an action. Stable general knowledge is answered directly without a web lookup.

Credentials in URLs, whitespace, non-HTTP schemes, `file:`, `javascript:`, `data:`, ambiguous targets, malformed model output, unknown projects, missing folders, ambiguous folder names, unknown apps and missing windows are rejected before the adapter. If the model is unavailable, Jarvis reports the failure instead of falling back to a phrase matcher.

## Current flow

```text
Hold Ctrl / visible button
  -> typed Zustand request lifecycle
  -> MediaRecorder microphone capture
  -> in-memory Web Audio decode + mono 16 kHz WAV encode
  -> isolated preload IPC
  -> validated + sender-authorized main-process request
  -> configured provider: OpenAI gpt-transcribe, or Windows MemoryStream recognition
  -> transcript in UI
  -> agent:respond (one turn)
  -> AgentRuntime: system prompt + session memory + full tool catalog
  -> gpt-6-luna decides: answer, ask_user, or tool call(s)
  -> grounding tool result (contacts / windows / files / sessions)
  -> ToolRegistry schema + ActionService resolution
  -> policy: execute, confirmation, or explicit refusal
  -> adapter: desktop / Telegram UIA / OpenCode / researcher
  -> result fed back; repeat up to 4 steps
  -> final spoken response or confirmation/clarification card
  -> optional Windows SAPI speech helper
  -> local JSONL turn trace
```

## Process and security boundaries

- **Renderer:** UI, microphone lifecycle, WAV encoding, and system speech synthesis.
- **Preload:** narrow typed IPC methods; no general IPC send API and no runtime schema dependency inside the sandbox.
- **Main:** Windows speech processes, OpenAI requests, DPAPI-encrypted credentials, persistent settings, global hold helper, background research jobs, tray lifecycle, and cancellation ownership.
- `contextIsolation` and `sandbox` are enabled; `nodeIntegration` is disabled.
- IPC is restricted to the app's own main frame and expected renderer origin. Requests and settings are validated again in the main process.
- Audio is capped at 60 seconds and 12 MiB. Raw audio and transcripts are not logged or persisted by the app.
- Navigation and new windows are denied; microphone permission is limited to the app's own renderer.
- Settings updates are serialized. API keys exist only in memory and as DPAPI ciphertext; they are never returned to the renderer or written to logs.
- There is no generated code or shell execution. The action surface is limited to typed, policy-checked desktop tools. The agent runtime sees every registered tool, while risk is enforced by the policy engine and the expiring confirmation state machine; duplicate calls are rejected and each turn is capped.
- Closing the main window hides it to the system tray instead of quitting; **Quit Jarvis** in the tray menu performs the real exit. **Start with Windows** is stored in settings and applied through Electron's login-item API.
- Long-term memory facts can be removed one at a time with `forget_memory`; `reset_conversation` clears only short-term session state. `copy_text` is a low-risk typed action that writes to the Windows clipboard through the desktop adapter.

## Verification results and limits

TypeScript checks, unit tests, and production builds cover request transitions, cancellation, validation, provider mapping, and packaging. Native helper smoke tests verify ready/start/finish events for a real Ctrl hold and cancel behavior for Ctrl chords. A System.Speech probe verifies the installed default recognizer independently of the UI.

An end-to-end Windows smoke test also injected a real Ctrl hold while the local system voice played a phrase through the speakers. The microphone captured audio, Windows returned a transcript, and Jarvis spoke the response without any API or mock server. The synthetic speaker-to-microphone phrase was transcribed imperfectly, proving the pipeline but not recognition accuracy.

Real-world recognition quality varies by voice and microphone; synthetic probe text has already demonstrated that ordinary and technical words can be misrecognized. Audible output quality and daily-use accuracy require human testing and are not inferred from a successful process exit. The OpenAI adapter's request and error mapping are unit-tested with a mocked endpoint; a real authenticated transcription remains dependent on the user's key and network.
