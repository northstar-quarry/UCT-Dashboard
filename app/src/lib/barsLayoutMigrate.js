// app/src/lib/barsLayoutMigrate.js
//
// ⚡ (2026-12-02, no record read whole) WHEN THE LAYOUT 1 -> 2 MIGRATION RUNS (what it does is utils/barsIDBMigrate.js `idbMigrateKey`).
// A bar record written before its layout was chunked is deserialised whole by every read of it (the /charts profile's
// worst single task, 190 ms at 4x CPU, was one such read). A write of the key rewrites it chunked; a key nothing writes
// is rewritten here, LAZILY:
//   - never at boot and never in bulk: the walk starts after the page's first chart has drawn (barsPackClient) and
//     takes ONE slice at a time (`idbMigrateStep`: a few records looked at, at most one rewritten);
//   - only in input-quiet idle time: a slice is asked for only when the page has had no press, wheel or typed character
//     for MIGRATE_QUIET_MS and the browser reports idle, and the next one MIGRATE_STEP_GAP_MS after the last answered;
//   - OFF THE MAIN THREAD: the slice runs in a worker (barsLayoutMigrate.worker.js), which opens the same IndexedDB and
//     pays the old record's structured clone there. With no worker (an old engine, a CSP, a worker that failed) the
//     slice runs on the page, ONE record per slice (the fallback the lead accepted: a whole read at idle, once per key);
//   - resumable and bounded: where the walk got to is kept in localStorage (MIGRATE_STORE_KEY), a walk that reached the
//     end is not started again for MIGRATE_REWALK_MS (a pack import or an older tab can write layout 1 again), and
//     MIGRATE_MAX_ERRORS failed slices end it for the page.
//   - it YIELDS: a press while a slice is under way tells the worker to stop (`{ stop: true }`; on the page, the slice
//     asks `shouldStop`), and the migration under way drops what it staged and writes nothing: the store is never held
//     against the page's own read for longer than one of the migration's small transactions;
//   - ONE WALKER ACROSS WINDOWS: `startBarsLayoutMigration` walks only while it holds the Web Lock
//     MIGRATE_LOCK_NAME, asked for with `ifAvailable` (a second window does not walk; a browser with no Web Locks does
//     not walk at all: the records stay as they are, read whole, until a write of the key chunks them);
//   - it ENDS on a schema upgrade or a blocked open (`stop: true` from the slice): the store's connection is closed
//     for the upgrade and this page asks for nothing more.
// Nothing here can lose a row: every safety rule is `idbMigrateKey`'s (one transaction commits a key, the old record
// stays until it does). This module only decides when to ask.
import { idbMigrateStep } from '../utils/barsIDBMigrate'
import { lastPress, ensurePressClock, onPress, PRESS, PRESS_OR_TYPE } from './pressClock'

/** No press, wheel or typed character for this long before a slice is asked for. */
export const MIGRATE_QUIET_MS = 1000
/** Between a slice's answer and the next slice. */
export const MIGRATE_STEP_GAP_MS = 250
/** The page was busy (pressed, or a slice could not be asked): look again after this. */
export const MIGRATE_RETRY_MS = 1000
/** A finished walk is not started again for this long. */
export const MIGRATE_REWALK_MS = 24 * 60 * 60 * 1000
export const MIGRATE_MAX_ERRORS = 3
/** Records looked at per slice in the worker; on the page (no worker) one. */
export const MIGRATE_KEYS_PER_STEP = 8
export const MIGRATE_STORE_KEY = 'uct.barsLayoutMigrate'
/** `localStorage[MIGRATE_OFF_KEY] = '1'` turns the walk off for a browser (support). */
export const MIGRATE_OFF_KEY = 'uct.barsLayoutMigrate.off'
/** The Web Lock one walking window holds. */
export const MIGRATE_LOCK_NAME = 'uct-bars-layout-migrate'

