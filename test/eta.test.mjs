import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { statsOf } from '../index.js'

function loadClient() {
  let loaded
  globalThis.window = {
    __ModuleLoader__: { load(def) { loaded = def } },
  }
  globalThis.document = undefined
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const fn = new Function('window', source)
  fn(globalThis.window)
  const mod = loaded.factory((name) => {
    if (name === 'react') return { createElement() {} }
    throw new Error('unexpected require ' + name)
  })
  return mod.__test
}

const client = loadClient()

test('median handles odd and even samples', () => {
  assert.equal(client.median([3000, 1000, 2000]), 2000)
  assert.equal(client.median([1000, 2000, 3000, 4000]), 2500)
  assert.equal(client.median([]), 0)
})

test('estimate prefers session median over global stats', () => {
  const activity = {
    history: [
      { phase: 'done', wallMs: 60000 },
      { phase: 'done', wallMs: 120000 },
      { phase: 'done', wallMs: 90000 },
    ],
  }
  const est = client.estimateFromActivity(activity, { n: 50, medianMs: 999000 })
  assert.equal(est.source, 'session')
  assert.equal(est.ms, 90000)
  assert.equal(est.n, 3)
  assert.match(client.estimateNote(est), /本会话近 3 轮/)
})

test('estimate falls back to global stats when session has no samples', () => {
  const est = client.estimateFromActivity({ history: [] }, { n: 12, medianMs: 135000 })
  assert.equal(est.source, 'global')
  assert.equal(est.ms, 135000)
  assert.match(client.estimateNote(est), /跨会话 12 轮/)
})

test('estimate uses a single session sample before a small global pool', () => {
  const est = client.estimateFromActivity({ history: [{ phase: 'done', wallMs: 45000 }] }, { n: 2, medianMs: 999000 })
  assert.equal(est.source, 'session-one')
  assert.equal(est.ms, 45000)
  assert.match(client.estimateNote(est), /未必准确/)
})

test('estimate is null when nothing usable exists', () => {
  assert.equal(client.estimateFromActivity({ history: [] }, { n: 0, medianMs: 0 }), null)
  assert.equal(client.estimateFromActivity(undefined, undefined), null)
  assert.equal(client.estimateFromActivity({ history: [{ wallMs: 200 }] }, null), null)
})

test('error and aborted turns do not pollute session estimate when done samples exist', () => {
  const activity = {
    history: [
      { phase: 'done', wallMs: 120000 },
      { phase: 'error', wallMs: 5000 },
      { phase: 'aborted', wallMs: 3000 },
      { phase: 'done', wallMs: 180000 },
    ],
  }
  const est = client.estimateFromActivity(activity, null)
  assert.equal(est.ms, 150000)
  assert.equal(est.n, 2)
})

test('duration formatting', () => {
  assert.equal(client.formatDuration(42000), '42 秒')
  assert.equal(client.formatDuration(135000), '2 分 15 秒')
  assert.equal(client.formatDuration(600000), '10 分钟')
  assert.equal(client.formatDuration(3660000), '1 小时 1 分')
  assert.equal(client.formatClock(135000), '2:15')
  assert.equal(client.formatClock(3723000), '1:02:03')
})

test('todo progress and finish summary', () => {
  assert.equal(client.todoProgress(null), null)
  assert.deepEqual(client.todoProgress([
    { status: 'completed' }, { status: 'pending' }, { status: 'completed' },
  ]), { done: 2, total: 3 })
  const done = client.summarizeFinish('done', 135000, 120000)
  assert.equal(done.title, '本轮任务已完成')
  assert.match(done.detail, /用时 2 分 15 秒/)
  assert.match(done.detail, /慢 15 秒/)
})

test('host stats compute n and median', () => {
  const stats = statsOf([{ ms: 120000 }, { ms: 60000 }, { ms: 90000 }, { ms: 500 }])
  assert.equal(stats.n, 3)
  assert.equal(stats.medianMs, 90000)
  assert.equal(stats.p25Ms, 90000)
  assert.equal(stats.p75Ms, 120000)
  assert.equal(statsOf([]).n, 0)
})
