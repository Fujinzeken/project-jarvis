# Project Jarvis

A Windows-first desktop voice agent built with Electron, React, and TypeScript. It uses the **installed Windows speech recognizer and system voices by default**. You can optionally add an OpenAI key in Settings for higher-accuracy cloud transcription and model-driven tool planning; without a key, Jarvis can still transcribe and speak, but it cannot plan desktop actions.

**Safe actions:** every turn goes to a tool-using agent that can answer, ask one clarifying question, or call a typed tool. Tools open validated `http`/`https` URLs, launch installed apps, focus running windows, open project folders in VS Code/Cursor/Windsurf, open a terminal at a project, send Telegram DMs, drive OpenCode, type into a confirmed target app, and research a query in Google and speak a summary. Folders are discovered by name under approved workspace roots, so you do not need to pin every project. Everything passes a typed action registry and policy engine, and the agent sees read-only grounding tools so it resolves real contacts, windows, sessions and paths instead of guessing.

**Not included:** Slack/email messaging, automatic import of messaging histories, running terminal commands, always-on listening, wake words, shell execution, chat history, or third-party account integrations.

## Run

Prerequisites:

- Windows 11 with a microphone
- Node.js 22 or newer
- A Windows desktop speech recognizer (this machine has Microsoft Speech Recognizer en-US)

```powershell
npm install
npm run dev
```

On this host, where Node is available through `fnm` but not on PowerShell's PATH:

```powershell
fnm exec --using=24.15.0 cmd /c "npm install"
fnm exec --using=24.15.0 cmd /c "npm run dev"
```

No `.env` file is used. The app works without an API key, or you can open **Settings → OpenAI transcription key** and paste a key.

- The key is encrypted with Windows DPAPI and stored only as ciphertext in Electron's user-data folder.
- The full key is never returned to or displayed by the renderer after saving, and it is never logged.
- With a key, recordings go to OpenAI `gpt-transcribe` after Ctrl is released. Voice transcripts may also be sent to `gpt-6-luna` for intent planning when local URL parsing cannot resolve the request. Both are usage-billed by OpenAI.
- Direct phrases such as “Open localhost colon 3000” and “Open example dot com” are handled locally with no intent-planning call.
- Remove the key in Settings to return to fully local Windows recognition and local URL parsing.
- Invalid keys, quota problems, and network failures are shown as errors; remove the key to fall back to Windows speech.
- No key is bundled with the repository.

If npm is configured to ignore dependency install scripts and startup reports `Electron uninstall`, download the local Windows binary once with:

```powershell
fnm exec --using=24.15.0 cmd /c "node node_modules\electron\install.js"
```

### Desktop and Start Menu shortcuts

After `npm install` and a build (`npm run build`), create launcher shortcuts so you can start Jarvis without a terminal:

```powershell
npm run shortcuts
```

This creates **Desktop → Jarvis** and **Start Menu → Jarvis**, pointing at the local Electron runtime with a custom Jarvis icon. Double-clicking launches Jarvis with no console window; launching it again while Jarvis is running brings the existing window forward instead of opening a second instance.

Optional extra switches:

```powershell
npm run shortcuts -- -Remove      # remove Desktop, Start Menu and Startup shortcuts
```

### System tray and starting with Windows

Closing the Jarvis window hides it to the **system tray** instead of quitting. Click or double-click the tray icon to reopen the window; right-click the tray icon for **Open Jarvis**, **Start with Windows** and **Quit Jarvis**.

**Settings → Start with Windows** toggles login launch using the Windows login-item API (it also mirrors the checkbox in the tray menu). `npm run shortcuts -- -Autostart` can also add a Startup shortcut, but the Settings toggle is preferred so there is only one entry.

These are development shortcuts tied to the repo location; the signed installer will provide its own shortcuts later.

## Hold-to-talk controls

- **Hold either Ctrl key for 350 ms:** start recording.
- **Keep holding Ctrl while speaking; release it:** finish and transcribe.
- **Press another key while holding Ctrl:** treat it as a normal Ctrl chord and cancel the voice request rather than transcribing it. A quick chord shorter than 350 ms never starts recording.
- **Start talking / Finish & transcribe:** visible-button fallback.
- **Escape while Jarvis is focused** or **Cancel request:** cancel capture/transcription.
- **Pause/Resume, Stop, and Replay:** control spoken output.
- Recording automatically finishes after 60 seconds.

