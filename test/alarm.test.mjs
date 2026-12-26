import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const CHIME_PATH = '/api/dsh-task-eta/chime'
const ALARM_KEY = 'dsh-task-eta:alarm:v1'

const fake = {
  store: new Map(),
  intervals: new Map(),
  intervalSeq: 0,
  listeners: new Map(),
  calls: [],
  notifications: [],
  nextNow: 0,
}

fake.localStorage = {
  getItem: (key) => (fake.store.has(key) ? fake.store.get(key) : null),
  setItem: (key, value) => { fake.store.set(key, String(value)) },
  removeItem: (key) => { fake.store.delete(key) },
}
fake.setInterval = (fn, ms) => {
  const id = ++fake.intervalSeq
  fake.intervals.set(id, { fn, ms })
  return id
}
fake.clearInterval = (id) => { fake.intervals.delete(id) }
fake.addEventListener = (type, fn) => {
  if (!fake.listeners.has(type)) fake.listeners.set(type, new Set())
  fake.listeners.get(type).add(fn)
}
fake.dispatch = (type, event) => {
  for (const fn of fake.listeners.get(type) || []) fn(event)
}
fake.fetch = (path, init) => {
  fake.calls.push({ path, method: init && init.method, body: init && init.body ? JSON.parse(init.body) : undefined })
  return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
}
fake.Notification = class FakeNotification {
  constructor(title, options) { fake.notifications.push({ title, ...options }) }
  static permission = 'granted'
  static requestPermission() { return Promise.resolve('granted') }
}
fake.__ModuleLoader__ = { load(def) { fake._def = def } }

function resetFake(now) {
  fake.store.clear()
  fake.intervals.clear()
  fake.listeners.clear()
  fake.calls.length = 0
  fake.notifications.length = 0
  fake.nextNow = now
}

resetFake(1700000000000)
const realNow = Date.now
Date.now = () => fake.nextNow

globalThis.window = fake
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const load = new Function('window', source)
load(fake)
const mod = fake._def.factory((name) => {
  if (name === 'react') return { createElement() {} }
  throw new Error('unexpected require ' + name)
})
const client = mod.__test

const MIN = 60000

test('setting an alarm persists it, starts a timer and notifies subscribers', (t) => {
  const base = fake.nextNow
  resetFake(base)
  const store = client.createAlarmStore()
  let notified = 0
  const off = store.subscribe(() => { notified += 1 })

  assert.equal(store.get(), null)
  assert.equal(fake.intervals.size, 0)

  store.set({ sid: 's1', turn: 3, minutes: 10, dueAt: base + 10 * MIN, setAt: base })

  assert.equal(notified, 1)
  assert.equal(store.get().sid, 's1')
  assert.equal(store.get().minutes, 10)
  assert.equal(store.get().dueAt, base + 10 * MIN)
  assert.equal(fake.intervals.size, 1)
  assert.equal(fake.intervals.values().next().value.ms, 500)
  const stored = JSON.parse(fake.localStorage.getItem(client.ALARM_KEY))
  assert.equal(stored.turn, 3)
  assert.equal(stored.firedAt, undefined)

  off()
  store.clear()
})

test('tick before due time does nothing; at due time it fires once with chime and notification', async (t) => {
  const base = fake.nextNow
  resetFake(base)
  const store = client.createAlarmStore()
  const dueAt = base + 10 * MIN
  store.set({ sid: 's1', turn: 3, minutes: 10, dueAt, setAt: base })

  fake.nextNow = dueAt - 1
  store.tick()
  assert.equal(store.get().firedAt, undefined)
  assert.equal(fake.calls.length, 0)
  assert.equal(fake.notifications.length, 0)

  fake.nextNow = dueAt + 400
  store.tick()
  assert.equal(store.get().firedAt, dueAt + 400)
  assert.equal(fake.intervals.size, 0, 'timer stops after firing')
  const chime = fake.calls.find((call) => call.path === CHIME_PATH)
  assert.ok(chime, 'chime endpoint called')
  assert.equal(chime.method, 'POST')
  assert.deepEqual(chime.body, { kind: 'check', seconds: 30 })
  assert.equal(fake.notifications.length, 1)
  assert.match(fake.notifications[0].title, /回看提醒/)
  assert.match(fake.notifications[0].body, /已到 10 分钟/)
  const stored = JSON.parse(fake.localStorage.getItem(client.ALARM_KEY))
  assert.equal(stored.firedAt, dueAt + 400)
  await Promise.resolve()

  // A second tick must not ring again.
  fake.calls.length = 0
  fake.notifications.length = 0
  store.tick()
  assert.equal(fake.calls.length, 0)
  assert.equal(fake.notifications.length, 0)

  store.clear()
})

test('clear() removes persisted alarm and stops the timer', () => {
  const base = fake.nextNow
  resetFake(base)
  const store = client.createAlarmStore()
  store.set({ sid: 's1', turn: 3, minutes: 30, dueAt: base + 30 * MIN, setAt: base })
  assert.equal(fake.intervals.size, 1)
  store.clear()
  assert.equal(store.get(), null)
  assert.equal(fake.localStorage.getItem(client.ALARM_KEY), null)
  assert.equal(fake.intervals.size, 0)
})

test('alarms overdue by more than 15 minutes are dropped silently', () => {
  const base = fake.nextNow
  resetFake(base)
  const store = client.createAlarmStore()
  const dueAt = base + 10 * MIN
  store.set({ sid: 's1', turn: 3, minutes: 10, dueAt, setAt: base })
  fake.nextNow = dueAt + 15 * MIN + 1
  store.tick()
  assert.equal(store.get(), null)
  assert.equal(fake.localStorage.getItem(client.ALARM_KEY), null)
  assert.equal(fake.calls.length, 0)
  assert.equal(fake.notifications.length, 0)
  assert.equal(fake.intervals.size, 0)
})

test('a stored alarm is restored on startup and fires within the 15-minute grace window', () => {
  const base = fake.nextNow
  resetFake(base)
  const dueAt = base - 2 * MIN
  fake.localStorage.setItem(client.ALARM_KEY, JSON.stringify({ sid: 's2', turn: 7, minutes: 10, dueAt, setAt: base - 12 * MIN }))
  const store = client.createAlarmStore()
  assert.equal(store.get().sid, 's2')
  assert.equal(fake.intervals.size, 1)
  store.tick()
  assert.equal(store.get().firedAt, base)
  const chime = fake.calls.find((call) => call.path === CHIME_PATH)
  assert.deepEqual(chime.body, { kind: 'check', seconds: 30 })
  assert.equal(fake.notifications.length, 1)
  store.clear()
})

test('corrupt storage is ignored and storage events refresh the in-memory alarm', () => {
  const base = fake.nextNow
  resetFake(base)
  fake.localStorage.setItem(client.ALARM_KEY, '{not json')
  const store = client.createAlarmStore()
  assert.equal(store.get(), null)

  fake.localStorage.setItem(client.ALARM_KEY, JSON.stringify({ sid: 's3', turn: 1, minutes: 10, dueAt: base + MIN, setAt: base }))
  fake.dispatch('storage', { key: client.ALARM_KEY })
  assert.equal(store.get().sid, 's3')
  assert.equal(fake.intervals.size, 1)

  fake.dispatch('storage', { key: 'unrelated' })
  assert.equal(store.get().sid, 's3')
  store.clear()
})

test('cleanup', () => {
  Date.now = realNow
})
