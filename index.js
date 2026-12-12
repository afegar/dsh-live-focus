/**
 * dsh-live-focus — one conversation at a time may drive the desktop.
 *
 * The Web client reports which conversation is on screen; this Host plugin keeps
 * that identity and denies desktop-control tool calls from every other
 * conversation. It never grants anything: it only removes permission.
 */

import { STATUS_PATH, REPORT_HEADER } from './shared.js'

/** Desktop-control tool families that need the person's eyes on the conversation. */
const DEFAULT_PREFIXES = ['mcp__wincu__']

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

  const state = {
    sessionId: '',
    reportedAt: 0,
    allowed: 0,
    denied: 0,
    lastDeniedSession: '',
    lastSeq: 0,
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
    if (!state.sessionId) return ''
    if (ttlMs > 0 && Date.now() - state.reportedAt > ttlMs) return ''
    return state.sessionId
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
        },
        required: ['enabled', 'activeSessionId', 'reportedAt', 'allowed', 'denied', 'unknownActive'],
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
      }
    },
  }))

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
