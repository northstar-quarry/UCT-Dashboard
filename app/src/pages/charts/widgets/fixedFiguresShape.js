// app/src/pages/charts/widgets/fixedFiguresShape.js
//
// The pure halves of FixedFigures.jsx (its own file: a .jsx exports components only): a live number's widest like
// shape, and the sticky per-readout memory of it.

/** `v` (a number, or a fixed-2 string) as its like shape: digits 0, no sign. Pure. (No 2-digit minimum: the lead, rig
 *  46316744763, it made the readout ~14 px wider than shown and the one-row header shed it; the sticky memory covers growth.) */
export function zeroShape(v) {
  const t = typeof v === 'number' ? (Number.isFinite(v) ? Math.abs(v).toFixed(2) : '0.00') : String(v ?? '0.00').replace(/^[+\-−]/, '')
  const [i, f] = t.split('.')
  const int = (i || '0').replace(/[0-9]/g, '0')
  const frac = f == null ? '' : `.${f.replace(/[0-9]/g, '0')}`
  return `${int}${frac}`
}

// ⛔ (review of #3313) STICKY: the widest shape a readout has shown is kept (per symbol and readout part), so a value
// crossing 99.99 -> 100.00 widens the readout ONCE and coming back never narrows it again. Bounded (oldest dropped).
const STICKY_MAX = 512
// ⭐ (2026-11-29, reserve-for-fit) REMEMBERED ON THE DEVICE, so a repeat open reserves, before its first quote, the shape
// the readout last had: the one-row header's fit is decided before the paint with the readout's room in it, and the quote
// landing never changes it. No member data: a symbol and a digit shape.
const STORE_KEY = 'uct.dayGainShape.v1'
let sticky = null   // Map `${sym}|${part}` -> widest shape seen
function store() {
  if (sticky) return sticky
  sticky = new Map()
  try { const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null; if (raw) for (const [k, v] of JSON.parse(raw)) if (typeof k === 'string' && typeof v === 'string') sticky.set(k, v) } catch { /* none */ }
  return sticky
}
let saveTimer = null
function save() {
  if (saveTimer != null || typeof setTimeout !== 'function') return
  saveTimer = setTimeout(() => { saveTimer = null; try { localStorage.setItem(STORE_KEY, JSON.stringify([...store()])) } catch { /* full or blocked */ } }, 1000)
}
/** zeroShape(v), or the widest shape this key has had, whichever is wider. Remembers the wider. */
export function stickyShape(key, v) {
  const shape = zeroShape(v)
  const m = store()
  const prev = m.get(key)
  if (prev != null && prev.length >= shape.length) return prev
  m.delete(key)
  m.set(key, shape)
  if (m.size > STICKY_MAX) m.delete(m.keys().next().value)
  save()
  return shape
}
/** The shape this key last had (remembered on the device), or `fallback`. Not a write. */
export function rememberedShape(key, fallback = '0.00') {
  return store().get(key) ?? fallback
}
/** Tests only. */
export function __resetStickyShapesForTests() { sticky = null; if (saveTimer != null) { clearTimeout(saveTimer); saveTimer = null } }
