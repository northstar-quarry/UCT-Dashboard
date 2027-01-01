// app/src/components/chart/useRowAsk.js
//
// ⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") THE HALF OF A ROW'S PRESS PATH THAT NEEDS NO CHART BESIDE THE
// LIST: when a mouse on a row counts as a choice, so that something may be asked for ahead of the click. Three things:
//   useKeyQuiet      a key, a wheel turn or a press moves rows under a still pointer; that is no choice
//   useListPointer   one list's rows heard on the element that holds them
//   useRowAsk        for a list whose chart is BUILT by the click (the dark pool's rows): there is no hidden layer to name a row to,
//                    so its rows only ask, under the same rules
// Out of useRowPress.js (which adds the naming, and hands these on under the names it always had), so that a page with no chart
// loaded can use it: this file brings in the press clock and nothing else.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { lastPress, ensurePressClock } from '../../lib/pressClock'

/** How long after a key no resting mouse counts (an arrow walk scrolls rows under a still pointer). */
export const ROW_HOVER_KEY_QUIET_MS = 1000
/** ...and how far a pointer moves before it has moved. */
export const ROW_HOVER_STILL_PX = 4
/** The row's warm at a press: no debounce (barsWarm prefetchBarOnIntent; a hover's wait still pending is taken over, never run
 *  twice). */
export const ROW_PRESS_INTENT = Object.freeze({ delay: 0 })
/** (useListPointer) how long a mouse is on a row before its bars are asked for: the hover's own debounce (prefetchBarOnIntent),
 *  held here instead, where leaving the row ends it. */
export const ROW_HOVER_WARM_MS = 120
/** (2026-12-31, useRowPress `near`) How long a mouse is on a row before the rows there go on the live stream: on its way across a list it
 *  asks for none (the timeframe buttons' own wait, pane/ChartTfBar TFS_NEAR_MS)... */
export const ROW_NEAR_MS = 40
/** ...and how many on either side of it go with it: a mouse slowing down is that far from where it stops. */
export const ROWS_NEAR = 2
/** ...and how long after a key or a press at the earliest: its chart takes over what it asked for on the live stream first. */
export const ROW_NEAR_AFTER_PRESS_MS = 300
/** The rows beside `el` in `list`, nearest first, as they stand on the page (`rowSel`: what a row is there): sorted, grouped or folded, no
 *  stored order says that, and of a long list the page holds the rows in sight. */
export const rowsBeside = (list, rowSel, el) => {
  const rows = [...list.querySelectorAll(rowSel)], i = rows.indexOf(el), out = []
  for (let d = 1; i >= 0 && d <= ROWS_NEAR; d++) out.push(rows[i + d], rows[i - d])
  return out.filter(Boolean)
}
// the page's one press clock (lib/pressClock.js: a key, a pointer press or the wheel), never a listener of this module's
// own (keyListenerCensus.test.js). A wheel scroll moves rows under a still pointer exactly as an arrow walk does.
ensurePressClock()

/**
 * The key-quiet rule. `quiet(types)`: was there a key, a wheel turn or a press this recently? `moved(types)`: has the pointer moved on
 * a row since it (ROW_HOVER_STILL_PX or more; a first sighting is no move)? `note(x, y)`: where a row's handler sees the pointer now.
 * The same object for the list's life.
 */
export function useKeyQuiet() {
  const [it] = useState(() => {
    let p = null
    return {
      note: (x, y) => {
        const nx = Number(x), ny = Number(y)
        if (!Number.isFinite(nx) || !Number.isFinite(ny)) return
        if (!p) { p = { x: nx, y: ny, movedAt: -Infinity }; return }
        if (Math.abs(nx - p.x) < ROW_HOVER_STILL_PX && Math.abs(ny - p.y) < ROW_HOVER_STILL_PX) return
        p = { x: nx, y: ny, movedAt: Date.now() }
      },
      quiet: (types) => Date.now() - lastPress(types) < ROW_HOVER_KEY_QUIET_MS,
      moved: (types) => (p?.movedAt ?? -Infinity) > lastPress(types),
    }
  })
  return it
}

/**
 * A path for `useListPointer` whose rows only ask: `ask(sym)` (the same function for the list's life) for the row a mouse has stayed
 * on, and at once for the row it presses. A row a scroll or an arrow walk left under a pointer that never moved is not asked for,
 * and a finger asks for nothing.
 */
export function useRowAsk(ask) {
  const pointer = useKeyQuiet()
  return useMemo(() => ({
    onRowIntent: () => {},
    warmRow: (sym) => { if (!pointer.quiet() || pointer.moved()) ask(sym) },
    onRowPress: ask,
    onRowHoverRest: (sym, x, y) => { if (sym) pointer.note(x, y) },
    onRowHoverMove: (sym, x, y) => pointer.note(x, y),
  }), [ask, pointer])
}

/**
 * The rows' pointer heard ONCE, on the element that holds them, for a list whose rows are drawn by several components (or have
 * pointer handlers of their own): what a watchlist row's own handlers do (pages/Watchlists.jsx WatchRow), with the same guards.
 * A mouse only, its main button only; resting on a row names it, staying on it warms its bars, leaving it ends both waits (a
 * pointer drawn across a list asks the server for nothing). A finger names nothing; its row's bars are asked for as it lands.
 * `path`: useRowPress's or useRowAsk's (null: no handler at all). `symAt(element)`: the ticker of the row that element is in, or null.
 * `rowSel`: what a row of this list is on the page (a selector), for the rows beside the one the mouse comes to (useRowPress `near`);
 * none: they are not asked for. ⛔ Only for a `symAt` that reads and does nothing else: it is asked about rows nobody is on.
 */
export function useListPointer(path, symAt, rowSel = null) {
  const at = useRef(symAt)
  useLayoutEffect(() => { at.current = symAt })
  const over = useRef(null)   // the row the pointer is on
  const stay = useRef(0)      // its warm, still waiting
  useEffect(() => () => clearTimeout(stay.current), [])
  return useMemo(() => {
    if (!path) return null
    const { onRowIntent, warmRow, onRowPress, onRowHoverRest, onRowHoverMove } = path
    const leave = () => {
      if (over.current == null) return
      over.current = null
      clearTimeout(stay.current)
      onRowHoverRest(null)
    }
    return {
      onPointerDown: (e) => {
        if (e.button !== 0 || e.pointerType !== 'mouse') return
        const sym = at.current(e.target)
        if (!sym) return
        clearTimeout(stay.current)   // (the press asks for its row's bars itself)
        onRowPress(sym)
      },
      onPointerOver: (e) => {
        const sym = at.current(e.target)
        if (!sym) { leave(); return }
        if (sym === over.current) return
        over.current = sym
        clearTimeout(stay.current)
        if (e.pointerType !== 'mouse') { onRowIntent(sym); return }
        stay.current = setTimeout(() => warmRow(sym), ROW_HOVER_WARM_MS)
        const list = e.currentTarget, el = e.target
        onRowHoverRest(sym, e.clientX, e.clientY,
          rowSel ? () => rowsBeside(list, rowSel, el.closest(rowSel)).map((r) => at.current(r)).filter(Boolean) : null)
      },
      onPointerMove: (e) => {
        if (e.pointerType === 'mouse' && over.current != null) onRowHoverMove(over.current, e.clientX, e.clientY)
      },
      onPointerLeave: leave,
    }
  }, [path, rowSel])
}