### Technical vocabulary

Open **Settings → Technical vocabulary** to add project names, tool names, file names and code identifiers such as `OpenCode`, `AudioNarrator` or `FFmpeg`. Up to 100 terms are stored locally and included in the OpenAI transcription prompt, which reduces misrecognition of technical words.

The Windows system recognizer does not expose a custom vocabulary, so these hints apply when OpenAI transcription is active. Terms remain useful in the visible transcript and planner even when the local recognizer is used.

### Transcript review and correction

By default, Jarvis runs the transcribed request immediately. You can correct recognition without slowing down every command:

- **Settings → Review transcript before running** shows an editable transcript and waits for **Run** or **Re-record**.
- If a request fails, the transcript card shows **Edit** and **Retry** so you can correct the text and re-plan.
- Editing cancels any in-flight planning or speech first.
- Retry is intentionally hidden after a successful action to avoid accidentally repeating a message or other side effect.

### Errors and slow operations

- Failures are spoken aloud when spoken responses are enabled: “I couldn’t complete that…” followed by the actionable reason.
- The error card offers **Edit transcript**, **Retry**, and **Dismiss** when a transcript is available.
- If planning or execution takes longer than five seconds, Jarvis shows a “Still working” notice instead of looking frozen.
- Cancel remains available during long operations.

### First-run onboarding

A new install opens a three-step setup instead of dropping straight into the main screen:

1. **Welcome** — how hold-to-talk works, what is recorded, and how to cancel.
2. **Folders** — approve at least one workspace root for project and file search.
3. **Providers** — review speech status, optionally save an OpenAI key, and choose whether responses are spoken.

Existing installs are not interrupted on upgrade. Use **Settings → Run setup again** to reopen the setup flow.

### Workspace roots and projects

Open **Settings → Workspace roots** to approve folders Jarvis may search. New installs default to the OS-known Desktop, Documents and Downloads folders rather than user-specific names like `Work` or `projects`. Existing settings are preserved.

Existing installs that predate explicit workspace roots keep the previous `Desktop\Work`, `Desktop\projects` and `Desktop\mobile` folders when those folders exist. Each root is treated as a container whose direct child folders are projects. Add a deeper parent as another root when needed. Jarvis discovers those folders by spoken name. For example, with no pinned project:

- “Open text to audio in VS Code.”
- “Open a terminal in text to audio.”

**Pinned projects** are optional overrides for a custom alias or an editor other than the VS Code default for discovered folders.

The planner never supplies a raw path or command. It supplies a project name; the main process resolves that name under the approved roots, rechecks the folder, and uses canonical discovered data. If several folders match, Jarvis asks which one and shows each path. Say “the second one” or click a candidate. If no exact match exists, it offers up to four similar project names. It never guesses.

Terminal actions only open a terminal at the folder and never run a command.

### Send a Telegram message

Fully explicit commands can send through the already-logged-in Telegram Desktop app—no OAuth or separate token:

- “Open Telegram and DM Alex: This is a test from Jarvis.”
- “Send a message to Alex on Telegram saying I’ll call later.”
- “Tell Alex on Telegram that I’ll call later.”

The adapter uses Windows UI Automation and the current Telegram window. If the intended chat is already active it does **not** search or disturb that chat. Otherwise it uses Telegram contact search, requires an exact display-name match, verifies the active chat title, refuses to overwrite an existing draft, inserts the exact message, and confirms the composer cleared after pressing Enter. It fails closed and claims no success if any verification fails.

A complete explicit command is treated as authorization to send; missing recipient, message body, or platform produces a clarification instead. When no saved alias exists, Jarvis searches Telegram contacts. An exact match proceeds; similar or multiple names produce the same selectable clarification card used for project and app ambiguity. Choosing an entry can be done by click or “the first/second one.”

After a successful send, Jarvis learns a local alias mapping such as `Alex → Telegram → Alex Example`. A later “Tell Alex…” can use that learned platform without repeating it. Contact memory is stored only in Electron's user-data folder, never in the repository. It is learned from interactions; Jarvis does not silently import messaging histories.

### Find and open local files

Within approved workspace roots:

- “Find the file called taxes pdf.”
- “Open my report.pdf.”
- “Locate the folder called invoices.”

