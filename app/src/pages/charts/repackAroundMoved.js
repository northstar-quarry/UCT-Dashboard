// The board's DROP rule, on its own so a board can use it without loading the Charts workspace.
//
// Moved out of ChartsWorkspace.jsx unchanged (2026-11-18). The Screener's scan board runs the same
// rule (pages/screener/focus/board/ScanBoard.jsx) and used to load the whole Charts workspace
// module, several thousand lines and everything it imports, for this one function. Now it loads
// this file. ChartsWorkspace imports the rule from here and re-exports it, so every existing
// import keeps working.
//
// Pure: no React, no DOM. The only inputs are the widget registry's min sizes and the grid's size.
import { WIDGET_REGISTRY } from '../../widgets/registry'
import { FIXED_ROWS } from './rowHeight'
import { fillGaps } from './placement/arrange'

/** The board's column count at every breakpoint (see the note on COLS in ChartsWorkspace.jsx). */
export const GRID_COLS = 24

// The id -> defaults view of the widget registry: the same view ChartsWorkspace builds.
const WIDGET_DEFAULTS = Object.fromEntries(
  Object.entries(WIDGET_REGISTRY).map(([id, w]) => [id, w.defaults]),
)

// `defs` (every rule below, last argument): the sizes of the widget types the board can hold, { type: { minW, minH } }.
// Left out, it is the Charts registry's, as it always was; the Screener's workspace also holds types of its own
// (screener/workspace/widgetTypes.js) and hands in both.

/** One widget clamped fully inside a cols x rows grid, never below its type's min size. */
export function clampOne(w, cols, rows, defs = WIDGET_DEFAULTS) {
  const def = defs[w.type] || {}
  const minH = def.minH || 3, minW = def.minW || 2
  const x = Math.max(0, Math.min(w.x | 0, cols - minW))
  let cw = Math.max(minW, Math.min(w.w | 0, cols)); if (x + cw > cols) cw = cols - x
  const y = Math.max(0, Math.min(w.y | 0, rows - minH))
  let h = Math.max(minH, Math.min(w.h | 0, rows)); if (y + h > rows) h = rows - y
  return { ...w, x, y, w: cw, h }
}

// On-DROP re-pack (the grid uses allowOverlap so NOTHING moves while you drag — the
// board only rearranges once, here, when you let go). The moved widget keeps exactly
// the slot it was dropped on (clamped inside the grid). Every OTHER widget is then
// re-tiled around it, BIGGEST-first — so the large chart claims the big open region
// and small panels tuck into the leftover corners. Each keeps its native size when it
// fits; otherwise it shrinks (height preserved, width first) to the largest size that
// does, landing as close to where it already was as possible. Every widget is placed
// STRICTLY inside the grid (a full 2-D fit test, not a vertical push), so a displaced
// widget can never overlap the newcomer or shoot off the visible canvas. `rect` is the
// dropped {x,y,w,h}; `movedId` the dragged widget's id.
// ⛔ A drop never stacks widgets (owner QA 12-09). On a full board a big drop can leave no free spot for some widget;
// that widget used to land on a fixed bottom-left fallback, on top of whatever was there (two widgets came back at
// the same corner). Now the drop is tried as dropped, then with the dropped widget at its minimum size, and when
// neither leaves room for everyone it does not happen: the board comes back unchanged and the widget snaps back.
export function repackAroundMoved(widgets, movedId, rect, cols = GRID_COLS, rows = FIXED_ROWS, defs = WIDGET_DEFAULTS) {
  const moved0 = widgets.find(w => w.id === movedId)
  if (!moved0) return widgets
  const def = defs[moved0.type] || {}
  const tries = [rect, { ...rect, w: Math.min(rect.w, def.minW || 2), h: Math.min(rect.h, def.minH || 3) }]
  for (const r of tries) {
    const packed = packAround(widgets, moved0, r, cols, rows, defs)
    if (packed) return packed
  }
  return widgets
}

