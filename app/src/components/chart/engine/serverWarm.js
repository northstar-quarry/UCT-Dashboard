// app/src/components/chart/engine/serverWarm.js
//
// ─── SERVER-LANE COLUMNS, ASKED FOR BEFORE THE MEMBER ARRIVES ────────────────
//
// ⚰️ MEASURED ON PRODUCTION 2026-11-12 (a member arrowing down a watchlist, a
// warmed browser, the RS suite on the chart). The next symbol's candles and
// every indicator computed in the browser were drawn in the SAME frame, ~40 ms
// after the key press, because the bars prefetch had put that symbol's bars in
// memory before the member reached it. The five server-computed definitions
// were blank for 1.2 to 2.0 s on every first visit: nothing had asked for their
// columns until the chart was already on the symbol. Candles had a prefetch;
// the server lane did not.
//
// So the lane gets the same treatment, and it does not get its own idea of
// "which symbols are next": `utils/prefetchBars.js` already knows (the rows
// ahead of the selection, the list that just opened, the row under the pointer,
// the ticker being typed) and tells every registered warmer. This module is the
// one registered for the server lane. For each of those symbols it replays the
// asks charts are drawing right now (`serverCompute.liveAsks`: definition and
// inputs, per timeframe) as ONE batch request per symbol
// (`serverCompute.fetchColumnsBatch`), which lands the columns in the same
// cache a paint reads. When the member arrives, the binder's synchronous
// compute finds them and the pane draws with the candles.
//
// ⛔ IT HOLDS NO DATA AND MAKES NO DECISION ABOUT WHAT IS DRAWN. No cache, no
// parse, no definition is named here: `serverCompute.js` owns the cache and the
// request, the paints own which asks exist. This file owns ORDER and RESTRAINT:
//
//   · NEAR FIRST. A small priority call is "the rows the member is about to
//     reach" (a watchlist's scan neighbours, an intent hover, a typed ticker):
//     it goes to the front, in the caller's order (nearest first), and may use
//     one more request slot than background work. A newer near call demotes the
//     previous one's leftovers: rows the member already walked past.
//   · A LIST IS WARMED FROM THE TOP, A FEW ROWS AT A TIME. A large call is a
//     whole list opening. Its `visible` rows are queued; of the rest, the first
//     `BULK_HEAD` are queued and the remainder (up to `BACKLOG_MAX`) is only
//     REMEMBERED, in list order. Whenever the queue runs dry the next
//     `BULK_HEAD` remembered rows are taken, so a member who keeps scanning one
//     list finds it warm all the way down, while a list that was opened and left
//     costs a few rows: the next list replaces the remembered one, and a hidden
//     app forgets it. A 2,000-row list never queues 2,000 server computes.
//   · NEVER IN FRONT OF A CHART. Background jobs wait for the page's first
//     chart paint and for a first visit's pack ingest, start from an idle
//     callback, and run at most `ACTIVE_MAX` at a time (each is one server
//     worker thread for its duration). A chart's own ask is never queued here.
//   · NOT FOR NOBODY. A hidden app drops the queue; the rows are asked for
//     again when the member comes back and moves.
//   · THE CHART ON SCREEN COMES FIRST. While a chart's own ask is out, or a chart is
//     flying through a list faster than anything asked ahead could land, no new
//     request starts (`serverCompute.chartsNeedTheLane`); it looks again every
//     `YIELD_MS`. What is already in flight finishes.
//   · A STRUGGLING SERVER IS LEFT ALONE. A failed request pauses every warm for
//     `BACKOFF_MS`; a server without the batch route is never sent five single
//     asks per symbol in its place (`fetchColumnsBatch` refuses for a warm).
//
// Kill switch, per browser, no deploy: localStorage['uct.indwarm.off'] = '1'.
import { liveAsks, habitAsks, hasColumns, fetchColumnsBatch, batchAvailable, chartsNeedTheLane, readAhead } from './serverCompute'
import { isAppVisible } from '../../../lib/deskVisibility'
import { afterFirstChartPaint } from '../../../lib/firstChartPaint'
import { registerSymbolWarmer, _packStillIngesting } from '../../../utils/prefetchBars'