Jarvis searches file and folder names with fuzzy token matching, shows a selection card when multiple paths match, and never guesses. The selected path is revalidated in the main process against the approved roots, symlink escapes and executable/script extensions are rejected, then the file or folder is opened through Windows. Default roots for new installs are the OS desktop, documents and downloads folders—not hardcoded user-specific project directories.

Workspace roots remain user-controlled in Settings and in first-run onboarding. Indexed OS-wide search is still planned.

### Type into the active app

Jarvis can hand dictated text to the app that was focused when you made the request, or to a named running app:

- “Type this: The deployment is finished.”
- “Paste this into the active app: Reviewed and approved.”
- “Write this: Next step is the camera calibration.”
- “Type this into Telegram: The deployment is finished.”
- “Paste this into VS Code: Reviewed and approved.”

Before inserting anything, Jarvis shows the exact text, the captured target window, and asks for approval. You can say “approve” or “cancel”, or use the buttons. The confirmation expires after 60 seconds.

On approval, Jarvis restores focus to the captured window, refuses password fields and non-text controls, pastes the text through the clipboard, and verifies that the target control changed when it exposes text for verification. The clipboard is restored afterward.

Jarvis remembers the app that was foreground when you started holding Ctrl. That means you can hold Ctrl in Telegram, dictate the text, approve it after Jarvis appears, and Jarvis will return focus to Telegram before inserting. If you name a target app, Jarvis focuses that running app first and verifies it is the one it will type into.

This is a medium-risk action and is not available for autonomous model selection. If there is no remembered target and no named target app—for example, if the request was started from Jarvis itself—Jarvis fails closed and asks you to try again from the target app.

### Agent runtime

Jarvis is a single tool-using agent, not a phrase matcher in front of a chat model:

- Every turn goes to the model with the full tool list, session memory, long-term memory and read-only grounding tools. The model is called through the OpenAI Responses API with reasoning enabled (`reasoning.effort = low`) so it can reconcile corrections and context before calling a tool.
- The model decides whether to answer, call a tool, or ask one short clarifying question (`ask_user`). It answers stable general knowledge directly and reaches for web tools only for live/current or uncertain information.
- Typed tools are validated in the main process. Risk is enforced by policy and confirmation, not by hiding capabilities from the model.
- One turn can run up to four tool steps. Every result is fed back so the model can verify, retry or explain what happened.
- `find_contacts`, `list_open_windows`, `search_files`, `list_agent_sessions` and `read_last_messages` resolve real names and recent chat context before an action is proposed, so the model never invents a contact, app, session or path.
- Message text is composed in the recipient's perspective: “tell her I love her very much” sends “I love you very much”. When a reply references a previous exchange or an ambiguous pronoun, the agent reads the last three Telegram messages first (read-only, never sends).
- The session remembers the last recipient, app, project, session, file and pending request for 15 minutes. That is what makes “her”, “it”, and a follow-up like “tell her I love her” work.
- If a request is missing a detail, the model asks and the partial request is stored. The next answer completes it instead of starting a new conversation.
- A side-effecting action still passes through the same typed validator, policy engine and confirmation state machine as before; the model never receives raw shell access.

### Short-term and long-term memory

- **Short-term:** the in-process `AgentSession` keeps up to 16 turns, the last 15 minutes, pending request slots, pronouns and the last action result.
- **Long-term:** `MemoryStore` persists to `%APPDATA%\project-jarvis\memory.json` (bounded, local, atomic writes):
  - durable facts, preferences, project decisions and conclusions saved through `remember_memory`,
  - recent turn episodes recorded automatically so “speaking about X, what was your analysis?” can recall earlier work,
  - learned name/spelling aliases from contact lookups and successful sends (for example `Mi Princessa → Mi Princesa`).
- Every turn injects a compact fact summary plus keyword-relevant memories into the prompt. The agent can also call `search_memory` for a deeper recall, and `remember_memory` to store a correction or conclusion explicitly.
- Memory is filesystem-local state, not a cloud vector database. Ask Jarvis to **forget a saved fact** to remove it (`forget_memory`; ambiguous matches ask which one) or to **start a new topic** to clear short-term conversation context (`reset_conversation`; long-term memory stays). Deleting `memory.json` resets all long-term memory. Passwords, API keys and other secrets are never stored.

### OpenCode coding-agent bridge

