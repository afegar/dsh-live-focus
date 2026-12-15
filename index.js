/**
 * dsh-live-focus — one conversation at a time may drive the desktop.
 *
 * The Web client reports which conversation is on screen; this Host plugin keeps
 * that identity and denies desktop-control tool calls from every other
 * conversation. It never grants anything: it only removes permission.
 */

import { STATUS_PATH, REPORT_HEADER } from './shared.js'
import { HumanInput } from './human-input.js'

/** Desktop-control tool families that need the person's eyes on the conversation. */
const DEFAULT_PREFIXES = ['mcp__wincu__', 'human_']

/** Shell and helper windows that must never be minimized or closed by a turn cleanup. */
const SKIP_CLASSES = new Set([
  'Shell_TrayWnd',
  'Progman',
  'WorkerW',
  'ForegroundStaging',
  'ThumbnailDeviceHelperWnd',
  'DummyDWMListenerWindow',
  'EdgeUiInputTopWndClass',
  'Windows.UI.Core.CoreWindow',
  'Windows.UI.Composition.DesktopWindowContentBridge',
  'PseudoConsoleWindow',
])

/** Most windows one turn cleanup will touch. */
const CLEANUP_LIMIT = 12

/** How long an unrefreshed report stays trusted; 0 keeps it until replaced. */
const DEFAULT_TTL_MS = 0

/** Register after the tool registry; the web server is joined optionally below. */
export const inject = ['tools']

const DENY_REASON = [
  '桌面操作被阻止：本对话不是你当前正在使用的对话。',
  '只有界面上打开的那个对话可以控制桌面、点击窗口和输入文字。',
  '如果需要让本对话操作桌面，请用户先切换到本对话，然后重试。',
  '在此之前的替代做法：把要在桌面完成的事情告诉用户，或者留在本对话里用文件、命令行工具完成。',
].join('')
/**
 * Mount the gate.
 * @param ctx - plugin context.
 * @param config - row configuration from cordis.patch.yml.
 */
