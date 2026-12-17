/**
 * dsh-live-focus — human-like input bridge.
 *
 * Owns one persistent PowerShell helper that performs real pointer movement and
 * per-key Unicode input. Nothing here pastes through the clipboard: a click
 * travels as a bowed pointer path, and typing travels as individual key events
 * with a human rhythm.
 */

import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'scripts', 'windows-input.ps1')
const PID_FILE = join(tmpdir(), 'dsh-live-focus-helper.json')

/** True only when that pid is still a powershell process, so a reused pid is never killed. */
function isPowerShell(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
    })
    return /powershell\.exe/i.test(out)
  } catch {
    return false
  }
}

/** Best-effort: a helper left behind by an earlier plugin generation is killed. */
function killStaleHelper() {
  try {
    if (!existsSync(PID_FILE)) return
    const data = JSON.parse(readFileSync(PID_FILE, 'utf8'))
    const age = Date.now() - Number(data?.at || 0)
    if (Number.isFinite(data?.pid) && data.pid > 0 && age >= 0 && age < 900000 && isPowerShell(data.pid)) {
      try { process.kill(data.pid, 'SIGKILL') } catch {}
    }
  } catch {
    /* a corrupt pid file must not block startup */
  }
  try { rmSync(PID_FILE, { force: true }) } catch {}
}

/** Resolve a shell that can run the helper: Windows PowerShell ships with Windows. */
function powershellCommand() {
  return process.env.DSH_LIVE_FOCUS_POWERSHELL || 'powershell.exe'
}

export class HumanInput {
  constructor(config = {}) {
    this.script = config.scriptPath || SCRIPT
    this.shell = config.shell || powershellCommand()
    this.proc = null
    this.buffer = ''
    this.seq = 0
    this.pending = new Map()
    this.starting = null
  }

  /** Start the helper if it is not running; resolves once it reports ready. */
  async ensure(timeoutMs = 15000) {
    if (this.proc && !this.proc.killed) return
    if (this.starting) return this.starting
    killStaleHelper()
    this.starting = new Promise((resolve, reject) => {
      let settled = false
      const child = spawn(
        this.shell,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.script],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      )
      this.proc = child

      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill() } catch {}
        this.proc = null
        reject(new Error('human input helper did not become ready'))
      }, timeoutMs)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        this.buffer += chunk
        let index
        while ((index = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, index).trim()
          this.buffer = this.buffer.slice(index + 1)
          if (!line) continue
          let message
          try { message = JSON.parse(line) } catch { continue }
          if (message && message.ready === true && !settled) {
            try { writeFileSync(PID_FILE, JSON.stringify({ pid: child.pid, at: Date.now() })) } catch {}
            settled = true
            clearTimeout(timer)
            resolve()
            continue
          }
          this.settle(message)
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', () => {})
      child.on('exit', () => {
        this.proc = null
        this.starting = null
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer)
          entry.reject(new Error('human input helper exited'))
        }
        this.pending.clear()
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error('human input helper exited before ready'))
        }
      })
      child.on('error', (error) => {
        this.proc = null
        this.starting = null
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(error)
        }
      })
    })
    return this.starting
  }

  /** Resolve one reply line against its request. */
  settle(message) {
    if (message === undefined || message === null) return
    const id = message.id
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (message.ok === true) entry.resolve(message)
    else entry.reject(new Error(message.error || 'human input failed'))
  }

  /** Send one request and await its reply. Text travels ASCII-escaped so the helper never guesses an encoding. */
  async request(payload, timeoutMs = 120000) {
    await this.ensure()
    const child = this.proc
    if (!child || child.killed) throw new Error('human input helper is not running')
    this.seq += 1
    const id = this.seq
    const raw = JSON.stringify({ id, ...payload })
    const ascii = raw.replace(/[\u0080-\uFFFF]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
    const line = `${ascii}\n`
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`human input timeout after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(line, 'utf8')
    })
  }

  move(x, y, ms) {
    return this.request({ cmd: 'move', x: Math.round(x), y: Math.round(y), ms })
  }

  click(x, y, options = {}) {
    return this.request({
      cmd: 'click',
      x: Math.round(x),
      y: Math.round(y),
      button: options.button || 'left',
      count: options.count || 1,
      ms: options.ms,
    })
  }

  type(text, cps, durationMs) {
    return this.request({ cmd: 'type', text, cps, durationMs }, 600000)
  }

  /**
   * Move to a field, click it, wait for the caret, then type over at least `minMs`.
   * This is the human sequence: pointer first, caret second, keys third.
   */
  focusType(x, y, text, options = {}) {
    return this.request({
      cmd: 'focustype',
      x: Math.round(x),
      y: Math.round(y),
      text,
      cps: options.cps,
      minMs: options.minMs,
      waitMs: options.waitMs,
      durationMs: options.durationMs,
      moveMs: options.moveMs,
    }, 600000)
  }

  /** Bring a window to the front, restoring it first if it was minimized. */
  activate(hwnd) {
    return this.request({ cmd: 'activate', hwnd: Math.round(hwnd) }, 20000)
  }

  key(vk) {
    return this.request({ cmd: 'key', vk })
  }

  /** Press one key while holding modifiers, e.g. chord([17], 65) for Ctrl+A. */
  chord(mods, vk) {
    return this.request({ cmd: 'chord', mods, vk })
  }

  position() {
    return this.request({ cmd: 'pos' })
  }

  /**
   * Top-level windows with pid, title, class, visibility and minimized state.
   * `filter: 'visible'` keeps only visible, restored, titled windows, which is
   * all the turn baseline and the cleanup ever look at (and much less JSON).
   */
  async windows(filter) {
    const reply = await this.request({ cmd: 'windows', filter }, 30000)
    return Array.isArray(reply.windows) ? reply.windows : []
  }

  /** The window that currently has the foreground, or null. */
  async foreground() {
    const reply = await this.request({ cmd: 'foreground' }, 15000)
    return reply.window || null
  }

  /**
   * Open the code popup: a separate window that types `text` at `cps` chars/s.
   * Returns the child process; the window is found through windows() by title.
   */
  showCode(title, text, options = {}) {
    const b64 = Buffer.from(String(text ?? ''), 'utf8').toString('base64')
    const cps = Number.isFinite(options.cps) && options.cps > 0 ? options.cps : 20
    const script = join(HERE, 'scripts', 'show-code.ps1')
    const child = spawn(
      this.shell,
      ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-B64', b64, '-Title', String(title), '-Cps', String(cps)],
      { stdio: 'ignore', windowsHide: false },
    )
    this.popups = this.popups || new Set()
    this.popups.add(child)
    child.on('exit', () => { try { this.popups.delete(child) } catch {} })
    child.on('error', () => { try { this.popups.delete(child) } catch {} })
    return child
  }

  minimize(hwnd) {
    return this.request({ cmd: 'minimize', hwnd: Math.round(hwnd) }, 20000)
  }

  close(hwnd) {
    return this.request({ cmd: 'close', hwnd: Math.round(hwnd) }, 20000)
  }

  /** Close the helper; safe to call repeatedly. */
  dispose() {
    const child = this.proc
    this.proc = null
    this.starting = null
    try { rmSync(PID_FILE, { force: true }) } catch {}
    if (!child) return
    try { child.stdin.end() } catch {}
    try { child.kill() } catch {}
  }
}
