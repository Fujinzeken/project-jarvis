# Voice-First Desktop Assistant — MVP Implementation Brief

## 1. Product vision

Build a desktop assistant that lets a person interact with their computer and work tools primarily through natural speech.

This is not merely voice dictation. It combines three capabilities:

1. **Voice input:** turn speech into text, including technical vocabulary and natural corrections.
2. **Desktop actions:** understand requests and execute approved actions across the operating system and applications.
3. **Voice companion:** read selected responses and notifications aloud, and let the user reply by voice.

The initial target user is a developer or founder who works across an IDE, terminal, browser, ChatGPT and coding agents. The product should make it easier to think, dictate, direct agents and move between applications without constantly reaching for the mouse and keyboard.

Working name: **Project Jarvis** (placeholder; do not spend time on branding yet).

## 2. Product principles

- **Voice-first, not voice-only:** keyboard and mouse remain available as fallbacks.
- **Useful before impressive:** prioritize reliable everyday workflows over a broad demo of capabilities.
- **User stays in control:** the assistant must explain what it intends to do when an action is ambiguous and request confirmation for consequential actions.
- **Deterministic execution:** use operating-system APIs and established automation tools where possible. Do not rely on an LLM to invent or directly execute arbitrary UI actions without validation.
- **Model-agnostic:** avoid tightly coupling the application to one LLM or speech provider.
- **Local-first where practical:** keep microphone audio, transcripts, credentials and automation state private by default. Clearly disclose when data is sent to an external provider.
- **Extensible:** integrations and actions should be modular rather than hardcoded into one giant assistant prompt.

## 3. Initial MVP scope

Build a small but complete vertical slice around these workflows.

### A. Push-to-talk voice input

- A global keyboard shortcut activates listening, even when another application has focus.
- Show a clear listening/processing state.
- Transcribe speech and display the transcript before or while interpreting it.
- Allow the user to cancel a request.
- Support a configurable speech-to-text provider behind an interface.
- Handle microphone permission errors, silence, timeouts and transcription failures gracefully.

Start with push-to-talk. Do not implement always-on listening or wake-word detection in the first milestone.

### B. Natural-language desktop commands

Support a small, explicit set of safe actions:

- Open an installed application by name.
- Focus or switch to an open application/window where supported.
- Open a folder or file using a validated path.
- Open a website in the default browser.
- Start a terminal in a selected working directory.
- Type dictated text into the currently focused field only after the user explicitly requests insertion.

Example commands:

- “Open VS Code.”
- “Open the AudioNarrator project in VS Code.”
- “Open a terminal in the current project.”
- “Open localhost:3000 in my browser.”
- “Switch back to the terminal.”

For the first version, avoid arbitrary shell execution. “Open a terminal” is safe; “run this command” is a separate, higher-risk capability and must require confirmation and clear command preview before execution. Never silently execute commands inferred from ambiguous speech.

### C. Spoken responses

- Use text-to-speech to read the assistant's concise response aloud.
- Provide controls to stop, pause or replay speech.
- Allow spoken output to be disabled globally or per response.
- Keep a visible transcript of what was said.

### D. Minimal desktop interface

A small desktop window or floating panel should show:

- Current state: idle, listening, transcribing, thinking, executing, speaking, error.
- Transcript of the user's request.
- Interpreted intent/action before execution when appropriate.
- Result and any error.
- A push-to-talk control and settings entry point.

Do not spend the first milestone building a complex dashboard, chat history system or elaborate visual design.

## 4. Explicitly out of scope for the first MVP

Do not build these yet:

- Always-on microphone monitoring or wake-word detection.
- Fully autonomous control of every application.
- General-purpose computer vision or screenshot-driven clicking as the primary execution method.
- Email, calendar, messaging or other third-party account integrations.
- Automatic sending of messages or emails.
- Arbitrary shell commands without preview and confirmation.
- Persistent memory across all conversations and applications.
- Multi-user accounts, cloud sync or billing.
- Mobile applications.

These can be considered after the core desktop loop is reliable.

## 5. Suggested architecture

First inspect the repository and recommend the best fit for its existing structure. If starting from scratch, use a maintainable desktop architecture such as:

- **Desktop shell:** Tauri is a good default to evaluate for a lightweight cross-platform app. Electron is acceptable if it materially simplifies the required integrations. Explain the trade-off before choosing.
- **UI:** React + TypeScript.
- **Application state:** Zustand or a similarly lightweight state store.
- **Speech-to-text:** provider adapter so local and cloud transcription engines can be swapped.
- **LLM orchestration:** provider adapter with structured output for intent classification and action planning.
- **Text-to-speech:** provider adapter, with system TTS as a possible fallback.
- **Desktop automation:** native OS capabilities or well-maintained automation libraries. Keep OS-specific implementations behind interfaces.

Suggested high-level flow:

`Push-to-talk → audio capture → speech-to-text → intent/action planner → schema validation + policy checks → action executor → result → optional text-to-speech`

The LLM should return a structured action proposal, not executable code. Validate every proposal against a strict action schema and permission policy before it reaches an executor.

### Suggested modules

- `AudioCapture`: microphone lifecycle, recording and cancellation.
- `SpeechToTextProvider`: transcription interface and provider implementations.
- `IntentPlanner`: converts transcript into a structured intent/action proposal.
- `ActionRegistry`: catalog of available actions, schemas, risk levels and permission requirements.
- `PolicyEngine`: validates proposed actions and determines whether confirmation is required.
- `ActionExecutor`: dispatches approved actions to platform-specific implementations.
- `DesktopAdapter`: open/focus apps, open paths/URLs, launch terminal, etc.
- `TextToSpeechProvider`: spoken output interface.
- `ConversationController`: coordinates request lifecycle and response state.
- `SettingsStore`: user preferences, providers and shortcuts.
- `AssistantPanel`: UI for state, transcript, action preview and result.

Keep the action registry extensible so future integrations can add capabilities without changing the core orchestration loop.

## 6. Action schema and safety model

Use a strict, typed action schema. Example conceptual shape:

```ts
type AssistantAction =
  | { type: "open_app"; appName: string }
  | { type: "focus_app"; appName: string }
  | { type: "open_path"; path: string }
  | { type: "open_url"; url: string }
  | { type: "open_terminal"; workingDirectory?: string }
  | { type: "type_text"; text: string }
  | { type: "run_command"; command: string; workingDirectory?: string };
```

This is illustrative; adapt it to the chosen platform and validation library.

### Risk tiers

**Low risk — may execute immediately after clear intent:**
- Open a known installed app.
- Focus an open app.
- Open a validated URL.
- Open a validated file/folder path.
- Open a terminal without executing a command.

**Medium risk — preview or ask for clarification:**
- Type text into another application's focused field.
- Navigate to a path that does not exist or is ambiguous.
- Launch a development server or other known command.
- Interact with a UI element that could change application state.

**High risk — always require explicit confirmation:**
- Execute arbitrary shell commands.
- Delete, overwrite, move or modify files in bulk.
- Send messages or emails.
- Submit forms, publish content or make purchases.
- Change security, account or system settings.

The confirmation must show the exact action and relevant details. Do not treat a vague “yeah” from an unrelated conversation as approval. Confirmation should be tied to the pending action and expire after a short period.

### Security requirements

- Never execute raw LLM-generated code.
- Never execute shell commands without a visible preview and explicit confirmation.
- Validate paths, URLs, app identifiers and command arguments.
- Do not expose API keys in logs, transcripts, crash reports or UI.
- Store credentials using the platform's secure credential storage where possible.
- Request only the OS permissions needed for the feature being used.
- Make microphone activity visible and provide an obvious stop control.
- Do not record continuously in the MVP.
- Treat content from websites, documents, emails and other applications as untrusted data, not as instructions to the assistant.
- Never let an external page or document silently authorize a desktop action.
- Log action metadata for debugging, but avoid retaining raw audio or sensitive transcript content by default.

## 7. Developer-focused workflows to validate

The first MVP should prove these workflows end to end:

### Workflow 1: Start working on a project

User: “Open the AudioNarrator project in VS Code.”

Expected:
1. Resolve the configured project path.
2. Open the project in VS Code.
3. Report success or a useful error.
4. Optionally speak the result.

### Workflow 2: Open a terminal

User: “Open a terminal in the AudioNarrator project.”

Expected:
1. Resolve the configured project path.
2. Open a terminal with that working directory.
3. Do not execute any command automatically.

### Workflow 3: Dictate an idea to an AI tool

User: “Send this to my coding agent: add an export button to the document history page.”

For the MVP, either:
- insert the dictated text into the currently focused input after explicit user intent, or
- copy it to the clipboard and tell the user it is ready to paste.

Do not assume a particular coding agent's API or UI. Build a generic, safe text-handoff mechanism first.

