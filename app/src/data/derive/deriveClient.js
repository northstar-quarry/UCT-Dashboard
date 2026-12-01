// app/src/data/derive/deriveClient.js
//
// ─── ⭐ THE PAGE'S SIDE OF THE DERIVE WORKER (2026-12-01, A1a) ────────────────────────────────────────────────────────
//
//   const dc = deriveClient()
//   dc.requestFrame(bars, recipe, { urgent, signal, prevBars, supersede })  // Promise<frame | null>, never rejects
//   dc.peekFrame(bars, recipe)                                               // the ready frame now, or null
//   dc.noteInput()                                                           // the member pressed: stale background jobs stop
//
// A frame (deriveCore.js) is filed under the IDENTITY of the bars array it was derived from and the recipe's signature:
// the same (bars, recipe) asked again is answered from the READY CACHE without a message. The cache holds its bars
// weakly (an array no chart keeps is collected and its frames with it) and is bounded by rows (`FRAME_BUDGET_ROWS`, the
// touch tier less), registered with lib/barBudget as `frames`, least recently used first.
//
// ⛔⛔ BEHIND A FLAG THAT IS OFF (PR-1: nothing calls this yet). `deriveWorkerOn()`: localStorage `uct.deriveWorker` =
// '1' turns the worker on; the chart-speed kill (lib/chartSpeed) turns it off whatever the key says. Off, a request is
// derived INLINE (the same frame, on the page) and no worker is ever started.
//
// The bars cross to the worker as COLUMNS (columns.js), copied and transferred: once per bars array, and as a DELTA
// (`prevBars`: the earlier array of the same row) when the worker already holds the earlier one. A worker that lost
// them (restarted after its idle terminate, evicted) answers missing-cols and is sent them again, once.
// Every worker rule (dead for the page, the 2 s deadline, inline until ready, supersede, abort while queued, urgent
// first, idle terminate) is lib/workerLane.js.

import { chartSpeedKilled } from '../../lib/chartSpeed'
import { registerBarHolder, touchTier } from '../../lib/barBudget'
import { createWorkerLane, SupersededError } from '../../lib/workerLane'
import { barsToColumns, columnsDelta, columnBuffers, copyColumns } from './columns'
import { deriveFrame, recipeSig, unsupportedReason, frameRows } from './deriveCore'

export const DERIVE_WORKER_KEY = 'uct.deriveWorker'
export const FRAME_BUDGET_ROWS = Object.freeze({ desktop: 600_000, touch: 150_000 })

let _flag = null
/** The build's default (`VITE_DERIVE_WORKER` = '1': on; anything else, production's unset ARG included: off). Read per
 *  call (a test stubs it); the A/B rig builds its B side with it (speed-rig build_env). */
export function deriveWorkerBuildDefault() {
  try { return import.meta.env?.VITE_DERIVE_WORKER === '1' } catch { return false }
}
/** Is the derive worker on for this page? Off by default: on with localStorage `uct.deriveWorker` = '1' (or a build whose
 *  default is on, unless the key says '0'), and never under the chart-speed kill. Latched once read. */
export function deriveWorkerOn() {
  if (_flag !== null) return _flag
  if (chartSpeedKilled()) return (_flag = false)
  let v = null
  try { v = typeof localStorage !== 'undefined' ? localStorage.getItem(DERIVE_WORKER_KEY) : null } catch { v = null }
  _flag = v === '1' ? true : v === '0' ? false : deriveWorkerBuildDefault()
  return _flag
}
/** Tests: force the switch (null re-reads it). */
export function __setDeriveWorkerForTests(v) { _flag = v === null || v === undefined ? null : !!v }

const _WeakRef = typeof globalThis.WeakRef === 'function' ? globalThis.WeakRef : null
const _defaultWorker = typeof Worker === 'function'
  ? () => new Worker(new URL('./derive.worker.js', import.meta.url), { type: 'module' })
  : null

/**
 * @param {object} [o]
 * @param {(() => Worker) | null} [o.makeWorker]
 * @param {() => boolean} [o.enabled]   the flag (deriveWorkerOn)
 * @param {number} [o.budgetRows]       the ready cache's bound
 * @param {object} [o.lane]             lib/workerLane options (timers, clocks: the rails)
 */
