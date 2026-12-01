// app/src/lib/pressClock.js
//
// ⭐ (2026-12-01) THE PAGE'S ONE PRESS CLOCK: when the member last pressed a key, a pointer, turned the wheel or typed.
// Three modules kept their own capture listeners for this (the bars store's quiet gate, the neighbour frames' idle
// cancel, the header ladder's owed fits), each a raw key listener outside the shortcut registry
// (pages/command/keyListenerCensus.test.js). They read and subscribe here instead: one listener per event type, bound on
// first use, capture and passive (it never handles or stops an event).

const KEY = 'keydown'
/** keydown, pointerdown, wheel: a press. */
export const PRESS = Object.freeze([KEY, 'pointerdown', 'wheel'])
/** keydown, pointerdown, input: a press or a typed character (the bars store's quiet gate). */
export const PRESS_OR_TYPE = Object.freeze([KEY, 'pointerdown', 'input'])
const ALL = [...new Set([...PRESS, ...PRESS_OR_TYPE])]

const _last = new Map(ALL.map((t) => [t, -Infinity]))
const _subs = new Set()   // { types: Set, cb }
let _bound = false

function _ensure() {
  if (_bound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  _bound = true
  const o = { capture: true, passive: true }
  for (const t of ALL) {
    window.addEventListener(t, (e) => {
      _last.set(t, Date.now())
      for (const s of [..._subs]) if (s.types.has(t)) { try { s.cb(e) } catch { /* a subscriber */ } }
    }, o)
  }
}

/** The last event of `types` (ms, Date.now clock; -Infinity: none yet). Starts the clock on first use. */
export function lastPress(types = PRESS) {
  _ensure()
  let at = -Infinity
  for (const t of types) { const v = _last.get(t); if (v > at) at = v }
  return at
}

/** Start the clock now (a press before the first read must count). */
export function ensurePressClock() { _ensure() }

/** `cb(event)` on every event of `types` (default PRESS). Returns the release. */
export function onPress(cb, types = PRESS) {
  _ensure()
  const s = { types: new Set(types), cb }
  _subs.add(s)
  return () => { _subs.delete(s) }
}

/** Tests: forget every press (the listeners stay bound). */
export function __resetPressClockForTests() { for (const t of ALL) _last.set(t, -Infinity) }