/** Requests in flight for background rows at once (each holds one server worker thread). */
export const ACTIVE_MAX = 2
/** …and with a near row waiting, one more. */
export const ACTIVE_MAX_NEAR = 3
/** The longest the queue may grow; the farthest background rows are dropped past it. */
export const QUEUE_MAX = 96
/** A priority call of at most this many symbols is "the rows the member is about to reach". */
export const NEAR_MAX = 12
/** How many rows of a large, unmarked call (a whole list) are queued at a time. */
export const BULK_HEAD = 16
/** How many further rows of that list are remembered, to be taken `BULK_HEAD` at a time as the queue runs dry. */
export const BACKLOG_MAX = 300
/** After a failed request, how long every warm rests. */
export const BACKOFF_MS = 15_000
/** While a chart on screen needs the lane, how often the pre-load looks again. */
export const YIELD_MS = 120
// ⛔ (2026-12-01, the owner's session on production: 182 /api/signature/columns-batch calls in 3 minutes, ~100 a minute
// per member, up to 5.4 s each, every server worker thread busy with rows nobody had reached) THE WARM HAS A BUDGET.
/** Of a press's rows ahead, how many are asked AT ONCE (the next rows); the rest wait their turn as background rows. */
export const PRESS_NEAR = 3
/** Background requests (a list's rows, the rows past PRESS_NEAR): at most this many a minute (a bucket, this deep)... */
export const BG_PER_MIN = 10
/** ...and at most this many for the page's life; then only presses warm. */
export const BG_SESSION_MAX = 150
/** A symbol's asks at a timeframe are requested at most once in this long (whatever came back: no columns, an
 *  evicted cache), unless a press asks for it again. */
export const ASKED_TTL_MS = 10 * 60 * 1000

const _queue = []          // { sym, tf, near }
let _backlog = null        // { tf, syms } the rest of the list that opened last, in list order
let _active = 0
let _backoffUntil = 0
let _kick = null           // the pending deferred pump, if any
let _painted = false       // the page's first chart has painted
let _armed = false
let _tokens = BG_PER_MIN   // the background bucket (refilled BG_PER_MIN a minute)
let _tokensAt = 0
let _bgSent = 0            // background requests this page load
const _asked = new Map()   // `${sym}|${tf}` -> when it was last requested (the dedupe)
const _now = () => Date.now()
function _takeToken() {
  const t = _now()
  if (_tokensAt) _tokens = Math.min(BG_PER_MIN, _tokens + ((t - _tokensAt) / 60000) * BG_PER_MIN)
  _tokensAt = t
  if (_tokens < 1) return Math.ceil(((1 - _tokens) / BG_PER_MIN) * 60000)   // ms until one is there
  _tokens -= 1
  return 0
}
function _recentlyAsked(sym, tf) {
  const at = _asked.get(`${sym}|${tf}`)
  return at != null && _now() - at < ASKED_TTL_MS
}

export function warmDisabled() {
  try { return localStorage.getItem('uct.indwarm.off') === '1' } catch { return false }
}

function _symOf(raw) {
  const s = typeof raw === 'string' ? raw.trim() : ''
  // The chart's own spelling, untouched: the cache key is the symbol as the
  // chart sends it, and a warm under any other spelling would warm nothing.
  return s && s.length <= 24 && !/\s/.test(s) ? s : ''
}

// What to replay at `tf`: the asks charts are drawing there now. For ONE announced symbol
// (`habit`: the one a member rests on), when nothing is drawn at `tf` yet, the asks of a
// timeframe this member uses (`serverCompute.habitAsks`): the first switch to weekly used to
// wait a round trip.
function _asksAt(tf, habit) {
  const live = liveAsks(tf)
  return live.length || !habit ? live : habitAsks(tf)
}

function _missing(sym, tf, habit) {
  return _asksAt(tf, habit).filter((a) => !hasColumns(a.defId, sym, tf, a.inputs))
}

function _ingesting() {
  try { return _packStillIngesting() } catch { return false }
}

function _held(job) {
  if (job.near) return false
  return !_painted || _ingesting()
}

function _kickSoon(delayMs) {
  if (_kick !== null) return
  const go = () => { _kick = null; _pump(true) }
  if (delayMs === undefined && typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(go, { timeout: 1500 })
    _kick = { idle: id }
  } else {
    _kick = { timer: setTimeout(go, delayMs === undefined ? 400 : delayMs) }
  }
}

/** Queue the next `BULK_HEAD` remembered rows that still miss something. */
function _refill() {
  if (!_backlog) return
  const { tf, syms } = _backlog
  let took = 0
  while (syms.length && took < BULK_HEAD) {
    const sym = syms.shift()
    if (_queue.some((j) => j.sym === sym && j.tf === tf) || _recentlyAsked(sym, tf) || !_missing(sym, tf).length) continue
    _queue.push({ sym, tf, near: false })
    took += 1
  }
  if (!syms.length) _backlog = null
}

