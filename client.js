/**
 * dsh-task-eta — browser half.
 *
 * Adds one compact strip above the DSH composer while an agent turn is live:
 *   · estimated total duration (from this session's finished turns and the
 *     cross-session median kept by the host half), shown immediately at start;
 *   · live progress bar, elapsed / remaining time and current step number;
 *   · one-click "remind me in 10 / 30 minutes" check-back timers;
 *   · completion chime + desktop notification when the turn ends.
 *
 * Turn state is read from the `workStatus` session projection supplied by
 * dsh-work-status (required companion). This file never reads prompts or
 * mutates session data.
 */
window.__ModuleLoader__.load({
  id: 'dsh-task-eta',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-task-eta'
    const SLOT = 'conversation.input.dock'
    const ENTRY_ID = 'task-eta'
    const ORDER = 35
    const STYLE_ID = 'dsh-task-eta-style'
    const ALARM_KEY = 'dsh-task-eta:alarm:v1'
    const MIN_SAMPLE_MS = 1000
    const LIVE_PHASES = new Set(['thinking', 'tool', 'writing'])
    const FINISHED_PHASES = new Set(['done', 'error', 'aborted'])
    const CHECK_BACK_MINUTES = [10, 30]

    // ── pure helpers (also exposed on __test) ───────────────────────────────

    function median(values) {
      const sorted = values.slice().sort((left, right) => left - right)
      if (sorted.length === 0) return 0
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    }

    function isSample(ms) {
      return Number.isFinite(ms) && ms >= MIN_SAMPLE_MS
    }

    function sessionSamples(activity) {
      const history = activity && Array.isArray(activity.history) ? activity.history : []
      const done = history
        .filter((item) => item && (item.phase === undefined || item.phase === 'done'))
        .map((item) => Number(item.wallMs))
        .filter(isSample)
      if (done.length > 0) return done
      return history.map((item) => Number(item && item.wallMs)).filter(isSample)
    }

    /**
     * Estimate the current turn's wall-clock duration.
     * Prefer the median of up to 12 recent turns in this session; when the
     * session has fewer than two usable samples fall back to the host's
     * cross-session median (when at least three samples exist), else one
     * lone session sample, else nothing. Never invents a number.
     */
    function estimateFromActivity(activity, globalStats) {
      const samples = sessionSamples(activity).slice(-12)
      if (samples.length >= 2) {
        return { ms: median(samples), n: samples.length, source: 'session' }
      }
      const globalN = Number(globalStats && globalStats.n) || 0
      const globalMs = Number(globalStats && globalStats.medianMs) || 0
      if (globalN >= 3 && globalMs >= MIN_SAMPLE_MS) {
        return { ms: Math.round(globalMs), n: globalN, source: 'global' }
      }
      if (samples.length === 1) {
        return { ms: Math.round(samples[0]), n: 1, source: 'session-one' }
      }
      if (globalN >= 1 && globalMs >= MIN_SAMPLE_MS) {
        return { ms: Math.round(globalMs), n: globalN, source: 'global' }
      }
      return null
    }

    function estimateNote(estimate) {
      if (!estimate) return ''
      if (estimate.source === 'session') return `按本会话近 ${estimate.n} 轮中位数估算`
      if (estimate.source === 'session-one') return '仅 1 轮历史参考，未必准确'
      return `按跨会话 ${estimate.n} 轮中位数估算`
    }

    function formatDuration(ms) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      if (total < 60) return `${total} 秒`
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      if (minutes < 60) return seconds === 0 ? `${minutes} 分钟` : `${minutes} 分 ${seconds} 秒`
      const hours = Math.floor(minutes / 60)
      const rest = minutes % 60
      return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`
    }

    function formatClock(ms) {
      const total = Math.max(0, Math.round(Number(ms) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      const mm = String(minutes).padStart(2, '0')
      const ss = String(seconds).padStart(2, '0')
      return hours > 0 ? `${hours}:${mm}:${ss}` : `${minutes}:${ss}`
    }

    function todoProgress(todos) {
      if (!Array.isArray(todos) || todos.length === 0) return null
      const done = todos.filter((item) => item && item.status === 'completed').length
      return { done, total: todos.length }
    }

    function summarizeFinish(kind, wallMs, estimateMs) {
      const title = kind === 'done' ? '本轮任务已完成' : kind === 'aborted' ? '本轮任务已停止' : '本轮任务出错结束'
      let detail = `用时 ${formatDuration(wallMs)}`
      if (estimateMs > 0) {
        const delta = wallMs - estimateMs
        if (Math.abs(delta) < 1000) detail += `（预计约 ${formatDuration(estimateMs)}，基本吻合）`
        else detail += `（预计约 ${formatDuration(estimateMs)}，${delta > 0 ? '慢' : '快'} ${formatDuration(Math.abs(delta))}）`
      }
      return { title, detail }
    }

    // ── styles ──────────────────────────────────────────────────────────────

    const CSS = `
.dte-root { width: 100%; box-sizing: border-box; font-size: 12px; line-height: 1.45; }
.dte-root * { box-sizing: border-box; }
.dte-card {
  width: 100%; padding: 8px 12px 7px; border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24));
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.07));
  color: var(--dsw-alias-label-primary, #1f2329);
  display: flex; flex-direction: column; gap: 6px;
  animation: dte-in .18s ease-out;
}
.dte-card[data-mode="done"] { border-color: color-mix(in srgb, var(--dsw-alias-good, #1a7f37) 45%, transparent); }
.dte-card[data-mode="error"] { border-color: color-mix(in srgb, var(--dsw-alias-danger, #dc2626) 45%, transparent); }
.dte-card[data-mode="alarm"] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 55%, transparent); }
.dte-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; }
.dte-title { font-weight: 600; flex: none; }
.dte-est { color: var(--dsw-alias-brand-primary, #2563eb); font-weight: 600; flex: none; font-variant-numeric: tabular-nums; }
.dte-stat { color: var(--dsw-alias-label-secondary, #4b5563); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dte-step { padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.12)); color: var(--dsw-alias-label-secondary, #4b5563); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dte-over { color: var(--dsw-alias-warning, #b7791f); font-weight: 600; }
.dte-spacer { flex: 1 1 auto; min-width: 4px; }
.dte-track { height: 6px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.16)); position: relative; }
.dte-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary, #3b82f6); transition: width .5s linear; min-width: 2px; }
.dte-card[data-over="true"] .dte-fill { background: var(--dsw-alias-warning, #d97706); }
.dte-fill[data-indeterminate="true"] { width: 35%; animation: dte-slide 1.4s ease-in-out infinite alternate; opacity: .75; }
.dte-sub { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; color: var(--dsw-alias-label-tertiary, #8a8f98); font-size: 11px; }
.dte-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 330px; }
.dte-btn {
  appearance: none; border: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28));
  background: transparent; color: var(--dsw-alias-label-secondary, #4b5563);
  border-radius: 999px; padding: 1px 8px; font-size: 11px; line-height: 18px; cursor: pointer;
  font-family: inherit; white-space: nowrap;
}
.dte-btn:hover { background: var(--dsw-alias-bg-layer-1, rgba(127,127,127,.12)); color: var(--dsw-alias-label-primary, #1f2329); }
.dte-btn[data-primary="true"] { border-color: var(--dsw-alias-brand-primary, #3b82f6); color: var(--dsw-alias-brand-primary, #2563eb); }
.dte-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #3b82f6); outline-offset: 1px; }
.dte-alarm { color: var(--dsw-alias-brand-primary, #2563eb); font-variant-numeric: tabular-nums; white-space: nowrap; }
.dte-ok { color: var(--dsw-alias-good, #1a7f37); font-weight: 600; }
.dte-alert { color: var(--dsw-alias-brand-primary, #2563eb); font-weight: 600; }
@keyframes dte-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
@keyframes dte-slide { from { transform: translateX(-15%); } to { transform: translateX(185%); } }
@media (prefers-reduced-motion: reduce) {
  .dte-card { animation: none; }
  .dte-fill { transition: none; }
  .dte-fill[data-indeterminate="true"] { animation: none; width: 100%; opacity: .35; }
}
`

    function installStyle(doc) {
      if (!doc || !doc.head) return () => {}
      let element = doc.getElementById(STYLE_ID)
      if (!element) {
        element = doc.createElement('style')
        element.id = STYLE_ID
        element.textContent = CSS
        doc.head.appendChild(element)
      }
      return () => {
        try { element.remove() } catch { /* ignore */ }
      }
    }

    // ── host API / notifications ────────────────────────────────────────────

    function api(path, body) {
      try {
        const init = body === undefined
          ? { method: 'GET' }
          : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        return window.fetch(path, init)
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null)
      } catch {
        return Promise.resolve(null)
      }
    }

    function playChime(kind, seconds) {
      void api('/api/dsh-task-eta/chime', { kind, seconds })
    }

    function stopChime() {
      void api('/api/dsh-task-eta/stop', {})
    }

    function canNotify() {
      return typeof window !== 'undefined' && typeof window.Notification === 'function'
    }

    function requestNotifyPermission() {
      if (!canNotify()) return
      try {
        const N = window.Notification
        if (N.permission === 'default' && typeof N.requestPermission === 'function') {
          const pending = N.requestPermission()
          if (pending && typeof pending.catch === 'function') pending.catch(() => {})
        }
      } catch { /* ignore */ }
    }

    function notify(title, body) {
      if (!canNotify()) return
      try {
        const N = window.Notification
        const show = () => {
          try { new N(title, { body, tag: 'dsh-task-eta', renotify: true }) } catch { /* ignore */ }
        }
        if (N.permission === 'granted') show()
        else if (N.permission !== 'denied' && typeof N.requestPermission === 'function') {
          const pending = N.requestPermission()
          if (pending && typeof pending.then === 'function') {
            pending.then((value) => { if (value === 'granted') show() }).catch(() => {})
          }
        }
      } catch { /* ignore */ }
    }

    // ── persistent check-back alarm store ───────────────────────────────────

    function readStoredAlarm() {
      try {
        const raw = window.localStorage.getItem(ALARM_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed.dueAt !== 'number' || typeof parsed.sid !== 'string') return null
        return parsed
      } catch {
        return null
      }
    }

    function createAlarmStore() {
      let alarm = readStoredAlarm()
      const listeners = new Set()
      let timer = null

      function persist() {
        try {
          if (alarm === null) window.localStorage.removeItem(ALARM_KEY)
          else window.localStorage.setItem(ALARM_KEY, JSON.stringify(alarm))
        } catch { /* ignore */ }
      }

      function emit() {
        for (const listener of Array.from(listeners)) {
          try { listener() } catch { /* ignore */ }
        }
      }

      function syncTimer() {
        const needs = alarm !== null && !alarm.firedAt
        if (needs && timer === null) timer = window.setInterval(tick, 500)
        else if (!needs && timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
      }

      function tick() {
        if (alarm === null || alarm.firedAt) { syncTimer(); return }
        const now = Date.now()
        if (now < alarm.dueAt) return
        // Very overdue means DSH was closed; do not ring hours later.
        if (now - alarm.dueAt > 15 * 60 * 1000) {
          alarm = null
          persist()
          emit()
          syncTimer()
          return
        }
        const minutes = alarm.minutes
        alarm = { ...alarm, firedAt: now }
        persist()
        emit()
        syncTimer()
        playChime('check', 30)
        notify('⏰ 回看提醒时间到了', `已到 ${minutes} 分钟，回来看看 DSH 里的任务进行到哪一步了`)
      }

      function set(next) {
        alarm = { ...next }
        persist()
        emit()
        syncTimer()
      }

      function clear() {
        if (alarm === null) return
        alarm = null
        persist()
        emit()
        syncTimer()
      }

      function refresh() {
        alarm = readStoredAlarm()
        emit()
        syncTimer()
      }

      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', (event) => {
          if (event.key === ALARM_KEY || event.key === null) refresh()
        })
      }

      syncTimer()
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        get: () => alarm,
        set,
        clear,
        tick,
      }
    }

    // ── component ───────────────────────────────────────────────────────────

    function TaskEtaDock({ sid, useProjection, alarmStore }) {
      const projection = typeof useProjection === 'function' ? useProjection : () => undefined
      const activity = projection('workStatus')
      const todos = projection('todos')
      const alarm = React.useSyncExternalStore(alarmStore.subscribe, alarmStore.get, alarmStore.get)

      const phase = activity && typeof activity.phase === 'string' ? activity.phase : 'idle'
      const live = LIVE_PHASES.has(phase)
      const finished = FINISHED_PHASES.has(phase)
      const turn = activity && typeof activity.turn === 'number' ? activity.turn : 0
      const startedAt = activity && typeof activity.startedAt === 'number' ? activity.startedAt : 0
      const endedAt = activity && typeof activity.endedAt === 'number' ? activity.endedAt : 0

      const [now, setNow] = React.useState(() => Date.now())
      const [banner, setBanner] = React.useState(null)
      const [globalStats, setGlobalStats] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        api('/api/dsh-task-eta/stats').then((stats) => { if (alive && stats && typeof stats.n === 'number') setGlobalStats(stats) })
        requestNotifyPermission()
        return () => { alive = false }
      }, [])

      const ticking = live || (banner !== null) || (alarm !== null && !alarm.firedAt)
      React.useEffect(() => {
        if (!ticking) return undefined
        const timer = window.setInterval(() => setNow(Date.now()), 500)
        return () => window.clearInterval(timer)
      }, [ticking])

      const prevRef = React.useRef(null)
      React.useEffect(() => {
        const prev = prevRef.current
        const cur = { sid, turn, phase, startedAt, endedAt }
        prevRef.current = cur
        if (prev === null) return
        const same = prev.sid === sid && prev.turn === turn
        if (same && LIVE_PHASES.has(prev.phase) && FINISHED_PHASES.has(phase) && startedAt > 0) {
          const wallMs = Math.max(0, (endedAt >= startedAt ? endedAt : Date.now()) - startedAt)
          const estimate = estimateFromActivity(activity, globalStats)
          const estimateMs = estimate ? estimate.ms : 0
          setBanner({ sid, turn, kind: phase, wallMs, estimateMs })
          const pending = alarmStore.get()
          if (pending && pending.sid === sid && pending.turn === turn) alarmStore.clear()
          playChime('done', phase === 'done' ? 15 : 8)
          const label = phase === 'done' ? '✅ 任务完成' : phase === 'aborted' ? '⏹ 任务已停止' : '⚠ 任务出错结束'
          const summary = summarizeFinish(phase, wallMs, estimateMs)
          notify(label, summary.detail)
          if (phase === 'done') {
            api('/api/dsh-task-eta/record', { durationMs: wallMs, steps: Number(activity && activity.step) || 0, ok: true })
              .then((stats) => { if (stats && typeof stats.n === 'number') setGlobalStats(stats) })
          }
        }
      }, [sid, turn, phase, startedAt, endedAt, activity, globalStats, alarmStore])

      React.useEffect(() => {
        if (live && banner && banner.sid === sid) setBanner(null)
      }, [live, banner, sid])

      const completion = banner && banner.sid === sid && !live ? banner : null
      const firedAlarm = alarm && alarm.sid === sid && alarm.turn === turn && alarm.firedAt > 0 ? alarm : null
      const pendingAlarm = alarm && alarm.sid === sid && alarm.turn === turn && !alarm.firedAt ? alarm : null

      if (completion) {
        const mode = completion.kind === 'done' ? 'done' : completion.kind === 'aborted' ? 'aborted' : 'error'
        const summary = summarizeFinish(completion.kind, completion.wallMs, completion.estimateMs)
        return h('div', { className: 'dte-root', 'data-skill': 'dsh-task-eta' },
          h('div', { className: 'dte-card', 'data-mode': mode, role: 'status' },
            h('div', { className: 'dte-row' },
              h('span', { className: 'dte-title ' + (mode === 'done' ? 'dte-ok' : mode === 'error' ? 'dte-alert' : '') }, summary.title),
              h('span', { className: 'dte-stat' }, summary.detail),
              h('span', { className: 'dte-spacer' }),
              h('button', {
                type: 'button', className: 'dte-btn', 'data-primary': 'true',
                onClick: () => { setBanner(null); stopChime() },
              }, '知道了')),
          ))
      }

      if (live && firedAlarm) {
        const wall = startedAt > 0 ? Math.max(0, now - startedAt) : 0
        const stepNum = Math.max(1, Number(activity && activity.step) || 1)
        const estimate = estimateFromActivity(activity, globalStats)
        const over = estimate ? wall > estimate.ms : false
        const progressText = estimate
          ? (over ? `已超预计 ${formatClock(wall - estimate.ms)}` : `预计还剩约 ${formatDuration(estimate.ms - wall)}`)
          : '暂无历史预估'
        return h('div', { className: 'dte-root', 'data-skill': 'dsh-task-eta' },
          h('div', { className: 'dte-card', 'data-mode': 'alarm', role: 'status' },
            h('div', { className: 'dte-row' },
              h('span', { className: 'dte-title dte-alert' }, '⏰ 回看提醒到了'),
              h('span', { className: 'dte-stat' }, '任务还在进行'),
              h('span', { className: 'dte-spacer' }),
              h('span', { className: 'dte-step' }, `第 ${stepNum} 步`),
              h('span', { className: 'dte-stat' }, `已用 ${formatClock(wall)}`)),
            h('div', { className: 'dte-sub' },
              h('span', { className: 'dte-note' }, progressText),
              h('span', { className: 'dte-spacer' }),
              h('button', {
                type: 'button', className: 'dte-btn',
                onClick: () => {
                  alarmStore.clear()
                  alarmStore.set({ sid, turn, minutes: 10, dueAt: Date.now() + 10 * 60000, setAt: Date.now() })
                },
              }, '再等 10 分钟'),
              h('button', {
                type: 'button', className: 'dte-btn', 'data-primary': 'true',
                onClick: () => { alarmStore.clear(); stopChime() },
              }, '知道了')))
        )
      }

      if (!live) return null

      const wall = startedAt > 0 ? Math.max(0, now - startedAt) : 0
      const estimate = estimateFromActivity(activity, globalStats)
      const over = estimate ? wall > estimate.ms : false
      const percent = estimate ? Math.min(100, Math.max(0, (wall / estimate.ms) * 100)) : null
      const stepNum = Math.max(1, Number(activity && activity.step) || 1)
      const todo = todoProgress(todos)
      const note = estimate ? estimateNote(estimate) : '完成一轮后将用历史数据预估'

      return h('div', { className: 'dte-root', 'data-skill': 'dsh-task-eta' },
        h('div', { className: 'dte-card', 'data-mode': 'live', 'data-over': over ? 'true' : 'false', role: 'status' },
          h('div', { className: 'dte-row' },
            h('span', { className: 'dte-title' }, '⏱ 本轮任务'),
            h('span', {
              className: 'dte-est',
              title: estimate ? estimateNote(estimate) : '还没有可用的历史耗时，不显示预估',
            }, estimate ? `预计约 ${formatDuration(estimate.ms)}` : '暂无历史预估'),
            h('span', { className: 'dte-step' }, `第 ${stepNum} 步`),
            todo ? h('span', { className: 'dte-step' }, `清单 ${todo.done}/${todo.total}`) : null,
            h('span', { className: 'dte-spacer' }),
            h('span', { className: 'dte-stat' }, `已用 ${formatClock(wall)}`),
            estimate
              ? (over
                ? h('span', { className: 'dte-stat dte-over' }, `已超预计 ${formatClock(wall - estimate.ms)}`)
                : h('span', { className: 'dte-stat' }, `剩余约 ${formatDuration(estimate.ms - wall)}`))
              : null),
          h('div', { className: 'dte-track' },
            h('div', {
              className: 'dte-fill',
              'data-indeterminate': percent === null ? 'true' : undefined,
              style: percent === null ? undefined : { width: percent.toFixed(1) + '%' },
            })),
          h('div', { className: 'dte-sub' },
            h('span', { className: 'dte-note' }, note),
            h('span', { className: 'dte-spacer' }),
            pendingAlarm
              ? [
                  h('span', { key: 'cd', className: 'dte-alarm' },
                    `⏰ ${formatClock(Math.max(0, pendingAlarm.dueAt - now))} 后提醒我`),
                  h('button', {
                    key: 'cancel', type: 'button', className: 'dte-btn',
                    onClick: () => { alarmStore.clear(); stopChime() },
                  }, '取消提醒'),
                ]
              : CHECK_BACK_MINUTES.map((minutes) => h('button', {
                  key: String(minutes), type: 'button', className: 'dte-btn',
                  onClick: () => {
                    requestNotifyPermission()
                    alarmStore.set({ sid, turn, minutes, dueAt: Date.now() + minutes * 60000, setAt: Date.now() })
                  },
                }, `${minutes} 分钟后提醒`))))
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => installStyle(document), 'dsh-task-eta: styles')
        const alarmStore = createAlarmStore()
        ctx.slots.inject(SLOT, () => ctx.slots.register(
          {
            name: SLOT,
            id: ENTRY_ID,
            order: ORDER,
            inject: (sessionId) => ({ sid: sessionId, alarmStore }),
          },
          TaskEtaDock,
        ))
      },
      __test: {
        median,
        estimateFromActivity,
        estimateNote,
        formatDuration,
        formatClock,
        todoProgress,
        summarizeFinish,
        createAlarmStore,
        ALARM_KEY,
      },
    }
  },
})