Jarvis can read and drive the already-authenticated OpenCode desktop app. It uses OpenCode’s own local service through the installed `opencode-cli.exe` for session lookup, sending and reading, and Windows UI Automation only to show or switch the desktop view—no separate login or API key for OpenCode itself:

- “What is OpenCode working on?”
- “Open the Jarvis project in OpenCode.”
- “Open the Markdown document review session in OpenCode.”
- “Tell OpenCode to add an export button.”
- “Send this to my coding agent: add a loading state.”
- “Clear the draft and send this to OpenCode: add the tests.”
- “Read the coding agent’s response.”
- “Choose option two in OpenCode.”

**Project and session targeting** reads the active project and session title, switches through OpenCode’s own Home and Search sessions views, and verifies the resulting active session/project before claiming success. If the requested session is already active or open in a tab, Jarvis switches to it without searching. A project that is already active is reported as already open. Opening a different project prefers its most recent session; if it has none, Jarvis can create a new session from the project row. Project and tab switching work without bringing OpenCode to the foreground; full-history session search types into OpenCode’s own search palette.

**Sending** uses OpenCode’s local HTTP API, so it does not take focus or drive the composer. Empty composers may contain an invisible zero-width placeholder; Jarvis treats that as empty. If a real draft exists, Jarvis refuses to overwrite it and asks for an explicit “clear the draft and send…” command. The draft is cleared through accessibility only after that explicit command, then the prompt is admitted through the API. If the local API is unavailable, Jarvis falls back to the verified composer path.

**Reading** fetches the latest assistant messages through the API and summarizes them with `gpt-6-luna`; that summary is added to the in-memory conversation context so follow-up questions can discuss it. The visible chat is only used as a fallback.

**Option selection** reads the latest assistant message only, requires a numbered, lettered or bulleted list with at least two choices, resolves “first/second”, “A/B”, a number or matching text, and sends the chosen option through the API. It fails closed when the latest turn has no current option list—older transcript bullets are never treated as live options. Submitting an option is an explicit high-risk action.

Session search uses the API’s full session list, so it is not limited to the recent palette. If the requested session is already active or open in a tab, Jarvis switches to it; otherwise it still uses OpenCode’s own search view to bring the session on screen. Claude Code and Cline adapters are still pending.

### Conversation and tutoring

Conversation is the model’s explicit choice, not the fallback for text that failed to match a pattern. When no tool is needed, Jarvis answers directly:

- “Teach me a bit about linked lists.”
- “Give me one concrete example.”
- “Go deeper.”
- “Quiz me.”

The agent keeps short-lived, in-memory context: at most 16 turns, expiring after 15 minutes or when Jarvis restarts, plus the last referenced recipient, app, project, session and file. It does not persist conversation text or audio. Answers are displayed and spoken through the system voice, with the existing stop/replay controls. Talk alone cannot authorize a desktop action; only a typed tool call can, and that still passes validation, policy and confirmation.

### Research on the web

Ask:

- “Search ninja on Google and read its meaning.”
- “Look up the history of ninjas and explain it.”
- “Check today’s weather forecast for Lagos, Nigeria.”
- “Google quantum computing.”

Jarvis queries a search provider behind a swappable interface — no extra browser tab is opened for a lookup or a research job:

- **Tavily** is used when a Tavily API key is saved in **Settings → Tavily web search API key** (encrypted with Windows DPAPI). It returns clean ranked results, snippets and a synthesized answer.
- **DuckDuckGo HTML** is the keyless fallback. It needs no browser or API key and was verified against live Lagos weather results.

`gpt-6-luna` summarizes the provider results when the OpenAI key is configured. Page content is treated as untrusted data and cannot issue desktop actions. If search or summarization is unavailable, Jarvis says so rather than inventing an answer.

### Long-running research

For deep, multi-source or comparative questions, Jarvis starts a background research job instead of a single lookup:

1. Plans 3–5 distinct search queries for the topic.
2. Searches with Tavily (or the DuckDuckGo fallback), deduplicates sources and keeps snippets.
3. Reads up to 6 pages (up to 10 in deep mode), at most 2 pages per domain, extracting readable text.
4. Reflects on coverage gaps and runs up to 2 follow-up queries within the query budget.
5. Synthesizes a markdown report with inline numeric citations plus a short spoken summary. If synthesis fails, it still saves an honest source-list report.
6. Saves the cited report to `%APPDATA%\project-jarvis\research\research-<topic>-<timestamp>.md` and records the conclusion in long-term memory.

