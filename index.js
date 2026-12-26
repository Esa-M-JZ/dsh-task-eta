/**
 * dsh-task-eta — host half.
 *
 * Small local services for the browser half:
 *   GET  /api/dsh-task-eta/stats   cross-session turn duration statistics
 *   POST /api/dsh-task-eta/record  append one successful finished turn
 *   POST /api/dsh-task-eta/chime   play a repeated reminder sound (Windows)
 *   POST /api/dsh-task-eta/stop    stop the active reminder sound
 *
 * The UI state itself comes from the `workStatus` session projection provided
 * by dsh-work-status; this host half stores no prompts, paths or answers.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'task-eta'
export const inject = ['webServer']

const HISTORY_LIMIT = 500
const SAMPLE_MIN_MS = 1000
const SAMPLE_MAX_MS = 24 * 60 * 60 * 1000
const MAX_BODY_BYTES = 16 * 1024
const SOUNDS = {
  done: ['tada.wav', 'Windows Notify System Generic.wav', 'chime.wav'],
  check: ['Alarm01.wav', 'Windows Notify System Generic.wav', 'chime.wav'],
  soft: ['chime.wav', 'Windows Notify System Generic.wav'],
}

function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
}

function historyFile() {
  return join(dshHome(), 'task-eta', 'history.json')
}

export function readHistory() {
  try {
    const parsed = JSON.parse(readFileSync(historyFile(), 'utf8'))
    const samples = Array.isArray(parsed?.samples) ? parsed.samples : []
    return samples.filter((item) => {
      const ms = Number(item?.ms)
      return Number.isFinite(ms) && ms >= SAMPLE_MIN_MS && ms <= SAMPLE_MAX_MS
    })
  } catch {
    return []
  }
}

function writeHistory(samples) {
  const dir = join(dshHome(), 'task-eta')
  mkdirSync(dir, { recursive: true })
  const target = historyFile()
  const temp = target + '.tmp'
  writeFileSync(temp, JSON.stringify({ version: 1, samples }, null, 2) + '\n', 'utf8')
  renameSync(temp, target)
}

/** Median / quartiles over successful turn wall-clock times. */
export function statsOf(samples) {
  const values = samples
    .map((item) => Math.round(Number(typeof item === 'object' && item !== null ? item.ms : item)))
    .filter((ms) => Number.isFinite(ms) && ms >= SAMPLE_MIN_MS && ms <= SAMPLE_MAX_MS)
    .sort((a, b) => a - b)
  if (values.length === 0) return { n: 0, medianMs: 0, p25Ms: 0, p75Ms: 0, avgMs: 0 }
  const q = (fraction) => values[Math.min(values.length - 1, Math.max(0, Math.round((values.length - 1) * fraction)))]
  const avg = values.reduce((sum, ms) => sum + ms, 0) / values.length
  return {
    n: values.length,
    medianMs: q(0.5),
    p25Ms: q(0.25),
    p75Ms: q(0.75),
    avgMs: Math.round(avg),
  }
}