// `idle`: called from the idle callback / timer (`_kickSoon`), the only place a BACKGROUND row starts (the budget)
function _pump(idle = false) {
  if (!isAppVisible()) { _queue.length = 0; _backlog = null; return }
  if (!_queue.length) _refill()
  if (!_queue.length) return
  // ⭐ THE CHART ON SCREEN COMES FIRST (`serverCompute.chartsNeedTheLane`): while a chart's own
  // ask is out, or a chart is flying through a list, nothing new is started. On production a
  // landing chart drew its RS line 4.8 s late behind three requests this queue had just begun.
  if (chartsNeedTheLane()) { _kickSoon(YIELD_MS); return }
  const now = Date.now()
  if (now < _backoffUntil) { _kickSoon(_backoffUntil - now + 50); return }
  while (_queue.length) {
    const at = _queue.findIndex((j) => !_held(j))
    if (at < 0) { _kickSoon(3000); return }           // only held background rows are left
    const cap = _queue[at].near ? ACTIVE_MAX_NEAR : ACTIVE_MAX
    if (_active >= cap) return
    const job = _queue[at]
    // (the budget) a background row: from an idle moment only, once per ASKED_TTL_MS, BG_PER_MIN a minute, BG_SESSION_MAX
    // a page load
    if (!job.near && !idle) { _kickSoon(); return }
    if (!job.near) {
      if (_bgSent >= BG_SESSION_MAX) { _queue.splice(0, _queue.length, ..._queue.filter((j) => j.near)); _backlog = null; continue }
      if (_recentlyAsked(job.sym, job.tf)) { _queue.splice(at, 1); continue }
    }
    const asks = _missing(job.sym, job.tf, job.habit)
    if (!asks.length) { _queue.splice(at, 1); continue }   // landed meanwhile, or nobody draws it any more
    if (!job.near) {
      const wait = _takeToken()
      if (wait > 0) { _kickSoon(wait); return }
      _bgSent += 1
    }
    _queue.splice(at, 1)
    _asked.set(`${job.sym}|${job.tf}`, _now())
    _active += 1
    fetchColumnsBatch(job.sym, job.tf, asks, { quiet: true })
      .then((landed) => { if (landed < 0) _backoffUntil = Date.now() + BACKOFF_MS })
      .catch(() => { _backoffUntil = Date.now() + BACKOFF_MS })
      .finally(() => { _active -= 1; _pump() })
  }
}

/**
 * Warm the server-lane columns of `syms` at `tf`: the bars prefetch calls this
 * for every set of symbols it warms (`registerSymbolWarmer`).
 *
 * @param {string[]} syms nearest first
 * @param {string} tf the timeframe the bars were warmed at
 * @param {{priority?: boolean, visible?: boolean}} [opts] as the bars prefetch was called
 * @returns {number} jobs queued by this call (0 when nothing draws a server
 *   definition at `tf`, which costs one map read)
 */