Progress is shown in the UI notice area. When the job finishes while Jarvis is idle it speaks the summary; if you are in the middle of another request it leaves a “Research finished” notice instead of interrupting. You can ask for status or cancel by voice. Budgets are bounded (5 minutes, 5 queries/6 pages standard, 8/10 deep, 2 pages per domain).

**Human-in-the-loop checkpoint:** after the first search and reading round, the gap-review step can pause the job (`awaiting_input`) and ask one short question with 2–4 options when there is a genuine fork — for example unclear scope or which alternative to investigate. Jarvis speaks the question (or leaves a notice if busy); your spoken reply is passed back with `answer_research_job`, and the job resumes with that decision included in its reasoning and report context. “Cancel the research” stops it instead. Waiting time does not count against the job’s time budget.

**Sharing results:** ask Jarvis to read the report back, copy it to the clipboard (`copy_text`), or send a summary/report to a Telegram contact (existing `send_message`). Long reports are saved to disk; Jarvis prefers sending a concise summary plus the saved path over flooding a chat.

### Launch or focus apps

Jarvis indexes installed Start Menu shortcuts and lists visible windows:

- “Open Slack.”
- “Launch Cursor.”
- “Switch to Chrome.”
- “Focus Slack.”

The planner supplies an app name, never an executable path or command. Launching resolves only a Start Menu shortcut whose target is an `.exe`; stale auto-updater shortcuts are redirected only to a newer executable in the same install family. Focusing uses a visible window process and never injects keystrokes.

### Open a website

Say:

- “Open localhost:3000 in my browser.”
- “Open localhost colon 3000 in my browser.”
- “Go to example.com.”
- “Visit example.com slash docs.”
- “Open my local dev server on port 3000.” (LLM planner when a key is configured)

Direct URL conventions are normalized locally. With an API key, unresolved action-like phrasing goes to a strict structured-output planner using `gpt-6-luna`; model output is only a proposal and still passes URL validation, the action registry, and policy in the main process. The UI shows the proposed URL and completion/failure before speaking the result. Only `http` and `https` are accepted; credentials in URLs, `file:`, `javascript:`, `data:`, and unknown schemes are rejected. App, project, and terminal commands currently return an explicit unsupported message rather than guessing.

Electron's normal `globalShortcut` API cannot detect modifier-only key releases. On Windows, Jarvis therefore runs a small PowerShell-hosted low-level keyboard hook. It emits only `start`, `finish`, and `cancel` events; it does not log, store, or transmit keystrokes. Other key events are used only to detect Ctrl chords. The hook is process-local, is removed when the helper exits, and never changes Windows keyboard settings.

## System speech and privacy

