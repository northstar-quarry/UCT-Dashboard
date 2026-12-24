// Watchlist reorder (top-tier audit #2): the pure rules behind the list's Edit order mode (ReorderList.jsx).
//
// A list's own order is its items' `sort_order` (the server answers items in that order); the member changes it by
// dragging a row by its handle (finger or mouse) or with the arrow keys on a focused handle, and the whole new order is
// written with PUT /api/watchlists/{id}/reorder.

/** `ids` with the id at `from` moved to `to` (both clamped). A new array; the same array when nothing moves. */
export function moveId(ids, from, to) {
  const n = ids.length
  if (!n) return ids
  const f = Math.max(0, Math.min(n - 1, from))
  const t = Math.max(0, Math.min(n - 1, to))
  if (f === t) return ids
  const out = ids.slice()
  const [it] = out.splice(f, 1)
  out.splice(t, 0, it)
  return out
}

/**
 * Where a dragged row lands. `mids` are the rows' vertical centres in the order they were when the drag began (the
 * dragged row included, at `from`); `centre` is where the dragged row's centre is now, in the same coordinates.
 * The row lands past every other row whose centre it has crossed.
 */
export function dropIndex(mids, from, centre) {
  let to = from
  for (let i = from + 1; i < mids.length; i++) if (centre > mids[i]) to = i
  if (to !== from) return to
  for (let i = from - 1; i >= 0; i--) if (centre < mids[i]) to = i
  return to
}

/**
 * How far each OTHER row slides while the dragged one hovers at `to`: the rows between its old and new places step
 * one row height towards the gap it left. `h` is the dragged row's height.
 */
export function shiftFor(i, from, to, h) {
  if (i === from) return 0
  if (from < to && i > from && i <= to) return -h
  if (from > to && i >= to && i < from) return h
  return 0
}

/** True when two id lists are the same order. */
export function sameOrder(a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
