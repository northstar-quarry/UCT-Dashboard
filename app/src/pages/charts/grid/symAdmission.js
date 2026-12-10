//
// Fetch-herd guard for group switches. The mount queue (useStaggeredMount) is
// keyed by cell id, so a same-id symbol swap slips past it -> N simultaneous
// cold /api/bars fetches (the 2026-05-24 incident). Keying the queue on
// `${id}::${sym}` makes a sym swap re-enter the throttle. This module decides
// which sym a still-mounted cell should LOAD this render so the chart instance
// is never torn down: the target sym once admitted, else the last admitted sym
// (old chart stays), else null (first mount -> skeleton).

export function chartKeys(cells) {
  const out = []
  for (const c of cells || []) {
    if (c && c.sym) out.push(`${c.id}::${c.sym}`)
  }
  return out
}

export function admittedSym(cell, mountedKeys, prevSyms) {
  if (!cell || !cell.sym) return { sym: null, admitted: false }
  if (mountedKeys.has(`${cell.id}::${cell.sym}`)) return { sym: cell.sym, admitted: true }
  const prev = prevSyms && prevSyms[cell.id]
  return { sym: prev || null, admitted: false }
}

/**
 * ⭐ (2026-12-10) THE CELL EACH CHART IS HANDED: the board's own object while it draws its own symbol, else one copy with
 * the symbol it draws, the same copy until either changes. GridChartCell is memoized and StockChart is not: a fresh
 * object every render of the grid rendered all eight charts for a ticker typed into one, for the cell the pointer
 * crossed, and on every live price poll.
 */
export function makeDrawnCells() {
  const held = new WeakMap()   // the board's cell -> its copy
  return (cell, sym) => {
    if (cell.sym === sym) return cell
    const h = held.get(cell)
    if (h && h.sym === sym) return h
    const out = { ...cell, sym }
    held.set(cell, out)
    return out
  }
}

/** `next`, with every badge equal to the one before it kept the same object (a price poll rebuilds them all). */
export function heldBadges(prev, next) {
  return next.map((b, i) => {
    const p = prev?.[i]
    return p && b && Object.keys(b).every((k) => Object.is(p[k], b[k])) ? p : b
  })
}
