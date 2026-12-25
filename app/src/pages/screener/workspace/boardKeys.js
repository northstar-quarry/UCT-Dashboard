// A widget moved or resized with the arrow keys, by the rules a drag follows (repackAroundMoved.js, boardResize.js).
import { resolveResize } from '../../charts/boardResize'
import { repackAroundMoved } from '../../charts/repackAroundMoved'
import { COLS, ROWS, overlaps } from './boardModel'

const WAY = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
// Up, down and Space step the list a chart follows while that chart has the keyboard, as on Charts: which list, and how far.
// `bus`: the lists on the board; `active`: the one Charts' own lists take turns by (null: none yet); `own`: the colour of
// the one chart that has this window to itself. Null: not a key for it.
const OWN_KEYS = '[role="menu"], [role="dialog"], [role="listbox"], [role="slider"], [role="radiogroup"], input, textarea, select, [contenteditable]:not([contenteditable="false"])'
export function stepFrom(e, bus, active, own = null) {
  const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' || (e.key === ' ' && !e.shiftKey) ? 1 : 0
  if (!by || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || (e.shiftKey && by)) return null
  if (active != null && !bus.get(active)) return null // a watchlist of Charts' own was used last: the keys are its
  const at = e.target
  // Pressed nowhere in particular: the list used last. (A window's keys are sent to the page's document as well, those of a
  // hidden Charts page's windows too: never for the page.)
  const page = at === at?.ownerDocument?.body, chart = own ?? (page ? null : at?.closest?.('[data-chart-color]')?.dataset.chartColor)
  if (!page && (!chart || !at.closest || at.closest(OWN_KEYS) || (e.key === ' ' && at.closest('button, a, [role="button"], [role="tab"]')))) return null
  const id = chart ? bus.lead(chart) : bus.main(), list = bus.get(id)
  return list && !list.day ? { id, by, list } : null // a past day's list has keys of its own
}

export const isArrow = key => Object.hasOwn(WAY, key)
export const saidOf = (key, resize) => (resize
  ? { ArrowLeft: 'is narrower', ArrowRight: 'is wider', ArrowUp: 'is shorter', ArrowDown: 'is taller' }
  : { ArrowLeft: 'moved left', ArrowRight: 'moved right', ArrowUp: 'moved up', ArrowDown: 'moved down' })[key]

/** The board after one key, or null when the widget cannot go that way. */
export function nudge(widgets, id, key, resize, types) {
  const me = widgets.find(w => w.id === id)
  if (!me || !isArrow(key)) return null
  return resize ? resized(widgets, me, WAY[key], types) : moved(widgets, me, WAY[key], types)
}

// One step where that space is empty; otherwise to the far side of what is in the way, which goes around it.
function moved(widgets, me, [dx, dy], types) {
  const to = { x: me.x + dx, y: me.y + dy, w: me.w, h: me.h }
  if (to.x < 0 || to.y < 0 || to.x + to.w > COLS || to.y + to.h > ROWS) return null
  const inWay = widgets.filter(w => w !== me && overlaps(w, to))
  if (!inWay.length) return widgets.map(w => (w === me ? { ...w, ...to } : w))
  if (dx < 0) to.x = Math.min(...inWay.map(w => w.x))
  if (dx > 0) to.x = Math.max(...inWay.map(w => w.x + w.w)) - me.w
  if (dy < 0) to.y = Math.min(...inWay.map(w => w.y))
  if (dy > 0) to.y = Math.max(...inWay.map(w => w.y + w.h)) - me.h
  const next = repackAroundMoved(widgets, me.id, to, COLS, ROWS, types)
  const now = next.find(w => w.id === me.id)
  return now.x !== me.x || now.y !== me.y ? next : null
}

// Right and down make it bigger, left and up smaller. The edge away from the board's own edge moves; at that
// edge, or against a neighbour that can give no more, a bigger widget grows the other way.
function resized(widgets, me, [dx, dy], types) {
  const by = dx || dy
  const [at, size, far, near, end] = dx ? ['x', 'w', 'e', 'w', COLS] : ['y', 'h', 's', 'n', ROWS]
  const outer = me[at] + me[size] >= end
  const edges = by > 0 ? [!outer && far, me[at] > 0 && near] : [outer && me[at] > 0 ? near : far]
  for (const edge of edges.filter(Boolean)) {
    const box = { i: me.id, x: me.x, y: me.y, w: me.w, h: me.h, [size]: me[size] + by, ...(edge === near ? { [at]: me[at] - by } : {}) }
    const next = resolveResize(widgets, box, edge, types)
    const now = next.find(w => w.id === me.id)
    if (now[size] === box[size] && !next.some(w => w.id !== me.id && overlaps(w, now))) return next
  }
  return null
}
