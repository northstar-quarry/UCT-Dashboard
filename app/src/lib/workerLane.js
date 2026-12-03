// app/src/lib/workerLane.js
//
// ─── ⭐ ONE LANE TO A WORKER, WITH THE RULES THE PAGE'S WORKERS LEARNED ONE BY ONE (2026-12-01, A1a) ──────────────────
//
// Two workers on the page each grew the same rules in their own words: the bars-pack ingest (lib/barsPackWorkerClient.js)
// and the history-lake decoder (data/historyLake/decoder.js). A third (the derive worker, data/derive/) would have grown
// them a third time. This is the one copy, for every worker written from now on (the two above keep their own until each
// is moved onto it, one PR at a time):
//
//   • DEAD FOR THE PAGE. A worker that cannot start, errors, cannot clone a message, or misses a job's deadline fails every
//     time after: it is terminated and never started again this page load. Every job it held (posted or queued) is
//     re-run INLINE from the caller's own job (`runInline(job)`), each settled exactly once; every later job runs inline.
//     So a broken worker can cost main-thread time, never an answer.
//   • A POSTED JOB'S DEADLINE (2,000 ms). A worker can stop answering with no `onerror` (killed under memory pressure, a
//     hung module). A job unanswered this long kills the worker as above. Measured on a MONOTONIC clock: a timer that
//     fires far past its time (the tab was frozen, the worker with it, and is healthy) re-arms ONCE from now instead.
//   • INLINE UNTIL READY. A first answer never waits for a worker's module to load: until the worker posts `{ready:true}`
//     a job runs inline (the worker is started by that first job, or earlier by `warm()`).
//   • SUPERSEDE. A job given a `supersede` key replaces the job of the same key still waiting in the queue (the older one
//     rejects `SupersededError`, never posted); one of the same key already posted is cancelled in the worker
//     (`cancelMessage(id)`), and its late answer dropped.
//   • ABORT WHILE QUEUED. A job whose `signal` aborts while it waits is dropped, never posted, and rejects the abort; one
//     already posted is cancelled in the worker the same way.
//   • URGENT BEFORE BACKGROUND. At most `inFlight` jobs are posted at once; the rest wait here, where an urgent job (a
//     paint waits on it, or `isUrgent()` became true while it waited) is posted ahead of every background one.
//   • IDLE TERMINATE. With nothing posted or waiting for `idleMs` the worker is terminated (not dead: the next job starts
//     it again). A parked worker keeps its heap for the rest of the session.
//
// Protocol (the worker's side): it receives `{ id, ...payload }` and answers `{ id, ok: true, value }` or
// `{ id, ok: false, message, cancelled? }`; once, when its module has loaded, `{ ready: true }`. Other messages are
// handed to `onOther(msg)`.
//
// ⛔ A JOB'S TRANSFERS ARE THE CALLER'S TO MAKE SAFE. `toMessage(job)` builds what is posted and what is transferred;
// anything transferred is detached on this side, so an inline re-run must not need it (copy first, as decoder.js does,
// or post buffers the page keeps no other reader of).

export const WORKER_JOB_DEADLINE_MS = 2000
export const IDLE_TERMINATE_MS = 30000
export const DEFAULT_IN_FLIGHT = 2

export class SupersededError extends Error {
  constructor() { super('superseded by a newer job'); this.name = 'SupersededError' }
}
const abortError = (signal) => signal?.reason ?? new DOMException('The job was aborted', 'AbortError')
const _isUrgent = (j) => { if (j.urgent) return true; try { return !!j.isUrgent?.() } catch { return false } }

/**
 * @param {object} o
 * @param {(() => Worker) | null} o.makeWorker       null: always inline (no Worker on this platform)
 * @param {(job: any) => any} o.runInline             the same answer on the page (may return a Promise)
 * @param {(job: any) => {payload: object, transfer?: Transferable[]}} [o.toMessage]
 * @param {(id: number) => object | null} [o.cancelMessage]   what tells the worker to drop a posted job (null: none)
 * @param {() => boolean} [o.disabled]                 true: every job inline, the worker never started
 */
