# Daily workflow checklist

Use this once per release, after dependency updates, or before changing desktop automation. It exercises the real Windows workflows that the mocked scenario suite cannot.

Run the safe automated scenarios first:

```powershell
npm run test:daily
```

Then perform the manual checks below.

## Preconditions

- Jarvis is running from a production build.
- A target app with a text field is available (Notepad is fine).
- A disposable project folder exists.
- Use a consenting test contact for Telegram. Do not use a real production conversation.
- Do not run the text-handoff checks against a chat or document with unsaved work you care about.

## Checks

- [ ] **Hold-Ctrl from another app** — focus Notepad or VS Code, hold Ctrl, speak, release. Jarvis records without taking focus and transcribes.
- [ ] **Spoken response and stop** — ask a short question. Jarvis speaks; Stop interrupts immediately; Replay works.
- [ ] **Open app** — “Open Notepad.” The app launches or focuses.
- [ ] **Focus app** — switch away, then “Focus Notepad.” The correct window comes forward.
- [ ] **Open project** — “Open the `<project>` project in VS Code.” The correct folder opens.
- [ ] **Open terminal** — “Open a terminal in `<project>`.” The terminal opens at the project directory; no command runs.
- [ ] **Open URL** — “Open example.com.” The default browser opens the normalized HTTPS URL.
- [ ] **File search** — “Find the file called `<name>`.” Jarvis either opens it or asks which match.
- [ ] **Ambiguity** — use two similarly named folders/files. Jarvis shows candidates and accepts “the second one.”
- [ ] **Transcript review** — enable **Settings → Review transcript before running**. Speak a command, correct the text, press Run. The corrected text is planned.
- [ ] **Retry after failure** — force an unsupported/failed request. Jarvis speaks the error and shows Edit transcript / Retry / Dismiss.
- [ ] **Text handoff preview** — focus Notepad, say “Type this into Notepad: daily workflow check.” Confirm the target and exact text, then approve. The text appears; Jarvis does not claim success if the control did not change.
- [ ] **Text handoff cancel** — repeat and say “cancel.” Nothing is inserted.
- [ ] **Text handoff target** — focus Jarvis, then say “Type this into Notepad: target check.” Jarvis focuses Notepad before inserting.
- [ ] **Telegram explicit send** — send a clearly labeled test message to the consenting test contact. Verify the exact chat and message.
- [ ] **Telegram ambiguity** — use an ambiguous contact name. Jarvis asks which contact; “the first one” selects it.
- [ ] **OpenCode status** — “What is OpenCode working on?” Reports project, session and working state.
- [ ] **OpenCode send/read** — use a disposable session. Send a harmless prompt, read the response, then confirm the session remains coherent.
- [ ] **OpenCode draft safety** — put a draft in the composer. A normal send must refuse; “clear the draft and send…” must replace it only after the explicit command.
- [ ] **Research and speak** — “Search `<topic>` on Google and read its meaning.” Jarvis opens the search, summarizes and speaks; no message is sent.
- [ ] **Research correction** — interrupt speech, replay, and confirm the answer remains readable.
- [ ] **Slow operation** — start a research or OpenCode request; after five seconds the “Still working” notice appears, then clears.
- [ ] **Cancel** — press Esc during recording, planning, execution and speech. Each returns to idle without a false success.

## Recording results

| Date | Build/commit | Windows version | Passed | Failed | Notes |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |

For failures, record:

- The exact spoken command
- The app/window that had focus
- Whether the transcript was correct
- The action/error shown
- Whether Edit/Retry recovered it

## Why this is manual

A standalone PowerShell harness that injects keys, sends clipboard input and starts/stops windows is frequently quarantined by antivirus heuristics as `IDP.Generic`. That is why the repeatable suite uses mocked workflow scenarios, and the real foreground-app checks stay manual.
