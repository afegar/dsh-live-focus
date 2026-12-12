# Changelog

## 0.5.0

- Typing is now an even cadence, not a jittered one: short text takes about
  1.6 s and long content about 5.5 s (`typingShortMs`, `typingLongMs`,
  `typingShortTextLimit`), so the process is visible from the first key to the last.
- `human_type` always aims first: the pointer visibly travels to the field
  (default 520 ms), clicks it, waits for the caret, then types.
- Turn cleanup ends on the Harness: after minimizing or closing what the
  conversation used, the plugin brings the DSH window back to the front
  (`returnToHarness`, default on).

## 0.4.0

- `human_type` now focuses first: pass `x`/`y` and the pointer travels to the
  field, clicks it, waits until the focused element really is an input (UIA
  Edit/Document/TextPattern, I-beam as fallback), then types.
- Typing never lands in one instant: `minDurationMs` (default 2500, config
  `typingMinDurationMs`) stretches the per-key delay so even a short string
  takes a human moment.
- Turn cleanup now survives a plugin reload: a window touched by the human tools
  is remembered independently of the turn baseline and is still minimized at
  turn end.
- `live_focus_status` reports `turnStarts`/`turnEnds` so the event wiring is
  observable.

## 0.3.0

- New: after a turn ends, the plugin puts away the windows that turn opened or
  touched.
  - `cleanupAfterTurn`: `minimize` (default), `close`, or `off`.
  - Only the conversation on screen is cleaned; background conversations never
    touch the desktop.
  - Windows that existed before the turn are only minimized, never closed.
  - The DSH window, shell windows and untitled helper windows are skipped; at
    most 12 windows per turn.
  - `cleanupOnlyTouched` limits the targets to windows the agent clicked or
    typed into.
  - `human_cleanup_windows` runs the same pass on demand.
- The helper now enumerates windows, reports the foreground window, and
  minimizes or closes one window by handle.

## 0.2.0

- New: human-like desktop input through a persistent PowerShell helper.
  - `human_move` follows a cubic Bezier path with a perpendicular bow, eased
    timing and a small tremor instead of teleporting the pointer.
  - `human_click` settles before pressing, holds the button briefly, and can
    double-click.
  - `human_type` sends one Unicode key event per character with jittered timing
    and longer pauses at punctuation; newlines press Enter. Nothing is pasted
    through the clipboard.
  - `human_key` presses a single virtual key.
- New: `typingCharsPerSecond` configuration (default 7.5).
- The gate now covers `human_*` tools by default, so only the conversation on
  screen may drive the pointer.

## 0.1.0

- First release: only the conversation on screen may drive the desktop.
  - Host guard over `ctx.tools.guard()` with an allow/deny counter.
  - Web client reports the open conversation from a session-scoped slot.
  - `live_focus_status` tool and `GET /api/live-focus/active`.
