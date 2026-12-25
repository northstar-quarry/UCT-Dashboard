// app/src/lib/switchHold.js
//
// ⭐⭐ (2026-12-21, production in regular hours: typed p50 146 ms / click 76 / arrow 92 against ~50-55 off-hours on the same
// rig) A LIVE TICK NEVER RENDERS OR PAINTS IN FRONT OF A SWITCH. The RTH CPU profiles of the switch windows (input -> paint,
// 80 switches, source-mapped) put the live session's extra main-thread work there: the off-cursor legend's 500 ms poll
// re-rendering the readouts (~7 ms per switch), the held quote readouts' flushSync (~6 ms), the developing bar's
// series.update() microtask and the lightweight-charts draw it asks for (~10 ms). None of it is the switched-to chart: every
// other chart on the board ticking while the member waits. While a switch is in flight those PAINTS wait, and run in the
// task right after the switch's paint (`afterSwitchPaint`).
// ⛔ NOTHING ABOUT THE DATA WAITS: the bar store takes every frame the moment it arrives (registry dispatch), so a chart that
// renders or is shown during the switch (the switched-to chart's first paint) reads the store's newest forming bar. Only the
// re-render / repaint of the charts and readouts the switch is not about moves, by at most TICK_HOLD_MAX_MS.
//
// switchSpeed.js (the switch-speed instrument: it already knows each press and the frame its charts are drawn in) drives it:
// `switchHoldOpen(id)` at a press, `switchHoldDone(id)` when the press's frame is stamped, superseded or abandoned. A press
// that never reports stops holding TICK_HOLD_MAX_MS after it began, and a member pressing again and again never holds a
// waiting paint longer than TICK_HOLD_STARVE_MS. No dependencies: the bar store, the quote gate and the chart all read it.

/** The longest one press holds the live paints (ms from its handler). */
export const TICK_HOLD_MAX_MS = 400
/** The longest a held paint waits, however many presses follow one another. */
export const TICK_HOLD_STARVE_MS = 1000

const _now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
let _clock = _now
const _open = new Map()      // press id -> when its handler opened it (this module's clock, never the event's timeStamp:
                             // a clock of another origin would read a press as one from the future and hold for ever)
const _waiting = new Set()   // the held paints, in the order they asked
let _firstAt = null          // when the oldest held paint asked
let _timer = null            // the one release scheduled (the switch painted: the next task; else the cap)
let _timerAt = Infinity
// (the rig: window.__uctSwitchHold) `held` paints held, `released` releases run, `capped` releases the cap ran (a press that
// never reported, or the starvation bound). No member data.
const _stats = { held: 0, released: 0, capped: 0 }
try { if (typeof window !== 'undefined') window.__uctSwitchHold = _stats } catch { /* no window */ }

/** The newest press still in flight, by its input time (null: none within its TICK_HOLD_MAX_MS). */
function _newestOpen(now) {
  let newest = null
  for (const [id, t0] of _open) {
    if (!(now - t0 < TICK_HOLD_MAX_MS)) { _open.delete(id); continue }
    if (newest == null || t0 > newest) newest = t0
  }
  return newest
}

/** Is a switch in flight now (its paint not yet stamped, and younger than TICK_HOLD_MAX_MS)? */
export function switchHeld(now = _clock()) { return _newestOpen(now) != null }

function _schedule(at) {
  if (_timer != null && _timerAt <= at) return
  if (_timer != null) clearTimeout(_timer)
  _timerAt = at
  _timer = setTimeout(_release, Math.max(0, Math.ceil(at - _clock())))
}

function _release() {
  _timer = null
  _timerAt = Infinity
  if (!_waiting.size) return
  const now = _clock()
  const newest = _newestOpen(now)
  const starved = _firstAt != null && now - _firstAt >= TICK_HOLD_STARVE_MS
  if (newest != null && !starved) {
    // a newer press is in flight: its own paint (or its cap, or the starvation bound) releases them
    _schedule(Math.min(newest + TICK_HOLD_MAX_MS, _firstAt + TICK_HOLD_STARVE_MS))
    return
  }
  if (newest != null) _stats.capped += 1
  const fns = [..._waiting]
  _waiting.clear()
  _firstAt = null
  _stats.released += 1
  for (const fn of fns) { try { fn() } catch { /* one paint never stops the others */ } }
}

/**
 * Hold `fn` (a live paint: a re-render or a series update) until the switch in flight has painted: true = held (it runs in
 * the task after that paint, or at the cap), false = no switch is in flight (the caller runs it as before). A function held
 * twice runs once.
 */
export function afterSwitchPaint(fn) {
  if (typeof fn !== 'function') return false
  const now = _clock()
  const newest = _newestOpen(now)
  if (newest == null) return false
  if (!_waiting.has(fn)) { _waiting.add(fn); _stats.held += 1 }
  if (_firstAt == null) _firstAt = now
  _schedule(Math.min(newest + TICK_HOLD_MAX_MS, _firstAt + TICK_HOLD_STARVE_MS))
  return true
}

/** Drop a held `fn` (its owner is gone). */
export function cancelAfterSwitchPaint(fn) { _waiting.delete(fn) }

/** (switchSpeed) a press began, in its handler's task: `id` its group (or chart). */
export function switchHoldOpen(id) {
  if (id == null) return
  _open.set(id, _clock())
}

/** (switchSpeed) the press `id` is over (its frame stamped, superseded, abandoned). The last one releases the held paints in
 *  the NEXT task: the stamp runs in the frame's own callbacks, and the paint follows them. */
export function switchHoldDone(id) {
  if (!_open.delete(id)) return
  if (_waiting.size && _newestOpen(_clock()) == null) _schedule(_clock())
}

/** (rig, rails) what the hold did on this page */
export function switchHoldStats() { return { ..._stats, open: _open.size, waiting: _waiting.size } }

export function __resetSwitchHoldForTests(clock = null) {
  if (_timer != null) clearTimeout(_timer)
  _timer = null; _timerAt = Infinity
  _open.clear(); _waiting.clear(); _firstAt = null
  _stats.held = 0; _stats.released = 0; _stats.capped = 0
  _clock = typeof clock === 'function' ? clock : _now
}