export function createDeriveClient({
  makeWorker = _defaultWorker,
  enabled = deriveWorkerOn,
  budgetRows = touchTier() ? FRAME_BUDGET_ROWS.touch : FRAME_BUDGET_ROWS.desktop,
  lane: laneOpts = {},
  register = true,
} = {}) {
  // ── the ready cache: bars (weakly) -> Map(sig -> frame), bounded by rows, LRU ──
  const byBars = new WeakMap()
  const order = new Map()   // `${barsId}\u0001${sig}` -> { ref, sig, rows }   (insertion order = age)
  const barsIds = new WeakMap()
  let nextBarsId = 1
  let rows = 0
  const stats = { hit: 0, miss: 0, nowHit: 0, nowBuilt: 0, inline: 0, evicted: 0, resent: 0, delta: 0, nulls: 0, superseded: 0, aborted: 0, failed: 0, unsupported: 0 }
  const idOf = (bars) => { let id = barsIds.get(bars); if (!id) { id = nextBarsId++; barsIds.set(bars, id) } return id }

  function file(bars, sig, frame) {
    let m = byBars.get(bars)
    if (!m) { m = new Map(); byBars.set(bars, m) }
    m.set(sig, frame)
    const k = `${idOf(bars)}\u0001${sig}`
    const old = order.get(k)
    if (old) { rows -= old.rows; order.delete(k) }
    const r = frameRows(frame)
    order.set(k, { ref: _WeakRef ? new _WeakRef(bars) : { deref: () => bars }, sig, rows: r })
    rows += r
    while (rows > budgetRows && order.size > 1) {
      const [ok, ov] = order.entries().next().value
      order.delete(ok)
      rows -= ov.rows
      stats.evicted += 1
      const b = ov.ref.deref()
      const bm = b ? byBars.get(b) : null
      if (bm) { bm.delete(ov.sig); if (!bm.size) byBars.delete(b) }
    }
  }
  function touch(bars, sig) {
    const k = `${idOf(bars)}\u0001${sig}`
    const e = order.get(k)
    if (e) { order.delete(k); order.set(k, e) }
  }
  // (a collected bars array leaves its entries' weight behind until they are evicted: swept on every read of the ledger)
  function sweep() {
    for (const [k, e] of order) if (!e.ref.deref()) { order.delete(k); rows -= e.rows }
  }
  if (register) registerBarHolder('frames', () => { sweep(); return { bars: rows, entries: order.size, budget: budgetRows } })

  // ── what the worker holds: bars -> key, per worker generation ──
  const keys = new WeakMap()   // bars -> { key, gen }
  let nextKey = 1
  let seq = 0
  const background = new Set()   // { seq, ctl } of background jobs not settled

  let lane = null
  const genOf = () => (lane ? lane.stats().started : 0)
  const runInline = (job) => { stats.inline += 1; return deriveFrame(barsToColumns(job.bars), job.recipe) }
  const toMessage = (job) => {
    const gen = genOf()
    const held = !job.forceCols && keys.get(job.bars)
    const msg = { op: 'frame', recipe: job.recipe, urgent: job.urgent, seq: job.seq }
    if (held && held.gen === gen) return { payload: { ...msg, key: held.key }, transfer: [] }
    const key = nextKey++
    keys.set(job.bars, { key, gen })
    const prev = !job.forceCols && job.prevBars ? keys.get(job.prevBars) : null
    const delta = prev && prev.gen === gen ? columnsDelta(job.prevBars, job.bars) : null
    if (delta) {
      stats.delta += 1
      const tail = delta.cols
      return { payload: { ...msg, key, base: prev.key, delta }, transfer: columnBuffers(tail) }
    }
    const cp = copyColumns(barsToColumns(job.bars))
    return { payload: { ...msg, key, cols: cp }, transfer: columnBuffers(cp) }
  }
  lane = createWorkerLane({
    makeWorker, runInline, toMessage,
    cancelMessage: (id) => ({ op: 'cancel', id }),
    disabled: () => !enabled(),
    ...laneOpts,
  })

  async function _run(job, opts) {
    try {
      return await lane.run(job, opts)
    } catch (err) {
      if (err && err.message === 'missing-cols' && !job.forceCols) {
        stats.resent += 1
        return lane.run({ ...job, forceCols: true }, opts)
      }
      throw err
    }
  }

  const inflight = new WeakMap()   // bars -> Map(sig -> Promise)

  /**
   * The frame of (`bars`, `recipe`): from the ready cache, else derived (in the worker when on, else inline) and filed.
   * Resolves null when it was given up (aborted, superseded, cancelled by a press, failed) or the recipe is one this
   * module does not derive (`deriveCore.unsupportedReason`): the caller keeps its main-thread path. Never rejects.
   */
  function requestFrame(bars, recipe, { urgent = false, signal = null, prevBars = null, supersede = null } = {}) {
    if (!Array.isArray(bars) || unsupportedReason(recipe)) { stats.unsupported += 1; return Promise.resolve(null) }
    const sig = recipeSig(recipe)
    const hit = byBars.get(bars)?.get(sig)
    if (hit) { stats.hit += 1; touch(bars, sig); return Promise.resolve(hit) }
    let fm = inflight.get(bars)
    const same = fm?.get(sig)
    if (same) return same
    stats.miss += 1
    if (!fm) { fm = new Map(); inflight.set(bars, fm) }
    // a background job is cancelled by the next press (noteInput): its own controller, chained to the caller's signal
    let ctl = null, bg = null
    let sig2 = signal
    if (!urgent) {
      ctl = new AbortController()
      if (signal) { if (signal.aborted) ctl.abort(signal.reason); else signal.addEventListener('abort', () => ctl.abort(signal.reason), { once: true }) }
      sig2 = ctl.signal
      bg = { seq, ctl }
      background.add(bg)
    }
    const job = { bars, recipe, urgent, seq, prevBars }
    const p = _run(job, { urgent, signal: sig2, supersede })
      .then((frame) => {
        if (!frame) { stats.nulls += 1; return null }
        file(bars, sig, frame)
        return frame
      }, (err) => {
        // given up (a press, a newer job, the caller's abort) or failed: the caller's main-thread path, never an error
        stats.nulls += 1
        if (err instanceof SupersededError) stats.superseded += 1
        else if (err?.name === 'AbortError') stats.aborted += 1
        else stats.failed += 1
        return null
      })
      .finally(() => { fm.delete(sig); if (bg) background.delete(bg) })
    fm.set(sig, p)
    return p
  }

  /** The ready frame of (`bars`, `recipe`) now, or null (never derives). */
  function peekFrame(bars, recipe) {
    if (!Array.isArray(bars) || !recipe) return null
    let sig
    try { sig = recipeSig(recipe) } catch { return null }
    const f = byBars.get(bars)?.get(sig) || null
    if (f) touch(bars, sig)
    return f
  }

  /**
   * The frame of (`bars`, `recipe`) NOW: the ready one, else derived on the page at once and filed (a chart that renders
   * never waits for the worker). null for a recipe deriveCore does not derive.
   */
  function frameNow(bars, recipe) {
    if (!Array.isArray(bars) || unsupportedReason(recipe)) return null
    const sig = recipeSig(recipe)
    const hit = byBars.get(bars)?.get(sig)
    if (hit) { stats.hit += 1; stats.nowHit += 1; touch(bars, sig); return hit }
    stats.nowBuilt += 1
    const frame = deriveFrame(barsToColumns(bars), recipe)
    file(bars, sig, frame)
    return frame
  }

  /** The member pressed: every background job asked before now is given up (queued: dropped; posted: cancelled in the
   *  worker, which also drops any it holds from before this press). Returns the new input sequence number. */
  function noteInput() {
    seq += 1
    lane.send({ op: 'input', seq })
    for (const bg of [...background]) if (bg.seq < seq) { background.delete(bg); bg.ctl.abort(new DOMException('a newer input', 'AbortError')) }
    return seq
  }

  /** The worker may forget `bars`' columns (the chart left that row). */
  function dropBars(bars) {
    const k = keys.get(bars)
    if (k) { keys.delete(bars); lane.send({ op: 'drop', key: k.key }) }
  }

  return {
    requestFrame, peekFrame, frameNow, noteInput, dropBars,
    warm: () => { if (enabled()) lane.warm() },
    stats: () => ({ ...stats, rows, entries: order.size, lane: lane.stats() }),
    lane,
  }
}

let _shared = null
/** The page's one derive client. */
export function deriveClient() { return (_shared ??= createDeriveClient()) }
export function __resetDeriveClientForTests() { if (_shared) _shared.lane.terminate(); _shared = null }
