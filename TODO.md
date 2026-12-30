# Project Jarvis — TODO and roadmap

Updated: 2026-12-06

Legend:

- `[x]` implemented and verified
- `[~]` partially implemented or needs real-world validation
- `[ ]` not implemented

## Original brief audit

### Milestone 0 — Repository and platform assessment

- [x] Inspected the empty repository and selected Electron over Tauri
- [x] Documented Windows capabilities and limitations
- [x] Defined provider and desktop-adapter boundaries
- [x] Documented architecture and security constraints

### Milestone 1 — Voice interaction loop

- [x] Desktop app launches
- [x] Global hold-Ctrl shortcut works
- [x] Microphone capture and transcription
- [x] Transcript, processing and error states
- [x] Cancel recording/transcription
- [x] System TTS with pause, stop and replay
- [x] Real Windows STT/TTS fallbacks
- [x] OpenAI transcription when configured

### Milestone 2 — Safe desktop actions

- [x] Typed action schema and structured planning
- [x] Action registry and policy engine
- [x] Open validated HTTP(S) URLs
- [x] Open installed apps from Start Menu shortcuts
- [x] Focus running app windows
- [x] Open project folders in VS Code/Cursor/Windsurf
- [x] Open terminal at a project directory without executing a command
- [x] Visible action, result and failure states
- [x] Ambiguity and failure tests
- [x] Workspace-root project discovery and pinned projects
- [x] Clarification selection for projects, apps and Telegram contacts
- [x] Search/resolve/open files and folders by spoken name within approved workspace roots
- [~] Generic opening of validated files/folders outside approved roots
- [x] Generic text insertion into the currently focused field, with preview and approval
- [x] General confirmation state machine with pending-action expiry for medium/high-risk operations

### Milestone 3 — Developer workflow polish

- [x] Technical vocabulary transcription with user-managed terms for cloud STT
- [x] Configurable project aliases/workspace roots
- [x] Generic clipboard/text handoff to the active application, with target capture, preview and approval
- [x] Remember the hold-start target window and focus named running apps for text handoff
- [x] Editable transcript review, Run/Re-record, and retry after failure
- [x] Latency and error feedback improvements: spoken failures, slow-operation notice, Edit/Retry in the error card
- [x] Repeatable daily workflow verification: safe mocked scenario suite plus a manual foreground-app checklist (avoids AV-flagged automation harnesses)

### Milestone 4 — External workflows

- [x] First external integration: Telegram Desktop through Windows UI Automation
- [x] Explicit Telegram message sending
- [x] Telegram contact search, ambiguity clarification and learned alias/platform memory
- [x] Browser research: open Google, read result page, summarize and speak

### Original developer workflows

- [x] Workflow 1: open a project in VS Code
- [x] Workflow 2: open a terminal in a project without running a command
- [x] Workflow 3: dictate an idea into OpenCode through the verified composer handoff
- [x] Workflow 4: display and speak a response with stop/replay

### MVP acceptance criteria

- [x] Push-to-talk implemented globally; needs broader foreground-app testing
- [x] Accurate transcription with an easy correction/retry path
- [x] Open project, terminal and URL
- [x] No arbitrary shell execution
- [x] Speak response and stop immediately
- [x] Clarification for known ambiguous project/app/contact actions
- [x] Visible actionable errors and no false success claims
- [x] Visible microphone state, user-initiated recording and cancellation

## Tooling and productization