const _lastInput = () => Math.max(lastPress(PRESS), lastPress(PRESS_OR_TYPE))
const _idle = (fn) => {
  try { if (typeof requestIdleCallback === 'function') { requestIdleCallback(() => fn(), { timeout: 5000 }); return } } catch { /* no idle callback */ }
  setTimeout(fn, 0)
}
const _storage = () => { try { return globalThis.localStorage || null } catch { return null } }

/**
 * @param {object} o
 * @param {(() => Worker)|null} [o.makeWorker]   null: no worker, slices run on the page
 * @param {(job:{after:string,maxKeys:number}) => Promise<object>} [o.runOnPage]
 */
export function createLayoutMigration({
  makeWorker = typeof Worker === 'function' ? () => new Worker(new URL('./barsLayoutMigrate.worker.js', import.meta.url), { type: 'module' }) : null,
  runOnPage = (job) => idbMigrateStep(job),
  onInput = (cb) => onPress(cb, [...new Set([...PRESS, ...PRESS_OR_TYPE])]),
  now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h),
  idle = _idle, lastInput = _lastInput, storage = _storage(),
  quietMs = MIGRATE_QUIET_MS, stepGapMs = MIGRATE_STEP_GAP_MS, retryMs = MIGRATE_RETRY_MS, rewalkMs = MIGRATE_REWALK_MS,
  keysPerStep = MIGRATE_KEYS_PER_STEP,
} = {}) {
  let worker = null
  let workerDead = !makeWorker
  let nextId = 1
  const pending = new Map()
  let timer = null
  let running = false
  let inFlight = false
  let errors = 0
  let finish = null
  let offInput = null
  const stats = { steps: 0, examined: 0, migrated: 0, onPage: 0, yielded: 0 }

  const _load = () => {
    try { const v = JSON.parse(storage?.getItem(MIGRATE_STORE_KEY) || 'null'); return v && typeof v === 'object' ? v : {} } catch { return {} }
  }
  const _save = (v) => { try { storage?.setItem(MIGRATE_STORE_KEY, JSON.stringify(v)) } catch { /* the walk starts over next time */ } }
  const _off = () => { try { return storage?.getItem(MIGRATE_OFF_KEY) === '1' } catch { return false } }

  function _killWorker() {
    if (worker) { try { worker.terminate() } catch { /* gone */ } }
    worker = null
  }
  function _worker() {
    if (workerDead) return null
    if (worker) return worker
    try { worker = makeWorker() } catch { workerDead = true; return null }
    worker.onmessage = (e) => {
      const { id, ...res } = e.data || {}
      const p = pending.get(id)
      if (!p) return
      pending.delete(id)
      p(res)
    }
    // a worker that failed once fails every time: its slice in flight is answered as an error, later ones run on the page
    worker.onerror = () => {
      workerDead = true
      _killWorker()
      for (const [id, p] of [...pending]) { pending.delete(id); p({ error: true, workerFailed: true }) }
    }
    return worker
  }
  function _runStep(after) {
    const w = _worker()
    if (w) {
      return new Promise((resolve) => {
        const id = nextId++
        pending.set(id, resolve)
        try { w.postMessage({ id, after, maxKeys: keysPerStep }) } catch { pending.delete(id); resolve({ error: true, workerFailed: true }) }
      })
    }
    stats.onPage++
    return Promise.resolve().then(() => runOnPage({ after, maxKeys: 1, shouldStop: () => !running || !_quiet() })).catch(() => ({ error: true }))
  }

  const _quiet = () => { let t; try { t = lastInput() } catch { t = -Infinity } return !(now() - t < quietMs) }
  function _schedule(ms) {
    if (!running) return
    if (timer != null) clearTimer(timer)
    timer = setTimer(() => { timer = null; _tick() }, ms)
  }
  // a press while a slice is under way: the worker is told to stop it (the page's own slice asks `shouldStop`)
  function _onInput() {
    if (!running || !worker || !pending.size) return      // (no slice asked of the worker and not yet answered)
    try { worker.postMessage({ stop: true }) } catch { /* the slice ends by itself */ }
  }
  function _end(done) {
    running = false
    if (offInput) { try { offInput() } catch { /* gone */ } offInput = null }
    if (timer != null) { clearTimer(timer); timer = null }
    _killWorker()
    const f = finish; finish = null
    if (f) f(done)
  }
  function _tick() {
    if (!running || inFlight) return
    if (!_quiet()) { _schedule(retryMs); return }
    idle(() => {
      if (!running || inFlight) return
      if (!_quiet()) { _schedule(retryMs); return }     // (a press landed before the idle callback ran)
      _step()
    })
  }
  async function _step() {
    inFlight = true
    const st = _load()
    const after = typeof st.after === 'string' ? st.after : ''
    let res
    try { res = await _runStep(after) } catch { res = { error: true } }
    inFlight = false
    if (!running) return
    stats.steps++
    if (res && res.error && res.stop) { _end(false); return }
    if (!res || res.error) {
      // a worker that died: the same slice again, on the page (not counted against the walk)
      if (!res?.workerFailed) errors++
      if (errors >= MIGRATE_MAX_ERRORS) { _end(false); return }
      _schedule(retryMs)
      return
    }
    stats.examined += res.examined || 0
    stats.migrated += res.migrated || 0
    if (res.yielded) stats.yielded++
    // another connection is upgrading the store (or the open was blocked): this page asks for nothing more
    if (res.stop) { if (typeof res.after === 'string') _save({ after: res.after }); _end(false); return }
    if (res.done) { _save({ after: '', doneAt: now() }); _end(true); return }
    _save({ after: typeof res.after === 'string' ? res.after : after })
    _schedule(res.yielded ? retryMs : stepGapMs)
  }

  return {
    /** Start (or go on with) the walk. Resolves true when it reached the end of the store, false when it stopped
     *  (turned off, a walk finished less than `rewalkMs` ago, too many errors, `stop`). */
    start() {
      if (running) return new Promise((resolve) => { const prev = finish; finish = (d) => { prev?.(d); resolve(d) } })
      if (_off()) return Promise.resolve(false)
      const st = _load()
      if (Number.isFinite(st.doneAt) && now() - st.doneAt < rewalkMs && now() >= st.doneAt) return Promise.resolve(false)
      try { ensurePressClock() } catch { /* no window */ }
      try { offInput = onInput(_onInput) } catch { offInput = null }
      running = true
      errors = 0
      return new Promise((resolve) => { finish = resolve; _schedule(0) })
    },
    stop() { if (running) _end(false) },
    running: () => running,
    stats: () => ({ ...stats }),
  }
}