export function apply(ctx, config = {}) {
  const enabled = config.enabled !== false
  const prefixes = Array.isArray(config.toolPrefixes) && config.toolPrefixes.length > 0
    ? config.toolPrefixes.map(String)
    : DEFAULT_PREFIXES
  const unknownActive = config.unknownActive === 'deny' ? 'deny' : 'allow'
  const ttlMs = Number.isFinite(config.activeTtlMs) ? Math.max(0, config.activeTtlMs) : DEFAULT_TTL_MS
  const fallbackActive = config.fallbackActive === 'off' ? 'off' : 'last-turn'

  const state = {
    sessionId: '',
    reportedAt: 0,
    allowed: 0,
    denied: 0,
    lastDeniedSession: '',
    lastSeq: 0,
    lastCleanup: null,
    lastTurnSession: '',
    turnStarts: 0,
    turnEnds: 0,
  }

  const log = (...args) => {
    try { ctx.logger?.debug?.(...args) } catch { /* logging never fails the gate */ }
  }

  const matches = name => typeof name === 'string' && prefixes.some(prefix => name.startsWith(prefix))

  const sessionOf = (exec) => {
    try {
      return exec?.agent?.session?.id ?? exec?.agent?.id ?? ''
    } catch {
      return ''
    }
  }

  const parentOf = (exec) => {
    try {
      return exec?.agent?.session?.meta?.parentSession ?? ''
    } catch {
      return ''
    }
  }

  /** The conversation that may act now, or '' when nothing trustworthy is reported. */
  const activeNow = () => {
    if (state.sessionId && !(ttlMs > 0 && Date.now() - state.reportedAt > ttlMs)) return state.sessionId
    // A Host reload forgets the client report; the last conversation that started
    // a turn is the closest honest guess while the page reconnects.
    if (fallbackActive === 'last-turn' && state.lastTurnSession) return state.lastTurnSession
    return ''
  }

  const snapshot = () => ({
    enabled,
    activeSessionId: state.sessionId,
    active: activeNow(),
    reportedAt: state.reportedAt,
    allowed: state.allowed,
    denied: state.denied,
    lastDeniedSession: state.lastDeniedSession,
    toolPrefixes: prefixes,
    unknownActive,
    lastCleanup: state.lastCleanup,
    lastTurnSession: state.lastTurnSession,
    turnStarts: state.turnStarts,
    turnEnds: state.turnEnds,
  })

  const report = (sessionId, seq) => {
    const next = typeof sessionId === 'string' ? sessionId : ''
    if (Number.isFinite(seq)) {
      if (seq <= state.lastSeq) return
      state.lastSeq = seq
    }
    if (next === state.sessionId) {
      state.reportedAt = Date.now()
      return
    }
    state.sessionId = next
    state.reportedAt = Date.now()
    log('live focus now follows %s', next || '(none)')
  }

  ctx.effect(() => ctx.tools.guard((exec) => {
    if (!enabled) return
    const name = exec?.name
    if (!matches(name)) return undefined
    const sessionId = sessionOf(exec)
    if (!sessionId) return undefined

    const active = activeNow()
    if (!active) {
      if (unknownActive === 'deny') {
        state.denied += 1
        return { reason: '桌面操作被拒绝：插件还不知道用户当前打开的是哪个对话，且配置为未知时拒绝。' }
      }
      return undefined
    }
    if (sessionId === active) {
      state.allowed += 1
      return undefined
    }
    if (config.allowChildSessions === true && parentOf(exec) === active) {
      state.allowed += 1
      return undefined
    }
    state.denied += 1
    state.lastDeniedSession = sessionId
    return { reason: `${DENY_REASON}（当前活动对话尾号 ${active.slice(-6)}）` }
  }))

  const human = process.platform === 'win32' ? new HumanInput(config.humanInput ?? {}) : null
  // Text is typed at 10 characters per second, code at 20 characters per second.
  const textCps = Number.isFinite(config.typingTextCps) && config.typingTextCps > 0 ? config.typingTextCps : 10
  const codeCps = Number.isFinite(config.typingCodeCps) && config.typingCodeCps > 0 ? config.typingCodeCps : 20
  const returnToHarness = config.returnToHarness !== false

  /** Even cadence: text at 10 cps, code at 20 cps; each key gets the same delay. */
  const typingDuration = (text, mode) => {
    const length = typeof text === 'string' ? text.length : 0
    if (length <= 0) return 0
    const cps = mode === 'code' ? codeCps : textCps
    return Math.max(1, Math.round((length * 1000) / cps))
  }

  if (human) {
    ctx.effect(() => () => human.dispose())

    const renderValue = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]

    ctx.effect(() => ctx.tools.register({
      name: 'human_action',
      description: 'One desktop action: move, click, type, key, goto, position or status. type aims first (x,y) then types evenly, text 10 cps, code 20 cps. goto waits until the page loads and reloads on failure.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['move', 'click', 'type', 'key', 'goto', 'position', 'status'] },
          x: { type: 'number' },
          y: { type: 'number' },
          text: { type: 'string' },
          vk: { type: 'number' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          count: { type: 'number' },
          ms: { type: 'number' },
          cps: { type: 'number' },
          mode: { type: 'string', enum: ['text', 'code'] },
          durationMs: { type: 'number' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            action: { type: 'string' },
            ok: { type: 'boolean' },
            x: { type: 'number' },
            y: { type: 'number' },
            typed: { type: 'number' },
            focused: { type: 'string' },
            changed: { type: 'boolean' },
            settled: { type: 'boolean' },
            reloaded: { type: 'number' },
            durationMs: { type: 'number' },
            activeSessionId: { type: 'string' },
            allowed: { type: 'number' },
            denied: { type: 'number' },
          },
          required: ['action', 'ok'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async (args) => {
        const action = String(args.action || '')
        if (action === 'position') {
          const point = await human.position()
          return { action, ok: true, x: Number(point.x) || 0, y: Number(point.y) || 0 }
        }
        if (action === 'status') {
          const current = snapshot()
          return {
            action,
            ok: true,
            activeSessionId: current.activeSessionId,
            allowed: current.allowed,
            denied: current.denied,
          }
        }
        if (action === 'move' || action === 'click') {
          if (!Number.isFinite(args.x) || !Number.isFinite(args.y)) {
            throw new Error(`${action} needs x and y in physical screen pixels`)
          }
          const x = Math.round(args.x)
          const y = Math.round(args.y)
          if (action === 'move') {
            await human.move(x, y, Number.isFinite(args.ms) ? args.ms : 150)
          } else {
            const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left'
            const count = Number.isFinite(args.count) && args.count > 0 ? Math.min(3, Math.round(args.count)) : 1
            await human.click(x, y, { button, count, ms: args.ms })
          }
          void noteUsedWindow()
          return { action, ok: true, x, y }
        }
        if (action === 'key') {
          if (!Number.isFinite(args.vk)) throw new Error('key needs vk (13 Enter, 9 Tab, 27 Escape)')
          await human.key(Math.round(args.vk))
          void noteUsedWindow()
          return { action, ok: true }
        }
        if (action === 'goto') {
          const target = typeof args.text === 'string' ? args.text.trim() : ''
          if (!target) throw new Error('goto needs text (a URL)')
          const before = await human.foreground()
          if (Number.isFinite(args.x) && Number.isFinite(args.y)) {
            await human.click(args.x, args.y, { ms: 150 })
            // select whatever the address bar already holds, so the URL replaces it
            await human.chord([17], 65)
          } else {
            await human.key(117)
            await human.chord([17], 65)
          }
          const typingMs = Math.min(1200, Math.max(350, target.length * 18))
          await human.type(target, 36, typingMs)
          await human.key(13)
          // Wait until the page is really loaded: a loading tab, a reset page and
          // a page that never changes title are all still "not ready".
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          const loadingAgain = /(正在加载|加载中|Loading|无标题|New Tab|新建标签页)/i
          const failedAgain = /(ERR_|无法访问|can.t be reached|Problem loading|This site)/i
          const startedAt = Date.now()
          const waitMs = Number.isFinite(args.ms) ? Math.max(600, args.ms) : 12000
          const beforeTitle = String(before?.title || '')
          let landing = before
          let reloaded = 0
          let changed = false
          let settled = false
          while (Date.now() - startedAt < waitMs) {
            await sleep(350)
            landing = await human.foreground()
            const now = String(landing?.title || '')
            changed = now !== beforeTitle
            if (failedAgain.test(now) && reloaded < 3) {
              await human.key(116) // F5: reload after a failed load
              reloaded += 1
              await sleep(1200)
              continue
            }
            if (changed && !loadingAgain.test(now)) {
              settled = true
              break
            }
          }
          void noteUsedWindow()
          return {
            action,
            ok: true,
            focused: String(landing?.title || '').slice(0, 200),
            changed,
            reloaded,
            settled,
          }
        }
        if (action === 'type') {
          const text = typeof args.text === 'string' ? args.text : ''
          if (!text) throw new Error('type needs text')
          const mode = args.mode === 'code' ? 'code' : 'text'
          const cps = Number.isFinite(args.cps) && args.cps > 0 ? args.cps : (mode === 'code' ? codeCps : textCps)
          const durationMs = Number.isFinite(args.durationMs) && args.durationMs > 0
            ? args.durationMs
            : typingDuration(text, mode)
          let focused = 'unchanged'
          if (Number.isFinite(args.x) && Number.isFinite(args.y)) {
            const reply = await human.focusType(args.x, args.y, text, { cps, durationMs })
            focused = typeof reply.cursor === 'string' ? reply.cursor : 'unknown'
          } else {
            await human.type(text, cps, durationMs)
          }
          void noteUsedWindow()
          return { action, ok: true, typed: text.length, focused, durationMs }
        }
        throw new Error(`unknown action "${action}"`)
      },
    }))
  }

  // ---- turn cleanup: put away what this conversation used when its turn ends ----

  const cleanupAfterTurn = ['minimize', 'close', 'off'].includes(config.cleanupAfterTurn)
    ? config.cleanupAfterTurn
    : 'minimize'
  const cleanupOnlyTouched = config.cleanupOnlyTouched === true
  const turns = new Map()
  // Windows this plugin actually put the pointer into, even across a reload that
  // lost the turn baseline. Cleanup falls back to this set.
  const touched = new Set()

  /** Snapshot the windows that exist when a turn starts. */
  const captureTurnBaseline = async (sessionId) => {
    if (!human) return
    try {
      const list = await human.windows('visible')
      turns.set(sessionId, {
        baseline: new Set(list.map((w) => Number(w.hwnd))),
        used: new Set(),
        startedAt: Date.now(),
      })
    } catch {
      /* a missing helper means no desktop work to clean up */
    }
  }

  /** Remember the window this conversation just put the pointer into. */
  const noteUsedWindow = async () => {
    if (!human) return
    const sessionId = activeNow()
    const entry = sessionId ? turns.get(sessionId) : undefined
    try {
      const foreground = await human.foreground()
      if (!foreground) return
      const hwnd = Number(foreground.hwnd)
      if (!Number.isFinite(hwnd) || hwnd <= 0) return
      touched.add(hwnd)
      if (entry) entry.used.add(hwnd)
    } catch {
      /* window identity is best effort */
    }
  }

  /**
   * Minimize (or close) the windows this turn opened or touched.
   * Windows that existed before the turn are only minimized, never closed.
   */
  const cleanUpTurn = async (sessionId) => {
    const entry = turns.get(sessionId)
    turns.delete(sessionId)
    if (!human || cleanupAfterTurn === 'off') {
      touched.clear()
      return { minimized: 0, closed: 0 }
    }
    try {
      const list = await human.windows('visible')
      const hostPid = process.pid
      const plan = new Map()
      const titles = new Map()
      for (const window of list) {
        const hwnd = Number(window.hwnd)
        if (!Number.isFinite(hwnd) || hwnd <= 0) continue
        if (!window.visible || window.minimized) continue
        if (Number(window.pid) === hostPid) continue
        if (SKIP_CLASSES.has(String(window.cls || ''))) continue
        if (!String(window.title || '').trim()) continue
        const used = entry?.used?.has(hwnd) === true || touched.has(hwnd)
        const opened = entry ? !entry.baseline.has(hwnd) : false
        if (!used && !opened) continue
        if (cleanupOnlyTouched && !used) continue
        const action = opened && cleanupAfterTurn === 'close' ? 'close' : 'minimize'
        plan.set(hwnd, action)
        if (plan.size <= 8) titles.set(hwnd, String(window.title || ''))
      }
      let minimized = 0
      let closed = 0
      let index = 0
      for (const [hwnd, action] of plan) {
        if (index >= CLEANUP_LIMIT) break
        index += 1
        try {
          if (action === 'close') {
            const reply = await human.close(hwnd)
            if (reply?.done !== false) closed += 1
          } else {
            const reply = await human.minimize(hwnd)
            if (reply?.done !== false) minimized += 1
          }
        } catch {
          /* one stubborn window must not stop the rest */
        }
      }
      state.lastCleanup = {
        at: Date.now(),
        session: sessionId,
        candidates: plan.size,
        minimized,
        closed,
        harnessFocused: false,
        targets: [...titles].map(([hwnd, title]) => ({ hwnd, title })),
      }
      // End where the person is: back on the DeepSeek Harness window.
      if (returnToHarness) {
        const harness = list.find((window) => Number(window.pid) === hostPid
          && window.visible
          && String(window.title || '').trim())
        if (harness) {
          try {
            await human.activate(harness.hwnd)
            state.lastCleanup.harnessFocused = true
          } catch {
            /* returning to the harness is best effort */
          }
        }
      }
      touched.clear()
      return { minimized, closed }
    } catch {
      touched.clear()
      return { minimized: 0, closed: 0 }
    }
  }

  if (human) {
    ctx.effect(() => ctx.tools.register({
      name: 'human_cleanup_windows',
      description: 'Put this turn away: minimize (or close) the windows it used, then bring the Harness window back to the front.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: {
          type: 'object',
          properties: { minimized: { type: 'number' }, closed: { type: 'number' } },
          required: ['minimized', 'closed'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: async () => cleanUpTurn(activeNow()),
    }))

    ctx.on('session/event', (session, event) => {
      try {
        const type = event?.type
        if (type !== 'turn/start' && type !== 'turn/end') return
        const sessionId = session?.id
        if (!sessionId) return
        if (type === 'turn/start') {
          state.turnStarts += 1
          state.lastTurnSession = sessionId
        }
        if (type === 'turn/end') state.turnEnds += 1
        if (sessionId !== activeNow()) return
        if (type === 'turn/start') {
          void captureTurnBaseline(sessionId)
          return
        }
        void cleanUpTurn(sessionId)
      } catch {
        /* cleanup never disturbs the session event pipeline */
      }
    })
  }

  ctx.inject(['webServer'], (web) => {
    web.effect(function* () {
      yield web.webServer.register({
        kind: 'exact',
        path: STATUS_PATH,
        handler: (req, res) => {
          const send = (status, payload) => {
            const body = JSON.stringify(payload)
            res.writeHead(status, {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
              'content-length': Buffer.byteLength(body),
              'access-control-allow-origin': 'null',
            })
            res.end(body)
          }

          const method = req?.method ?? 'GET'
          if (method === 'GET' || method === 'HEAD') {
            send(200, snapshot())
            return
          }
          if (method !== 'POST') {
            send(405, { error: 'method-not-allowed' })
            return
          }
          if (String(req.headers?.[REPORT_HEADER] ?? '') !== '1') {
            send(403, { error: 'missing-report-header' })
            return
          }
          let body = ''
          req.setEncoding('utf8')
          req.on('data', (chunk) => {
            body += chunk
            if (body.length > 8192) req.destroy()
          })
          req.on('end', () => {
            let payload
            try {
              payload = JSON.parse(body || '{}')
            } catch {
              send(400, { error: 'invalid-json' })
              return
            }
            report(payload?.sessionId, payload?.seq)
            send(200, snapshot())
          })
        },
      })
    })
  })
}