- [x] Unified agent runtime: one model loop over typed tools, session state and grounding tools
- [x] Session memory: pending request slots, pronoun resolution, last recipient/app/project/session/file
- [x] Read-only grounding tools: `find_contacts`, `list_open_windows`, `search_files`, `list_agent_sessions`, `read_last_messages`
- [x] Recipient-perspective message composition and last-3-message Telegram context for reply/pronoun resolution
- [x] Model planning through the Responses API with reasoning enabled (`reasoning.effort = low`)
- [x] Long-term memory store (`userData/memory.json`): durable facts, spellings/aliases, turn episodes, `search_memory`/`remember_memory`
- [x] “Forget that” voice command (`forget_memory`, asks when ambiguous) and `reset_conversation` new-topic control
- [ ] Memory management UI, export, and optional embedding/hybrid recall for paraphrases
- [x] Local JSONL turn trace at `userData/logs/agent-trace.jsonl` for debugging model/tool decisions
- [x] Removed the plan/conversation fork from the app IPC surface; every request uses the agent runtime
- [ ] Delete the legacy regex planner internals in `actions.ts` and port their remaining tests to the agent surface
- [x] Portable file search/resolution within approved roots
- [x] Playwright browser extraction using installed Chrome/Edge
- [x] Swappable search-provider interface
- [x] General `ToolRegistry` with structured LLM tool calls and a bounded multi-step loop
- [x] First-run onboarding for workspace roots and speech/provider setup
- [x] Tavily web search provider (DPAPI-encrypted key in Settings) with keyless DuckDuckGo HTML fallback
- [ ] Additional search providers (Brave, Exa, SearXNG)
- [ ] Browser result navigation and page-reading tools beyond search summaries
- [ ] First-run OS permission checks and repair guidance
- [ ] Local CLI/server API adapters for OpenCode and Claude Code
- [ ] SQLite persistent memory with FTS and task summaries

## Post-milestone workflows — extensions

These are extensions beyond the original MVP milestones.

- [~] **General research workflow** — research is not Telegram-specific
  - [x] Research a topic and speak the answer without sending anything
  - [x] Long-running background research loop: multi-query planning, page reading, gap reflection, cited synthesis
  - [x] Save the cited report to a markdown file under `userData/research/` and summarize it into long-term memory
  - [x] Visible progress updates, cancellation tool, and spoken completion announcement when idle
  - [x] Human-in-the-loop checkpoint: pause at a genuine fork, ask one question with options, resume from the spoken answer
  - [~] Show source titles and links (included in saved report and status; not yet in the voice reply)
  - [x] Copy the research summary/report to the clipboard (`get_research_report` + `copy_text`)
  - [~] Hand a research summary/report to Telegram through the existing `send_message` (dedicated draft/approval flow not yet built)
  - [ ] Show generated content for approval before sending or saving
- [ ] Generic messaging adapter beyond Telegram
- [x] Short-term task context
  - [x] Remember the current task, latest research result, selected recipient and pending draft
  - [x] Expire context automatically
  - [x] Support references such as “send that,” “tell him,” and “read it again”
- [~] Typed multi-step workflow engine
  - [x] Bounded low-risk tool loop with prior-step results, duplicate rejection and a three-step cap
  - [ ] Predefined high-risk workflow templates with explicit approval
  - [ ] Sequential steps, dependency outputs, cancellation, timeout and fail-closed behavior
  - [ ] Visible per-step progress

## Next — coding-agent bridge (highest priority after conversation)

- [ ] Define a `CodingAgentAdapter` interface:
  - Open project and agent panel
  - Focus the real composer
  - Insert text safely
  - Send only on explicit intent
  - Read the latest response
  - Select an option
- [x] OpenCode adapter
  - [x] Locate and verify the Prompt composer
  - [x] Refuse to overwrite existing drafts
  - [x] Treat the invisible zero-width composer placeholder as empty
  - [x] Send explicit prompts and verify the composer cleared
  - [x] Clear-and-send after an explicit draft-replacement command
  - [x] Read the latest response/options through accessibility
  - [x] Read active project/session/working status
  - [x] Open/switch projects inside OpenCode with verification
  - [x] Check the active session and open tabs before searching
  - [x] Open/switch visible recent sessions with verification
  - [x] Search the full session history when a session is not in the recent list
  - [x] Use the authenticated local OpenCode API for focus-free session lookup, send and read
  - [x] Fail closed when the latest turn has no current option list
  - [x] Submit a selected numbered/lettered/text option through the send path
  - [x] Add the response to short-term conversation context
