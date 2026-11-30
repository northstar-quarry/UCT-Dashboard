// app/src/components/chart/legend/stickyTextShape.js
//
// ⭐ (2026-11-29, zero shifts: rig 46316744763, the legend's values changed width when the closed-market quote poll landed
// at ~30 s, and the legend and pane moved -16 px) the pure half of StickyText.jsx: a value's like SHAPE (digits 0 in
// tabular figures, a sign as '+'), and the widest shape each value cell has shown, so the cell is as wide as that and a new value of a shape it has had never changes its width.

const MAX_KEYS = 1024
const seen = new Map()   // key -> the widest shape (by length; a tie keeps the newest)

/** A text's like shape: every digit 0, a leading minus as '+'. Pure. */
export function shapeOfText(t) {
  return String(t ?? '').replace(/[0-9]/g, '0').replace(/^[-−]/, '+')
}

/** Remember `text`'s shape for `key`; the widest shape the cell must reserve. */
export function stickyShape(key, text) {
  const shape = shapeOfText(text)
  const prev = seen.get(key)
  if (prev != null && prev.length > shape.length) return prev
  seen.delete(key)
  seen.set(key, shape)
  if (seen.size > MAX_KEYS) seen.delete(seen.keys().next().value)
  return shape
}

/** Tests only. */
export function __resetStickyTextForTests() { seen.clear() }
