// app/src/lib/switchInFlight.js — IS A SWITCH THE MEMBER CAN SEE STILL ON ITS WAY? (2026-12-18)
//
// ⭐ The slow-PC rig's traced clicks: the device worker's replies waited p50 175 ms, p90 476 ms in the page's task queue
// (SchedulePostMessage -> HandlePostMessage) behind, among others, the hidden layers' passes (boardVisibility
// whenInputQuiet, 73-75 ms each at 4x) that started once the press was HIDDEN_QUIET_MS old, while the chart the member had
// just asked for still waited for that very reply. A hidden layer draws a row nobody looks at yet; the switch on screen
// goes first. So the handoff (hooks/useSymbolHandoff) says when a switch of a chart ON SCREEN starts (`begin`) and when it is
// shown or left (`end`), and the hidden layers' work asks `busy()` (or waits with `whenSwitchIdle`) before it starts.
//
// ⛔ BOUNDED: every switch counts for SWITCH_HOLD_MAX_MS at most, however it ends (a hang, a key never ended): no hidden
// layer waits longer than that for a switch, so a press that needs a hidden layer drawn is never held behind a switch that
// never reports. Nothing here decides a paint, a flip or a read; it only orders work.
// Zero imports: a leaf the handoff and the board visibility both load.

/** The longest a switch holds the hidden layers' work back. */
export const SWITCH_HOLD_MAX_MS = 250

const _now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
/** key -> when it began (the handoff's own token per switch) */
const _open = new Map()
/** the waiters for an idle moment: { fn, t (the task it runs in, once due) } */
const _waiters = new Set()
let _capTimer = null

function _expired(at, now) { return now - at >= SWITCH_HOLD_MAX_MS }

/** Forget switches past the bound; when none is left, the waiters run, each in a task of its own. */
function _sweep() {
  const now = _now()
  for (const [k, at] of _open) if (_expired(at, now)) _open.delete(k)
  if (_capTimer != null) { clearTimeout(_capTimer); _capTimer = null }
  if (_open.size) {
    let oldest = Infinity
    for (const at of _open.values()) oldest = Math.min(oldest, at)
    _capTimer = setTimeout(() => { _capTimer = null; _sweep() }, Math.max(0, oldest + SWITCH_HOLD_MAX_MS - now))
    return
  }
  for (const w of _waiters) {
    if (w.t != null) continue
    w.t = setTimeout(() => { _waiters.delete(w); w.fn() }, 0)
  }
}

/** A switch of a chart on screen started; `key` names it (any value; the same one ends it). */
export function begin(key) {
  if (key == null) return
  _open.set(key, _now())
  // a waiter already due runs anyway (its task is queued): only those still waiting are held again
  _sweep()
}

/** That switch was shown or left (idempotent; an unknown key changes nothing). */
export function end(key) {
  if (key == null || !_open.delete(key)) return
  _sweep()
}

/** Is a switch of a chart on screen on its way (begun, not ended, and younger than SWITCH_HOLD_MAX_MS)? */
export function busy() {
  if (!_open.size) return false
  const now = _now()
  for (const at of _open.values()) if (!_expired(at, now)) return true
  _sweep()
  return false
}

/** Run `fn` now when no switch is on its way, else in a task of its own once none is (at most SWITCH_HOLD_MAX_MS after the
 *  oldest began). Returns the cancel. */
export function whenSwitchIdle(fn) {
  if (!busy()) { fn(); return () => {} }
  const w = { fn, t: null }
  _waiters.add(w)
  return () => { if (w.t != null) clearTimeout(w.t); _waiters.delete(w) }
}

/** Tests: forget everything. */
export function __resetSwitchInFlightForTests() {
  _open.clear()
  for (const w of _waiters) if (w.t != null) clearTimeout(w.t)
  _waiters.clear()
  if (_capTimer != null) { clearTimeout(_capTimer); _capTimer = null }
}