export function warmSymbols(syms, tf, opts = {}) {
  if (!Array.isArray(syms) || !syms.length) return 0
  const T = String(tf == null ? 'D' : tf)
  // ONE symbol announced: the symbol the member selected (rests on, opened, hovers, typed), at
  // one of its timeframes. Only such a call may be answered from the member's habit
  // (`_asksAt`); two symbols are rows, and rows are warmed only where a chart really draws.
  //
  // ⚰️ THIS ALSO REQUIRED `opts.priority`, AND THE CALL IT WAS BUILT FOR IS NOT A PRIORITY
  // CALL. The watchlist announces a rested selection's other timeframes with
  // `prefetchAllTimeframes(sym)`: one symbol per timeframe, in the background. Measured on
  // production 2026-11-13 with the first cut live: the first switch to weekly still drew its
  // RS lines 1,000 and 1,833 ms behind its candles, and no weekly request left before the
  // click. Its tests had called this function by priority, as no caller does.
  const habit = syms.length === 1
  if (!_asksAt(T, habit).length || !batchAvailable() || warmDisabled()) return 0
  const near = !!opts.priority && syms.length <= NEAR_MAX
  // An ask answered from the habit (nothing draws at `tf` yet) is for the symbol ON SCREEN,
  // the likeliest next paint after the rows ahead already in flight: it goes to the front as
  // a near row (never parked, the third slot), and the rows ahead keep their own standing. A
  // timeframe a chart really draws is queued exactly as before.
  const rested = habit && !liveAsks(T).length
  // The rows a member is about to reach (and the symbol on screen at a timeframe it uses) are
  // read from this browser's store now, so their first paint has them (`readAhead`). Before
  // any of the queue's own rules: a disk read is not a request, and it is the answer a member
  // gets when the server is slow or the lane is yielding. Never for a list: only near rows.
  if (near || rested) for (const raw of syms) { const sym = _symOf(raw); if (sym) readAhead(sym, T) }
  const bulk = !near && !opts.visible
  const take = bulk ? syms.slice(0, BULK_HEAD) : syms
  // ⭐ WHICH CALLS ARE "A LIST OPENED". The on-screen rows of a list (`visible`) are a new
  // list's head: whatever was remembered belongs to the list the member just left. A large
  // unmarked call is the rest of that list: its tail is what is remembered now. A SMALL
  // unmarked call is neither (the other timeframes of the selected symbol, a handful of
  // upcoming rows): it must not wipe the list the member is still scanning.
  if (opts.visible) _backlog = null
  else if (bulk && syms.length > NEAR_MAX) {
    const rest = []
    for (const raw of syms.slice(BULK_HEAD, BULK_HEAD + BACKLOG_MAX)) {
      const sym = _symOf(raw)
      if (sym && !rest.includes(sym)) rest.push(sym)
    }
    _backlog = rest.length ? { tf: T, syms: rest } : null
  }
  const fresh = []
  for (const raw of take) {
    const sym = _symOf(raw)
    if (!sym || fresh.some((j) => j.sym === sym)) continue
    if (!_missing(sym, T, habit).length) continue
    const at = _queue.findIndex((j) => j.sym === sym && j.tf === T)
    if (at >= 0) {
      if (!near) continue                              // already waiting; keep its place
      _queue.splice(at, 1)                             // re-queued at the front below
    }
    // a background row asked in the last ASKED_TTL_MS is not queued again; a press's next rows always are
    if (!near && !rested && _recentlyAsked(sym, T)) continue
    fresh.push({ sym, tf: T, near: near || rested, habit })
  }
  // (the budget) only a press's NEXT rows go at once; the rows past them wait as background rows
  if (near && fresh.length > PRESS_NEAR) for (const j of fresh.slice(PRESS_NEAR)) j.near = false
  if (!fresh.length) {
    if (_backlog) _kickSoon()                          // the head was warm already; the tail still waits
    return 0
  }
  if (near) {
    for (const j of _queue) j.near = false             // the previous near rows are behind the member now
    _queue.unshift(...fresh)
  } else if (rested) {
    _queue.unshift(...fresh)                           // in front, and the rows ahead stay near
  } else {
    _queue.push(...fresh)
  }
  if (_queue.length > QUEUE_MAX) _queue.length = QUEUE_MAX
  if (near || rested) _pump()
  else _kickSoon()
  return fresh.length
}

/**
 * Register the warmer with the bars prefetch. Idempotent; the chart calls it
 * once at module load, so a page that never mounts a chart never arms it.
 */
export function armServerWarm() {
  if (_armed) return
  _armed = true
  // ⛔ ARMING NEVER THROWS. It runs at the chart module's load; a host whose bars prefetch is a
  // stand-in without the registry (a suite's partial double) must still get its chart, with
  // nothing warmed ahead, rather than no chart.
  try {
    registerSymbolWarmer(warmSymbols)
    afterFirstChartPaint(() => { _painted = true; _pump(true) })
  } catch { /* a stand-in host: nothing is warmed ahead */ }
}

/** Diagnostic + test seam. */
export function serverWarmStats() {
  return { queued: _queue.length, near: _queue.filter((j) => j.near).length, active: _active, painted: _painted, bgSent: _bgSent,
    remembered: _backlog ? _backlog.syms.length : 0, backoffMs: Math.max(0, _backoffUntil - Date.now()) }
}

/** Test seam: forget the queue and every hold, as a new page load would. */
export function __resetServerWarm({ painted = false } = {}) {
  _queue.length = 0
  _backlog = null
  _active = 0
  _backoffUntil = 0
  _tokens = BG_PER_MIN
  _tokensAt = 0
  _bgSent = 0
  _asked.clear()
  if (_kick !== null) {
    if (_kick.timer !== undefined) clearTimeout(_kick.timer)
    else if (typeof cancelIdleCallback === 'function') cancelIdleCallback(_kick.idle)
    _kick = null
  }
  _painted = painted
}
