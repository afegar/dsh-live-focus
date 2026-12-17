# Changelog

## 0.8.1

- The guard now blocks the wincu tools that act without a real mouse (invoke/set_value/type_text/batch) and tells the model to use .live-focus click/type/goto instead.

## 0.8.0

- **Zero tokens**: the plugin registers no tools at all. The conversation writes
  `.live-focus/job.json` (`{ id, actions: [...] }`) and the plugin writes
  `result.json`; nothing is added to the model's tool list or prompt.
- New `show` action opens a separate code popup window that types the code at
  20 chars/s, so edits are shown in a window of their own.
- Pointer is fast: ~80 ms per move with a precise busy-wait clock (Start-Sleep's
  15 ms tick was what made it crawl), ~6-16 ms settle, 18-32 ms press.
- `goto` waits for the page: 350 ms title polls, F5 on error pages (up to 3),
  `settled` only when the loading state is gone.

## 0.7.0

- Typing pace follows the person's rule: text at 10 characters per second, code
  at 20 (`mode: "code"`); each key gets the same delay.
- `goto` now waits for the page to really load: it polls the window title until
  the tab leaves the loading state, detects error pages and presses F5 up to
  three times, and reports `settled` / `reloaded` / `changed`.

## 0.6.3

- Cleanup and the turn baseline now ask the helper for visible, restored, titled
  windows only: 311 windows / 33 KB becomes 9 windows / 1.1 KB per call.
- `goto` reports `changed`: it compares the window title before and after, so a
  blocked navigation (for example GitHub's "leave this page?" guard) is visible
  instead of silently reported as success.
- A window is counted as minimized or closed only when Windows confirms it.
- The stale-helper check verifies the recorded pid is still a powershell process
  before killing it, so a reused pid can never hit an unrelated program.

## 0.6.2

- The pointer moves fast: 150 ms per move by default (was 450 ms), and a click
  follows the arrival after 10-30 ms instead of 90-210 ms. Press and release are
  25-50 ms. Pass `ms` to `human_action` to choose another speed.

## 0.6.1

- New `action: "goto"`: clicks the address bar, selects what is already there
  (Ctrl+A), types the URL at a visible pace, presses Enter, waits, and returns
  the landed window title. This closes the gap where typing stopped at the
  address bar without ever navigating.
- The helper gained a `chord` command (a key plus modifiers) to support that.

## 0.6.0

- **Tools merged 7 → 2** to cut the schema cost of every request:
  - `human_action` with `action: move | click | type | key | position | status`
  - `human_cleanup_windows` (unchanged behavior)
- Descriptions trimmed; the old per-tool descriptions moved into the README.
- Status moved into `human_action {action:"status"}`; the standalone
  `live_focus_status` tool is gone, so the gate's counters stay reachable.
- Helper processes left behind by an earlier plugin generation are now killed on
  startup through a PID file, instead of accumulating.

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
