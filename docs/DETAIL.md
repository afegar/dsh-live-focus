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
so a late cleanup can never overwrite a newer conversation. A slow heartbeat and
a re-report on focus restore the identity after a Host reload.

## How a call is judged

1. `enabled` is false: nothing is judged.
2. The tool name does not start with a configured prefix: not a desktop call.
3. No conversation has been reported yet: the last conversation that started a
   turn is used (`fallbackActive: last-turn`), otherwise `unknownActive`
   decides (`allow` by default, so a fresh profile keeps working).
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
| `typingMinDurationMs` | `2500` | shortest time one `human_type` call may take |
| `cleanupAfterTurn` | `"minimize"` | `minimize`, `close` or `off` |
| `cleanupOnlyTouched` | `false` | only windows the agent clicked or typed into |

## Human-like input

The bundle owns a persistent Windows PowerShell helper
(`scripts/windows-input.ps1`) that performs real pointer and keyboard input
through `SendInput`. It never uses background window messages or the clipboard.

| Tool | Effect |
| --- | --- |
| `human_position` | reads the pointer position in physical screen pixels |
| `human_move` | follows a cubic Bezier path with a perpendicular bow, eased timing and a small tremor |
| `human_click` | moves, settles 90-210 ms, presses, holds 55-125 ms, releases; `count: 2` double-clicks |
| `human_type` | with `x`/`y`: aims, clicks, waits for the caret, then types one key at a time |
| `human_key` | presses one virtual key for about 25 ms |

`human_type` focuses first: the pointer travels to `x`/`y`, clicks, and waits
until the focused element really is an input (UIA `Edit`/`Document`/
`TextPattern`, with the I-beam cursor as a fallback) before the first key. Its
`minDurationMs` (default 2500, config `typingMinDurationMs`) stretches the
per-key delay, so even a short string takes a human moment instead of landing at
once. Each key has 55-150% jitter, punctuation gets an extra beat, and a newline
presses Enter.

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
at turn end. `live_focus_status` reports `turnStarts`, `turnEnds` and the last
cleanup counters, so the wiring is observable.

## Status endpoint

`GET /api/live-focus/active` returns the live snapshot: the reported
conversation, its report time, the allow/deny counters and the last cleanup.

## Known limitations

- One report per page. Two browser windows reporting at once keep the newest
  report; there is no per-window arbitration.
- The route has no DSH access check of its own. It requires the
  `x-live-focus: 1` header on POST, which turns a cross-origin request into a
  preflighted one and keeps ordinary web pages from writing it.
- A blank or new session renders no conversation, so no report arrives and the
  fallback decides.
- Denials are model-facing text, not an interactive prompt.
- The Host half needs the tool registry; the client half is only active in the
  Web surface (it is inert on other surfaces).