// One attempt: the moved widget at `rect`, every other widget re-tiled around it. Null when one can't fit.
function packAround(widgets, moved0, rect, cols, rows, defs) {
  const movedId = moved0.id
  const moved = clampOne({ ...moved0, x: rect.x, y: rect.y, w: rect.w, h: rect.h }, cols, rows, defs)
  // AUTO-SHRINK the dropped widget so it fits BELOW whatever it was dropped under,
  // instead of getting stuck: the board is height-locked, so a tall widget dragged
  // low simply caps its height to the rows left beneath its top. A normal drop (it
  // already fits) is untouched — this only bites when y sits near the bottom.
  const movedMinH = (defs[moved.type] || {}).minH || 3
  moved.h = Math.max(movedMinH, Math.min(moved.h, rows - moved.y))

  // Cell-occupancy grid. Seed it with the moved widget; everything else fits around it.
  const occ = Array.from({ length: rows }, () => new Array(cols).fill(false))
  const fill = (r) => {
    for (let y = r.y; y < r.y + r.h && y < rows; y++)
      for (let x = r.x; x < r.x + r.w && x < cols; x++) occ[y][x] = true
  }
  const freeAt = (x, y, w, h) => {
    if (x < 0 || y < 0 || x + w > cols || y + h > rows) return false
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) if (occ[yy][xx]) return false
    return true
  }
  fill(moved)

  const rest = widgets.filter(w => w.id !== movedId).map(w => clampOne(w, cols, rows, defs))
  rest.sort((a, b) => (b.w * b.h) - (a.w * a.h) || (a.y - b.y) || (a.x - b.x))

  const placed = [moved]
  for (const w of rest) {
    const def = defs[w.type] || {}
    const minW = def.minW || 2, minH = def.minH || 3
    let best = null
    // Keep native size if it fits; otherwise shrink height LAST (a chart stays tall,
    // narrowing first). Among the free spots at the chosen size, land nearest to where
    // the widget already was so it doesn't teleport across the board.
    for (let th = Math.min(w.h, rows); th >= minH && !best; th--) {
      for (let tw = Math.min(w.w, cols); tw >= minW && !best; tw--) {
        let spot = null
        for (let y = 0; y <= rows - th; y++) {
          for (let x = 0; x <= cols - tw; x++) {
            if (!freeAt(x, y, tw, th)) continue
            const d = Math.abs(x - w.x) + Math.abs(y - w.y)
            if (!spot || d < spot.d) spot = { x, y, d }
          }
        }
        if (spot) best = { x: spot.x, y: spot.y, w: tw, h: th }
      }
    }
    if (!best) return null   // no free spot at even its minimum: this attempt fails (never stacked)
    fill(best)
    placed.push({ ...w, x: best.x, y: best.y, w: best.w, h: best.h })
  }
  const byId = Object.fromEntries(placed.map(p => [p.id, p]))
  return widgets.map(w => byId[w.id] || w)
}

// A saved board whose widgets overlap (the 12-09 placement bug wrote some) is repaired when it loads: the biggest
// widget stays where it is and the rest re-tile around it, each as near its old spot as it fits (the drop rule). A
// valid board comes back untouched (the same array); one that cannot be repaired is left as it was.
export function healOverlaps(widgets, cols = GRID_COLS, rows = FIXED_ROWS, defs = WIDGET_DEFAULTS) {
  const list = Array.isArray(widgets) ? widgets : []
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  let overlapping = false
  for (let i = 0; i < list.length && !overlapping; i++)
    for (let j = i + 1; j < list.length && !overlapping; j++) overlapping = hit(list[i], list[j])
  if (!overlapping) return widgets
  const anchor = list.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a))
  const rect = { x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h }
  const packed = packAround(list, anchor, rect, cols, rows, defs)
  if (packed) return packed
  // Full sizes don't fit (their total area is more than the board): place every other widget at its MINIMUM, then
  // grow each back into the free space around it, so the space is shared instead of the repair giving up.
  const atMin = list.map(w => {
    if (w.id === anchor.id) return w
    const d = defs[w.type] || {}
    return { ...w, w: Math.min(w.w, d.minW || 2), h: Math.min(w.h, d.minH || 3) }
  })
  const small = packAround(atMin, anchor, rect, cols, rows, defs)
  if (!small) return widgets
  const grown = fillGaps(small, small.filter(w => w.id !== anchor.id).map(w => w.id), cols, rows)
  return small.map(w => (grown[w.id] ? { ...w, ...grown[w.id] } : w))
}