- [ ] Claude Code inside VS Code adapter
- [ ] Cline inside VS Code adapter
- [x] Read agent questions and options through accessibility (OpenCode)
- [ ] Add screenshot/vision fallback only where accessibility is insufficient
- [x] Discuss options conversationally, then submit the chosen option
- [ ] Preserve coding-agent conversation context between voice turns

## Conversation and tutoring mode

- [x] Conversation is now the model's explicit decision, not a fallback for unmatched text
- [x] Short-term in-memory conversational memory (16 turns, 15-minute expiry) plus referenced entities
- [x] “Teach me about linked lists” with paced sections
- [x] Follow-ups: “go deeper,” “give an example,” “next,” “quiz me”
- [x] Stop/replay controls; “continue” works through conversation context
- [ ] Optional automatic web research when current knowledge is insufficient
- [x] Explicit reset/new-topic conversation control (`reset_conversation`; clears short-term context only)

## Original MVP gaps

- [x] Editable transcript and “retry request” before execution
- [x] Generic `type_text`/clipboard handoff with explicit target and preview
- [x] First-run workspace-root onboarding for new users
- [ ] OS search index integration for indexed machine-wide discovery
- [ ] Validated file/folder opening outside workspace roots
- [ ] Medium/high-risk confirmation UI with action-bound, expiring approval
- [x] User-managed technical vocabulary and project names
- [ ] Cross-application daily-use reliability tests
- [ ] Stronger proof that global hold works reliably over many foreground apps

## Reliability and operations

- [ ] Windows installer, app identity and signed executable
- [x] Desktop and Start Menu launcher shortcuts (`npm run shortcuts`), optional Startup shortcut with `-Autostart`
- [x] System tray: close hides the window; tray menu opens, toggles Start with Windows, and quits
- [x] Settings toggle for Start with Windows (Windows login-item API)
- [ ] Clean update path
- [ ] Integration tests for Telegram, TTS, app launching and window focus
- [ ] Recovery when an application changes its accessibility tree
- [ ] Contact-memory management UI, export and reset
- [ ] Research source citations and better page extraction
- [ ] Action/task history that does not retain raw audio or sensitive transcripts by default

## Cross-platform

- [ ] Extract explicit platform interfaces from the Windows adapters
- [ ] macOS adapters for hotkey, STT, TTS, apps, windows and terminals
- [ ] Linux adapters for hotkey, STT, TTS, apps, windows and terminals
- [ ] Platform-specific messaging automation feasibility review
- [ ] Real testing on macOS and Linux before claiming support

## Post-milestone backlog — general automation

Review these only after the original milestones are complete. They are not part of the current MVP scope.

- [ ] Window and app primitives
  - [ ] List visible windows and processes
  - [ ] Focus a specific window
  - [ ] Gracefully close an app or window, with confirmation for unsaved work
  - [ ] Minimize, maximize and restore windows
- [ ] OpenCode session management
  - [ ] Archive a session through the local API
  - [ ] Delete a session through the local API with explicit confirmation
- [ ] Browser control
  - [ ] Bring an existing Chrome/Edge tab into view by title (best effort through UI Automation)
  - [ ] Managed browser profile with Playwright for deterministic tab, navigation and click control
  - [ ] Enumerate and switch tabs in the managed browser
- [ ] Editor and file control
  - [ ] Open a specific code file in VS Code/Cursor/Windsurf
  - [ ] Jump to a line and column using the editor CLI
  - [ ] Open a diff or reveal a file in the existing editor window
- [ ] Generic input primitives
  - [ ] Type or paste text into the focused control with a preview
  - [ ] Clipboard read/write with user-visible content
  - [ ] Accessibility-based click and key-chord actions behind confirmation
- [ ] App adapters
  - [ ] VS Code CLI/extension adapter
  - [ ] Claude Code and Cline adapters
  - [ ] Additional messaging/browser providers
- [ ] Last-resort fallback
  - [ ] Screenshot/vision computer-use only for apps without usable accessibility, behind explicit approval
