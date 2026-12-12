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

  ctx.effect(() => ctx.tools.register({
    name: 'live_focus_status',
    description: 'Report which conversation may currently drive the desktop, plus the allow and deny counters.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          activeSessionId: { type: 'string' },
          reportedAt: { type: 'number' },
          allowed: { type: 'number' },
          denied: { type: 'number' },
          unknownActive: { type: 'string' },
          lastCleanupAt: { type: 'number' },
          lastCleanupMinimized: { type: 'number' },
          lastCleanupClosed: { type: 'number' },
        },
        required: ['enabled', 'activeSessionId', 'reportedAt', 'allowed', 'denied', 'unknownActive', 'lastCleanupAt', 'lastCleanupMinimized', 'lastCleanupClosed'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async () => {
      const current = snapshot()
      return {
        enabled: current.enabled,
        activeSessionId: current.activeSessionId,
        reportedAt: current.reportedAt,
        allowed: current.allowed,
        denied: current.denied,
        unknownActive: current.unknownActive,
        lastCleanupAt: current.lastCleanup?.at ?? 0,
        lastCleanupMinimized: current.lastCleanup?.minimized ?? 0,
        lastCleanupClosed: current.lastCleanup?.closed ?? 0,
      }
    },
  }))

  const human = process.platform === 'win32' ? new HumanInput(config.humanInput ?? {}) : null
  const typingCps = Number.isFinite(config.typingCharsPerSecond) && config.typingCharsPerSecond > 0
    ? config.typingCharsPerSecond
    : 7.5

  if (human) {
    ctx.effect(() => () => human.dispose())

    const renderValue = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]

    ctx.effect(() => ctx.tools.register({
      name: 'human_position',
      description: 'Read the real pointer position in physical screen pixels.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
          required: ['x', 'y'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async () => {
        const point = await human.position()
        return { x: Number(point.x) || 0, y: Number(point.y) || 0 }
      },
    }))

    ctx.effect(() => ctx.tools.register({
      name: 'human_move',
      description: 'Move the real pointer to a physical screen coordinate along a curved, human-looking path. Use it before a click when the person should see the pointer travel.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'Physical screen x.' },
          y: { type: 'number', description: 'Physical screen y.' },
          ms: { type: 'number', description: 'Path duration in milliseconds; around 350-700 reads as relaxed.' },
        },
        required: ['x', 'y'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' } },
          required: ['x', 'y'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async (args) => {
        await human.move(args.x, args.y, Number.isFinite(args.ms) ? args.ms : 450)
        void noteUsedWindow()
        return { x: Math.round(args.x), y: Math.round(args.y) }
      },
    }))

    ctx.effect(() => ctx.tools.register({
      name: 'human_click',
      description: 'Click a physical screen coordinate the way a person does: the pointer bows to the target, settles, then presses and releases. Use it to click a real browser window so the person can watch the pointer move and the page react.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'Physical screen x.' },
          y: { type: 'number', description: 'Physical screen y.' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          count: { type: 'number', description: 'Clicks in the same spot; 2 produces a natural double-click.' },
          ms: { type: 'number', description: 'Pointer travel time in milliseconds.' },
        },
        required: ['x', 'y'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string' }, count: { type: 'number' } },
          required: ['x', 'y', 'button', 'count'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async (args) => {
        const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left'
        const count = Number.isFinite(args.count) && args.count > 0 ? Math.min(3, Math.round(args.count)) : 1
        await human.click(args.x, args.y, { button, count, ms: args.ms })
        void noteUsedWindow()
        return { x: Math.round(args.x), y: Math.round(args.y), button, count }
      },
    }))

    ctx.effect(() => ctx.tools.register({
      name: 'human_type',
      description: 'Type text as individual key events with a human rhythm: variable per-key delay, a beat at punctuation, nothing pasted through the clipboard. Use it when the person should see text appear character by character in a real window.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to type. Newlines press Enter.' },
          cps: { type: 'number', description: 'Average characters per second; 6-9 reads as a normal typist.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { typed: { type: 'number' }, cps: { type: 'number' } },
          required: ['typed', 'cps'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async (args) => {
        const cps = Number.isFinite(args.cps) && args.cps > 0 ? args.cps : typingCps
        const text = typeof args.text === 'string' ? args.text : ''
        await human.type(text, cps)
        void noteUsedWindow()
        return { typed: text.length, cps }
      },
    }))

    ctx.effect(() => ctx.tools.register({
      name: 'human_key',
      description: 'Press one virtual key by code (13 Enter, 9 Tab, 27 Escape, 8 Backspace) with a short press. Use it to confirm a field after human_type.',
      parameters: {
        type: 'object',
        properties: { vk: { type: 'number', description: 'Windows virtual-key code.' } },
        required: ['vk'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: { vk: { type: 'number' } },
          required: ['vk'],
          additionalProperties: false,
        },
        render: renderValue,
      },
      execute: async (args) => {
        await human.key(Math.round(args.vk))
        void noteUsedWindow()
        return { vk: Math.round(args.vk) }
      },
    }))
  }

  // ---- turn cleanup: put away what this conversation used when its turn ends ----

  const cleanupAfterTurn = ['minimize', 'close', 'off'].includes(config.cleanupAfterTurn)
    ? config.cleanupAfterTurn
    : 'minimize'
  const cleanupOnlyTouched = config.cleanupOnlyTouched === true
  const turns = new Map()

  /** Snapshot the windows that exist when a turn starts. */
  const captureTurnBaseline = async (sessionId) => {
    if (!human) return
    try {
      const list = await human.windows()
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
    if (!sessionId) return
    const entry = turns.get(sessionId)
    if (!entry) return
    try {
      const foreground = await human.foreground()
      if (!foreground) return
      const hwnd = Number(foreground.hwnd)
      if (Number.isFinite(hwnd) && hwnd > 0) entry.used.add(hwnd)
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
    if (!human || cleanupAfterTurn === 'off') return { minimized: 0, closed: 0 }
    try {
      const list = await human.windows()
      const hostPid = process.pid
      const plan = new Map()
      for (const window of list) {
        const hwnd = Number(window.hwnd)
        if (!Number.isFinite(hwnd) || hwnd <= 0) continue
        if (!window.visible || window.minimized) continue
        if (Number(window.pid) === hostPid) continue
        if (SKIP_CLASSES.has(String(window.cls || ''))) continue
        if (!String(window.title || '').trim()) continue
        const used = entry?.used?.has(hwnd) === true
        const opened = entry ? !entry.baseline.has(hwnd) : false
        if (!used && !opened) continue
        if (cleanupOnlyTouched && !used) continue
        const action = opened && cleanupAfterTurn === 'close' ? 'close' : 'minimize'
        plan.set(hwnd, action)
      }
      let minimized = 0
      let closed = 0
      let index = 0
      for (const [hwnd, action] of plan) {
        if (index >= CLEANUP_LIMIT) break
        index += 1
        try {
          if (action === 'close') {
            await human.close(hwnd)
            closed += 1
          } else {
            await human.minimize(hwnd)
            minimized += 1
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
      }
      return { minimized, closed }
    } catch {
      return { minimized: 0, closed: 0 }
    }
  }

  if (human) {
    ctx.effect(() => ctx.tools.register({
      name: 'human_cleanup_windows',
      description: 'Put away what this conversation used: minimize the windows this turn opened or touched, and optionally close the ones it opened when the person says they are no longer needed.',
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
          state.lastTurnSession = sessionId
        }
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
