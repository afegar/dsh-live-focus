# Live focus

Only the conversation the person is looking at may drive the desktop.

## What it changes

DeepSeek Harness may have several conversations running: a long turn you left
running, a scheduled task, a goal round, an Agent Team member. Each can call
desktop-control tools. This bundle puts a monotonic guard in front of them, so a
conversation you are not watching cannot move the mouse, click windows or type
into your applications.

It never grants permission. It only refuses calls that would otherwise be
allowed, which is why it cannot widen what an agent can do.

## How the Host learns the open conversation

The Web client registers a zero-size entry in the session-scoped
`conversation.composer.dock` slot. The slot hands it the bound `sessionId`. When
the entry mounts it reports that identity to the Host; when you switch
conversations the entry unmounts and reports an empty identity, and the new
conversation's entry reports itself. Reports carry a monotonic sequence number,
so a late cleanup can never overwrite a newer conversation.

## How a call is judged

1. `enabled` is false: nothing is judged.
2. The tool name does not start with a configured prefix: not a desktop call.
3. No conversation has been reported yet: `unknownActive` decides (`allow` by
   default, so a fresh profile keeps working).
4. The calling conversation is the reported one: allowed.
5. `allowChildSessions` is on and the caller's session has the reported one as
   `parentSession`: allowed.
6. Anything else: denied with an explanation that tells the model to ask the
   person to switch conversations, or to finish the work without the desktop.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | turns the gate off without uninstalling |
| `toolPrefixes` | `["mcp__wincu__", "human_"]` | tool-name prefixes treated as desktop control |
| `unknownActive` | `"allow"` | before any report: `allow` or `deny` |
| `activeTtlMs` | `0` | age in ms after which a report stops being trusted |
| `allowChildSessions` | `false` | allow a subagent of the active conversation |
| `typingCharsPerSecond` | `7.5` | default `human_type` speed |
| `typingShortMs` | `1600` | target duration for short text |
| `typingLongMs` | `5500` | target duration for long content |
| `typingShortTextLimit` | `24` | characters below which text counts as short |
| `returnToHarness` | `true` | bring the DSH window back to the front after cleanup |

## Human-like input

The bundle also owns a persistent Windows PowerShell helper
(`scripts/windows-input.ps1`) that performs real pointer and keyboard input
through `SendInput`. It never uses background window messages or the clipboard.

Everything ships as two tools: `human_action` and `human_cleanup_windows`.

| `action` | Effect |
| --- | --- |
| `position` | reads the pointer position in physical screen pixels |
| `move` | follows a cubic Bezier path with a perpendicular bow, eased timing and a small tremor |
| `click` | moves, settles 90-210 ms, presses, holds 55-125 ms, releases; `count: 2` double-clicks |
| `type` | one Unicode key event per character at an even cadence, real Enter for newlines |
| `key` | presses one virtual key for about 25 ms |
| `goto` | selects the address bar, types a URL visibly, presses Enter, waits and returns the landed title |
| `status` | reports the active conversation and the allow/deny counters |

`action:"type"` accepts `x`/`y`: the pointer visibly travels to that point (about
520 ms), clicks it, waits until the focused element is really an input (UIA
Edit/Document/TextPattern, with the I-beam cursor as a fallback), and only then
types. Typing runs at an even cadence for a target duration: about 1.6 s for
short text and 5.5 s for longer content (`typingShortMs`, `typingLongMs`,
`typingShortTextLimit`), so the process is visible from the first key to the
last instead of appearing at once.

Requests travel as ASCII-escaped JSON lines, so no character depends on a code
page. The helper process starts on first use, is reused across calls, and is
disposed with the plugin. Because these tools use `human_`, the gate covers them
under the default prefixes.

## Turn cleanup

Each turn records the windows that exist when it starts. When the turn ends the
plugin puts away the windows the turn opened or touched:

| `cleanupAfterTurn` | Effect |
| --- | --- |
| `minimize` (default) | minimize every target; the desktop is clear and nothing is lost |
| `close` | close the windows that appeared during this turn with `WM_CLOSE`; windows that existed before the turn are only minimized |
| `off` | do nothing |

The cleanup runs only for the conversation on screen, never for a background
conversation. It skips the DSH window, shell and desktop windows, and windows
without a title, and handles at most 12 windows per turn. `cleanupOnlyTouched`
restricts the targets to windows the agent actually clicked or typed into.
`human_cleanup_windows` runs the same pass on demand.

A window the human tools put the pointer into is remembered even if the plugin
reloaded mid-turn and lost the baseline, so a touched window is still minimized
at turn end. `human_action {action:"status"}` reports `turnStarts` and `turnEnds` so the
event wiring is observable.

After putting the windows away, the plugin brings the DeepSeek Harness window
back to the front (`returnToHarness`), so the turn ends where the person was
looking.

## Status endpoint

`GET /api/live-focus/active` returns the live snapshot: the reported
conversation, its report time, and the allowed/denied counters. This is the
quickest way to check that the client half is reporting.

## Known limitations

- One report per page. Two browser windows reporting at once keep the newest
  report; there is no per-window arbitration.
- The route has no DSH access check of its own. It requires the
  `x-live-focus: 1` header on POST, which turns a cross-origin request into a
  preflighted one and keeps ordinary web pages from writing it.
- A blank or new session renders no conversation, so no report arrives and
  `unknownActive` decides.
- Denials are model-facing text, not an interactive prompt.
- The Host half needs the tool registry; the client half is only active in the
  Web surface (it is inert on other surfaces).


## 0.8.0 file-driven control

The plugin registers no tools (0 tokens per request). The conversation writes
`job.json` (`{id, actions}`) into `controlDir`; the plugin executes the actions
in order and writes `result.json`. Actions: move, click, type (text 10 cps,
code 20 cps), key, goto (waits for load, F5 on error up to 3 times, reports
settled/reloaded/changed), show (opens a separate popup window that types the
code at 20 cps), cleanup, status, position.