- **Default speech-to-text:** `System.Speech.Recognition.SpeechRecognitionEngine` with its installed desktop recognizer and a dictation grammar. No network request is made in this mode.
- **Optional cloud speech-to-text:** OpenAI `gpt-transcribe` through the audio transcriptions API. A saved, authenticated key selects this provider automatically. Audio is sent only after the user releases Ctrl.
- **Optional cloud intent planning:** OpenAI `gpt-6-luna` via the Responses API with reasoning decides each turn whether to answer, call a typed tool or ask one clarifying question. Desktop actions require a configured key; transcription and speech still work without one. At current list pricing this is a fraction of a cent per turn.
- Chromium records the microphone. The renderer decodes and resamples the result to mono 16 kHz PCM WAV in memory.
- In local mode, WAV bytes go through stdin to a short-lived PowerShell process using a memory stream. **No audio file is created.**
- **Text-to-speech:** Windows `System.Speech.Synthesis.SpeechSynthesizer` plays through the default audio device using the installed system voice. The app does not use a browser speech engine, remote voice, or TTS credential. Use **Settings → Test system voice** to verify output.
- Settings persist only the speech-output preference. Configured OpenAI and Tavily API keys are stored separately as DPAPI ciphertext. Recordings and audio are never persisted. A local JSONL trace of each turn (transcript, model decision, tool call and result) is written to `%APPDATA%\project-jarvis\logs\agent-trace.jsonl` for debugging; delete that file to clear it. Long-term memory facts and recent turn episodes are stored locally at `%APPDATA%\project-jarvis\memory.json`; delete that file to reset memory. Long-running research reports are saved locally under `%APPDATA%\project-jarvis\research\`.

Windows recognition quality depends on the microphone, language pack, voice, and technical vocabulary. OpenAI is available because the default system engine can be materially less accurate, especially for names and code terms.

## Verify

```powershell
npm run typecheck
npm test
npm run test:daily
npm run build
```

Tests cover request state transitions, recording and transcription cancellation, stale responses, speech controls, conversation context/expiry, provider failures, automatic cloud/local selection, OpenAI request/error mapping, encrypted credential storage, contact/platform memory, ambiguous Telegram contacts, IPC schema limits, URL/project/terminal/app planning, structured tool definitions and hidden-tool rejection, tool-call parsing, bounded follow-up history, onboarding migration, local file search and safe-path rejection, explicit Telegram message parsing, OpenCode status/project/session/option commands, OpenCode local API session lookup/send/read, focus-free send and read fallbacks, draft refusal and explicit draft replacement, latest-message-only option safety, confirmation approval/cancel and expiry handling, transcript review/run/retry, spoken error feedback and slow-operation notices, technical-vocabulary transcription hints, generic text handoff parsing, remembered hold-start target capture and named-app focusing, Playwright research-provider injection, workspace-root discovery, ambiguous-name clarification, similar-folder suggestions, ordinal follow-up selection, policy/execution, unsafe URL rejection, safe daily workflow scenarios, and the Windows provider with a mocked process runner. Telegram sending was also verified live with a clearly labeled test message to a consenting test contact through the logged-in desktop app. OpenCode status, project/session switching, draft refusal and clear-and-send were verified live against the running desktop app; the test prompt asked the agent to reply "OK" without modifying files. Generic text handoff was verified live in two modes: inserting into the remembered foreground app, and focusing a named Notepad window while Jarvis itself was foreground. Both test tabs were closed without saving. Real Windows integration opened the discovered `Desktop\work\text-to-audio` folder in VS Code and launched a terminal at a tested project folder. The Windows TTS helper has also been launched directly and verified to play and emit its completion event. Native hold-Ctrl events and real `System.Speech` have also been smoke-tested end to end using a locally spoken test phrase captured by the microphone; no mock server or API was involved. The synthetic phrase was recognized imperfectly, so automated/process checks do not substitute for a real-voice accuracy test. Real OpenAI calls require your key and network access.

For real foreground-app checks, use [docs/daily-workflow-checklist.md](./docs/daily-workflow-checklist.md). The checklist is manual by design: standalone PowerShell harnesses that inject keys, send clipboard input or start/stop windows are frequently quarantined by antivirus heuristics. The mocked daily scenario suite covers the planning/execution paths safely.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the platform trade-offs and security boundaries, and [TODO.md](./TODO.md) for the roadmap and remaining MVP gaps.

## Known limitations

- The system recognizer and hold-only global hotkey are currently Windows-only. The visible voice button remains available if the hook cannot start.
- The default recognizer on this machine is en-US; arbitrary language selection is intentionally not exposed until installed-recognizer selection is implemented.
- OpenAI transcription is usage-billed, and a network/authentication failure does not automatically hide behind Windows speech while a key is configured; the error is shown so a bad key or quota is visible.
- Recognition quality and audible speaker quality still need a human daily-use test.
- No production installer/auto-updater is configured. Packaging must include both files under `resources/windows/`.
- macOS hold-Command support would need a separate native adapter.
- The tool loop is deliberately capped at four steps per turn. Every step still passes through typed validation and policy; medium/high-risk steps can require confirmation.
- Desktop actions require an OpenAI API key because the model now chooses the tools. Without a key, transcription and speech still work, but Jarvis cannot plan an action.
- General file opening by model-selected path is refused unless the path came from `search_files` or an explicit user command.
- The legacy regex planner is still present in `actions.ts` as internal, test-covered code but is no longer reachable from the app; removing it is the next cleanup step.
- Long-term recall uses a local keyword/token index plus a prompt summary, not embeddings. A paraphrase sharing no words with the earlier episode may need an explicit `search_memory` query.

## Next smallest step

Finish Milestone 3: run a repeatable daily workflow test across foreground apps. After that, the post-milestone work includes the general research-output workflow, Claude Code/Cline adapters, short-term task context, and SQLite-backed memory. Arbitrary terminal commands and shell execution remain separate higher-risk capabilities.