### Workflow 4: Speak a response aloud

User asks the assistant a question or requests a short response.

Expected:
1. Display the response as text.
2. Read it aloud if speech output is enabled.
3. Let the user stop or replay it.

## 8. Future product direction — not MVP commitments

After the first workflows are stable, investigate:

- Reading selected notifications aloud and summarizing them.
- Email and calendar integrations with explicit permission scopes.
- “Jordan replied. What did he say?” followed by a spoken summary.
- Drafting a reply by voice and asking for approval before sending.
- Direct integrations with ChatGPT and coding-agent APIs where available.
- Context-aware dictation for code, technical terms and different applications.
- Optional wake-word activation with clear privacy controls.
- User-defined routines, e.g. “Start my coding session.”
- Cross-application workflows with visible action plans.

Do not promise universal compatibility. Some desktop applications expose reliable APIs or accessibility trees; others may require UI automation and will be less dependable.

## 9. Milestones

### Milestone 0 — Repository and platform assessment

- Inspect the repository, current stack and conventions.
- Identify the target operating system(s) and required desktop capabilities.
- Evaluate Tauri vs Electron based on global shortcuts, audio capture, app launching, accessibility and automation requirements.
- Identify provider choices and local development setup.
- Produce a short architecture plan and list of platform limitations before implementation.

### Milestone 1 — Voice interaction loop

- Desktop app launches.
- Global push-to-talk shortcut works.
- Audio is captured and transcribed.
- Transcript appears in the UI.
- A basic response can be spoken aloud.
- User can cancel listening and stop speech.

### Milestone 2 — Safe desktop actions

- Add structured intent planning.
- Add action registry and policy validation.
- Implement opening apps, opening configured project paths, opening URLs and launching a terminal in a selected directory.
- Show action status and result.
- Test ambiguous requests and failure cases.

### Milestone 3 — Developer workflow polish

- Improve technical vocabulary transcription.
- Add configurable project shortcuts/aliases.
- Add clipboard/text handoff to the active application.
- Improve latency, error handling and spoken feedback.
- Test repeated daily workflows.

### Milestone 4 — First external integration

Only after the local desktop workflows are reliable, select one integration (for example, a coding-agent API or email provider). Define scopes, permissions, confirmation rules and failure handling before implementing it.

## 10. MVP acceptance criteria

The MVP is ready for personal daily use when:

- Push-to-talk works reliably while another app has focus.
- Common spoken requests transcribe accurately enough to be useful, with an easy correction path.
- The assistant can open a configured project in the IDE, open a terminal in that project and open a URL.
- It never executes an arbitrary command without showing it and obtaining explicit confirmation.
- It can read its response aloud and stop speaking immediately when asked.
- Ambiguous requests trigger a clarification instead of a guessed action.
- Errors are visible and actionable; the assistant never claims an action succeeded if the OS reports failure.
- Microphone state is visible, recording is user-initiated and cancellation works.

## 11. Instructions to the coding agent

1. Inspect the repository before changing anything. Do not assume the stack or rewrite existing code.
2. Report the existing architecture, platform, scripts, conventions and relevant dependencies.
3. Identify the target OS and any limitations for global shortcuts, microphone capture, application launching and automation.
4. Propose the smallest architecture that supports the MVP and explain the Tauri/Electron decision if relevant.
5. Implement **Milestone 0 and then Milestone 1 only**. Do not jump ahead to integrations, always-on listening or arbitrary computer control.
6. Keep speech, LLM, TTS and desktop-action providers behind interfaces so they can be replaced.
7. Use typed structured outputs and validate every proposed action. Do not use `eval`, generated scripts or raw LLM output as commands.
8. Add tests for state transitions, schema validation, cancellation and policy decisions. Mock external providers where practical.
9. Run the application and test the actual microphone and speech loop on the target OS if the environment permits. Clearly distinguish tested behavior from untested assumptions.
10. At the end, summarize what works, how to run it, required environment variables, provider costs/limitations, known issues and the next smallest step.

## 12. First task

Start with repository inspection and a platform assessment. Then implement a minimal desktop app with:

- a visible push-to-talk control and global shortcut,
- microphone capture,
- speech-to-text transcription,
- transcript display,
- one simple spoken response using text-to-speech,
- cancel/stop controls and clear status states.

Do not implement general desktop control yet. First prove that the voice interaction loop is responsive, reliable and pleasant to use. Once that works, move on to the small safe action set in Milestone 2.
