// app/src/pages/charts/widgets/fixedFiguresShape.js
//
// The pure halves of FixedFigures.jsx (its own file: a .jsx exports components only): a live number's widest like
// shape, and the sticky per-readout memory of it.

/** `v` (a number, or a fixed-2 string) as its widest like shape: digits 0, no sign, at least 2 integer digits. Pure. */
export function zeroShape(v) {
  const t = typeof v === 'number' ? (Number.isFinite(v) ? Math.abs(v).toFixed(2) : '0.00') : String(v ?? '0.00').replace(/^[+\-−]/, '')
  const [i, f] = t.split('.')
  const int = (i || '0').replace(/[0-9]/g, '0')
  const frac = f == null ? '' : `.${f.replace(/[0-9]/g, '0')}`
  return `${int.length < 2 ? '0'.repeat(2 - int.length) + int : int}${frac}`
}

// ⛔ (review of #3313) STICKY: the widest shape a readout has shown is kept (per symbol and readout part), so a value
// crossing 99.99 -> 100.00 widens the readout ONCE and coming back never narrows it again. Bounded (oldest dropped).
const STICKY_MAX = 512
const sticky = new Map()   // `${sym}|${part}` -> widest shape seen
/** zeroShape(v), or the widest shape this key has had, whichever is wider. Remembers the wider. */
export function stickyShape(key, v) {
  const shape = zeroShape(v)
  const prev = sticky.get(key)
  if (prev != null && prev.length >= shape.length) return prev
  sticky.delete(key)
  sticky.set(key, shape)
  if (sticky.size > STICKY_MAX) sticky.delete(sticky.keys().next().value)
  return shape
}
/** Tests only. */
export function __resetStickyShapesForTests() { sticky.clear() }