let _page = null
const _pageLocks = () => { try { return (typeof navigator !== 'undefined' && navigator.locks) || null } catch { return null } }
/**
 * The page's one walk, started once (barsPackClient, after the first chart has drawn). ⛔ ONE WALKER ACROSS WINDOWS:
 * the walk runs only inside the Web Lock MIGRATE_LOCK_NAME, asked for with `ifAvailable` and held until the walk ends
 * (a second window is not given it and does not walk). No Web Locks: no walk. Resolves true when a walk reached the
 * end of the store. (`make`, `locks`: the tests' own.)
 */
export function startBarsLayoutMigration({ make = null, locks = _pageLocks() } = {}) {
  if (_page) return Promise.resolve(false)
  // no test pays for the walk by accident (a page test that boots the packs); the walk's own tests pass `make`
  if (!make) { try { if (import.meta.env?.MODE === 'test') return Promise.resolve(false) } catch { /* no env */ } }
  if (!locks || typeof locks.request !== 'function') return Promise.resolve(false)
  let asked
  try {
    asked = locks.request(MIGRATE_LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) return false
      _page = (make || createLayoutMigration)()
      return _page.start()                          // the lock is held until the walk ends
    })
  } catch { return Promise.resolve(false) }
  return Promise.resolve(asked).then((d) => d === true, () => false)
}
/** Tests: forget the page's walk. */
export function __resetLayoutMigrationForTests() { try { _page?.stop() } catch { /* not running */ } _page = null }