function sendJson(response, code, payload) {
  response.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

function rejectIfUntrusted(ctx, request, response) {
  try {
    const connection = ctx.get('connection')
    const rejection = typeof connection?.requestRejection === 'function'
      ? connection.requestRejection(request)
      : undefined
    if (rejection !== undefined) {
      sendJson(response, rejection, {
        error: rejection === 401 ? '请先登录 DSH。' : '已拒绝不可信或跨站请求。',
      })
      return true
    }
  } catch {
    sendJson(response, 503, { error: '宿主认证服务暂不可用。' })
    return true
  }
  return false
}

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function windowsMedia() {
  return join(process.env.SystemRoot || 'C:\\Windows', 'Media')
}

function pickSound(kind) {
  const names = SOUNDS[kind] || SOUNDS.soft
  for (const candidate of names) {
    const full = join(windowsMedia(), candidate)
    if (existsSync(full)) return full
  }
  return undefined
}

function powershellPath() {
  const full = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(full) ? full : 'powershell.exe'
}

function clampSeconds(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(1, Math.min(120, Math.round(number)))
}

/**
 * Windows-only reminder playback. A small PowerShell process loops a WAV with
 * SoundPlayer until the duration ends, the user stops it, or the service
 * disposes. Non-Windows hosts keep the HTTP API and simply skip audio.
 */
function createChime() {
  if (process.platform !== 'win32') {
    return {
      play: () => ({ ok: true, playing: false, unsupported: true }),
      stop: () => {},
    }
  }
  let active = null
  let sequence = 0

  function stop() {
    sequence += 1
    if (active === null) return
    const child = active
    active = null
    try { child.kill() } catch { /* ignore */ }
  }

  function play(kind, seconds) {
    const wav = pickSound(kind)
    if (wav === undefined) return { ok: false, error: 'no playable system sound' }
    stop()
    const mine = sequence
    const duration = clampSeconds(seconds, kind === 'done' ? 15 : 30)
    const script = [
      "$ErrorActionPreference='SilentlyContinue'",
      `$p=New-Object System.Media.SoundPlayer '${wav.replace(/'/g, "''")}'`,
      '$p.Load()',
      `$end=(Get-Date).AddSeconds(${duration})`,
      'while((Get-Date) -lt $end){ $p.PlaySync(); Start-Sleep -Milliseconds 200 }',
    ].join('; ')
    const child = spawn(powershellPath(), [
      '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script,
    ], { windowsHide: true, stdio: 'ignore' })
    active = child
    const cleanup = () => {
      if (sequence === mine && active === child) active = null
    }
    child.on('exit', cleanup)
    child.on('error', cleanup)
    return { ok: true, playing: true, seconds: duration, sound: wav }
  }

  return { play, stop }
}

export function apply(ctx) {
  const chime = createChime()
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : null
  if (!webServer || typeof webServer.register !== 'function') {
    ctx.logger?.warn?.('[task-eta] webServer 不可用，提醒接口未注册。')
    return
  }

  ctx.effect(() => () => chime.stop(), 'task-eta: stop reminder sound')

  function route(path, method, handler) {
    return ctx.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path,
        handler: async (request, response) => {
          if (rejectIfUntrusted(ctx, request, response)) return
          if (request.method !== method && request.method !== 'HEAD') {
            response.writeHead(405, { allow: method })
            response.end()
            return
          }
          try {
            await handler(request, response)
          } catch (error) {
            sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      })
      return () => {
        try { dispose?.() } catch { /* ignore */ }
      }
    }, `task-eta: route ${method} ${path}`)
  }

  route('/api/dsh-task-eta/stats', 'GET', async (_request, response) => {
    sendJson(response, 200, statsOf(readHistory()))
  })

  route('/api/dsh-task-eta/record', 'POST', async (request, response) => {
    const body = await readJsonBody(request)
    const durationMs = Math.round(Number(body.durationMs))
    const ok = body.ok !== false
    if (!ok || !Number.isFinite(durationMs) || durationMs < SAMPLE_MIN_MS || durationMs > SAMPLE_MAX_MS) {
      sendJson(response, 200, statsOf(readHistory()))
      return
    }
    const samples = readHistory()
    samples.push({
      ms: durationMs,
      steps: Number.isFinite(Number(body.steps)) ? Math.max(0, Math.round(Number(body.steps))) : 0,
      at: Date.now(),
    })
    const trimmed = samples.slice(-HISTORY_LIMIT)
    try {
      writeHistory(trimmed)
    } catch (error) {
      ctx.logger?.warn?.('[task-eta] 历史耗时写入失败: ' + (error instanceof Error ? error.message : String(error)))
    }
    sendJson(response, 200, statsOf(trimmed))
  })

  route('/api/dsh-task-eta/chime', 'POST', async (request, response) => {
    const body = await readJsonBody(request)
    const kind = body.kind === 'check' || body.kind === 'soft' ? body.kind : 'done'
    const result = chime.play(kind, body.seconds)
    sendJson(response, result.ok ? 200 : 503, result)
  })

  route('/api/dsh-task-eta/stop', 'POST', async (_request, response) => {
    chime.stop()
    sendJson(response, 200, { ok: true })
  })

  ctx.logger?.debug?.('[task-eta] API registered: /api/dsh-task-eta/*')
}