export function createWorkerLane({
  makeWorker,
  runInline,
  toMessage = (job) => ({ payload: { job }, transfer: [] }),
  cancelMessage = null,
  onOther = null,
  disabled = () => false,
  inlineUntilReady = true,
  inFlight = DEFAULT_IN_FLIGHT,
  deadlineMs = WORKER_JOB_DEADLINE_MS,
  idleMs = IDLE_TERMINATE_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()),
  yieldTask = (fn) => setTimeout(fn, 0),
} = {}) {
  let worker = null
  let ready = false
  let dead = !makeWorker
  let nextId = 1
  let idleTimer = null
  const pending = new Map()   // id -> entry, posted to the worker
  const queue = []            // entries not yet posted (oldest first)
  const stats = { inline: 0, worker: 0, fallback: 0, superseded: 0, dropped: 0, cancelled: 0, deadline: 0, graced: 0, started: 0, idleTerminated: 0 }

  const disarm = (e) => { if (e.timer != null) { try { clearTimer(e.timer) } catch { /* gone */ } e.timer = null } }
  const unlisten = (e) => { if (e.signal && e.onAbort) { e.signal.removeEventListener('abort', e.onAbort); e.onAbort = null } }
  const settle = (e, fn, v) => { if (e.done) return; e.done = true; disarm(e); unlisten(e); fn(v) }
  const resolveE = (e, v) => settle(e, e.resolve, v)
  const rejectE = (e, err) => settle(e, e.reject, err)

  function inline(e) {
    if (e.done) return
    if (e.signal?.aborted) { stats.dropped += 1; rejectE(e, abortError(e.signal)); return }
    stats.fallback += 1
    let v
    try { v = runInline(e.job) } catch (err) { rejectE(e, err); return }
    Promise.resolve(v).then((x) => resolveE(e, x), (err) => rejectE(e, err))
  }

  const terminate = () => {
    if (worker) { try { worker.terminate() } catch { /* already gone */ } }
    worker = null
    ready = false
  }
  function armIdle() {
    if (idleTimer !== null) { try { clearTimer(idleTimer) } catch { /* gone */ } }
    idleTimer = setTimer(() => {
      idleTimer = null
      if (!pending.size && !queue.length && worker) { stats.idleTerminated += 1; terminate() }
    }, idleMs)
  }
  const disarmIdle = () => { if (idleTimer !== null) { try { clearTimer(idleTimer) } catch { /* gone */ } idleTimer = null } }

  function die() {
    if (dead) return
    dead = true
    disarmIdle()
    const jobs = [...pending.values(), ...queue.splice(0)]
    pending.clear()
    terminate()
    // an urgent job is answered at once; every background one in a task of its own (a dead worker never stalls the page
    // in one task), an urgent one first
    const later = []
    for (const e of jobs) { disarm(e); if (_isUrgent(e)) inline(e); else later.push(e) }
    const drain = () => {
      const i = later.findIndex(_isUrgent)
      const e = i > 0 ? later.splice(i, 1)[0] : later.shift()
      if (e) inline(e)
      if (later.length) yieldTask(drain)
    }
    if (later.length) yieldTask(drain)
  }

  function cancelPosted(id) {
    if (!cancelMessage || !worker) return
    const m = cancelMessage(id)
    if (m) { try { worker.postMessage(m) } catch { /* the worker's answer is dropped anyway */ } }
  }

  function start() {
    if (dead || worker || disabled()) return
    try { worker = makeWorker() } catch { worker = null; die(); return }
    stats.started += 1
    worker.onmessage = (ev) => {
      const m = ev?.data || {}
      if (m.ready) { ready = true; pump(); return }
      if (m.id == null) { if (onOther) { try { onOther(m) } catch { /* a listener never breaks the lane */ } } return }
      const e = pending.get(m.id)
      if (!e) return                       // settled already (inline, cancelled, superseded): a late answer is dropped
      pending.delete(m.id)
      if (m.ok) resolveE(e, m.value)
      else if (m.cancelled) { stats.cancelled += 1; rejectE(e, e.signal?.aborted ? abortError(e.signal) : new SupersededError()) }
      else rejectE(e, new Error(m.message || 'worker job failed'))
      pump()
      if (!pending.size && !queue.length) armIdle()
    }
    worker.onerror = (ev) => { try { ev?.preventDefault?.() } catch { /* nothing to stop */ } die() }
    worker.onmessageerror = () => die()
  }

  function post(e) {
    const id = nextId++
    e.id = id
    let msg
    try { msg = toMessage(e.job) } catch (err) { rejectE(e, err); return }
    pending.set(id, e)
    stats.worker += 1
    e.postedAt = now()
    const fire = () => {
      e.timer = null
      if (pending.get(id) !== e) return
      const late = now() - e.postedAt - deadlineMs
      if (late > deadlineMs && !e.graced) {
        e.graced = true
        stats.graced += 1
        e.postedAt = now()
        e.timer = setTimer(fire, deadlineMs)
        return
      }
      stats.deadline += 1
      die()
    }
    e.timer = setTimer(fire, deadlineMs)
    try {
      worker.postMessage({ ...msg.payload, id }, msg.transfer || [])
    } catch {
      pending.delete(id); stats.worker -= 1; disarm(e); inline(e)
    }
  }
  function nextEntry() {
    const i = queue.findIndex(_isUrgent)
    return i > 0 ? queue.splice(i, 1)[0] : queue.shift()
  }
  function pump() {
    while (!dead && worker && (ready || !inlineUntilReady) && pending.size < inFlight && queue.length) post(nextEntry())
  }

  /**
   * Run one job. Resolves the worker's (or the inline) answer; rejects the abort, `SupersededError`, or a job's error.
   * @param {any} job
   * @param {{urgent?: boolean, isUrgent?: () => boolean, signal?: AbortSignal, supersede?: string}} [opts]
   */
  function run(job, { urgent = false, isUrgent = null, signal = null, supersede = null } = {}) {
    if (signal?.aborted) return Promise.reject(abortError(signal))
    return new Promise((resolve, reject) => {
      const e = { job, resolve, reject, urgent, isUrgent, signal, supersede, onAbort: null, timer: null, done: false, id: null }
      if (supersede != null) {
        for (let i = queue.length - 1; i >= 0; i--) {
          const q = queue[i]
          if (q.supersede === supersede) { queue.splice(i, 1); stats.superseded += 1; rejectE(q, new SupersededError()) }
        }
        for (const [id, p] of pending) {
          if (p.supersede === supersede) { pending.delete(id); stats.superseded += 1; cancelPosted(id); rejectE(p, new SupersededError()) }
        }
      }
      if (dead || disabled()) { stats.inline += 1; inline(e); return }
      start()
      if (dead) { stats.inline += 1; inline(e); return }
      if (inlineUntilReady && !ready) { stats.inline += 1; inline(e); return }
      disarmIdle()
      if (signal) {
        e.onAbort = () => {
          const i = queue.indexOf(e)
          if (i >= 0) { queue.splice(i, 1); stats.dropped += 1; rejectE(e, abortError(signal)); return }
          if (e.id != null && pending.get(e.id) === e) {
            pending.delete(e.id); stats.dropped += 1; cancelPosted(e.id); rejectE(e, abortError(signal))
            pump()
            if (!pending.size && !queue.length) armIdle()
          }
        }
        signal.addEventListener('abort', e.onAbort, { once: true })
      }
      queue.push(e)
      pump()
    })
  }

  /** Post a message that answers nothing (`input`, `drop`...) to a live, ready worker; false when there is none. */
  function send(msg, transfer = []) {
    if (dead || !worker || !ready) return false
    try { worker.postMessage(msg, transfer); return true } catch { return false }
  }

  return {
    run,
    send,
    warm: start,
    isDead: () => dead,
    isReady: () => ready && !!worker && !dead,
    hasWorker: () => worker !== null,
    stats: () => ({ ...stats, ready, dead, pending: pending.size, queued: queue.length }),
    /** Tests / teardown: terminate the worker (not dead). */
    terminate: () => { disarmIdle(); terminate() },
  }
}
