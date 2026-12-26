#!/usr/bin/env node
/**
 * Optional helper: seed ~/.dsh/task-eta/history.json from existing DSH session
 * logs so the first new turn already has a cross-session duration reference.
 *
 * Usage:
 *   node scripts/import-history.mjs [--max-files 12] [--max-turns 200] [--dry-run]
 *
 * Only successful turn wall-clock durations and step counts are read. No
 * prompts, answers, paths or tool output are copied into the history file.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const args = process.argv.slice(2)
function argValue(flag, fallback) {
  const index = args.indexOf(flag)
  if (index === -1) return fallback
  const value = Number(args[index + 1])
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}
const maxFiles = argValue('--max-files', 12)
const maxTurns = argValue('--max-turns', 200)
const dryRun = args.includes('--dry-run')

const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
const sessionsDir = join(dshHome, 'sessions')
const target = join(dshHome, 'task-eta', 'history.json')
const LIMIT = 500
const MIN_MS = 1000
const MAX_MS = 24 * 60 * 60 * 1000

function findSessionFiles(root) {
  const found = []
  if (!existsSync(root)) return found
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name === 'session.v4.jsonl.zstd') {
        try { found.push({ path: full, mtime: statSync(full).mtimeMs, size: statSync(full).size }) } catch { /* ignore */ }
      }
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime)
}

function turnsFromSession(file) {
  let text
  try {
    text = zstdDecompressSync(readFileSync(file)).toString('utf8')
  } catch (error) {
    console.warn('skip (cannot decompress):', file, error instanceof Error ? error.message : String(error))
    return []
  }
  const turns = []
  let startedAt = 0
  let steps = 0
  for (const line of text.split('\n')) {
    if (line === '') continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    const at = Number(event.time)
    if (!Number.isFinite(at)) continue
    if (event.type === 'turn/start') {
      startedAt = at
      steps = 0
    } else if (event.type === 'step/start' && startedAt > 0) {
      steps += 1
    } else if (event.type === 'turn/end' && startedAt > 0) {
      const kind = event.data && event.data.reason && typeof event.data.reason.kind === 'string'
        ? event.data.reason.kind
        : 'completed'
      const ms = at - startedAt
      if ((kind === 'completed' || kind === '') && ms >= MIN_MS && ms <= MAX_MS) {
        turns.push({ ms, steps, at })
      }
      startedAt = 0
    }
  }
  return turns
}

const files = findSessionFiles(sessionsDir)
const collected = []
for (const file of files.slice(0, maxFiles)) {
  const turns = turnsFromSession(file.path)
  for (const turn of turns) collected.push(turn)
  if (collected.length >= maxTurns) break
}
collected.sort((a, b) => a.at - b.at)
const imported = collected.slice(-maxTurns)

let existing = []
try {
  const parsed = JSON.parse(readFileSync(target, 'utf8'))
  if (Array.isArray(parsed.samples)) existing = parsed.samples
} catch { /* first run */ }

const byAt = new Map()
for (const sample of existing) {
  if (sample && Number.isFinite(Number(sample.at))) byAt.set(Number(sample.at), sample)
}
for (const sample of imported) byAt.set(sample.at, sample)
const merged = Array.from(byAt.values()).sort((a, b) => Number(a.at) - Number(b.at)).slice(-LIMIT)

console.log(`session files scanned: ${Math.min(files.length, maxFiles)}/${files.length}`)
console.log(`turns found: ${imported.length}, existing: ${existing.length}, merged: ${merged.length}`)
if (imported.length > 0) {
  const durations = imported.map((item) => item.ms).sort((a, b) => a - b)
  const median = durations[Math.floor(durations.length / 2)]
  console.log(`imported median: ${(median / 1000).toFixed(1)} s`)
}
if (dryRun) {
  console.log('dry run: history file not written')
} else if (merged.length > 0) {
  mkdirSync(join(dshHome, 'task-eta'), { recursive: true })
  const temp = target + '.tmp'
  writeFileSync(temp, JSON.stringify({ version: 1, samples: merged }, null, 2) + '\n', 'utf8')
  renameSync(temp, target)
  console.log('written:', target)
}
