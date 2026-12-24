// The board's resize: the rules, the eight handles and the pointer gesture. Moved out of ChartsWorkspace.jsx
// (2026-12-22) unchanged, so the /charts board and the Screener's boards resize with the same code.
// `defs` (type -> { minW, minH }) is a host's own widget sizes; left out, they are the Charts registry's.
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { WIDGET_REGISTRY } from '../../widgets/registry'
import { GRID_COLS } from './repackAroundMoved'
import { FIXED_ROWS } from './rowHeight'
import { commitResizeBoxes } from './resizeCommit'

const WIDGET_DEFAULTS = Object.fromEntries(Object.entries(WIDGET_REGISTRY).map(([id, w]) => [id, w.defaults]))

// Keep every widget FULLY within the viewport-locked grid — no widget may hang
// off any edge. The body is overflow:hidden, so an overhang just vanishes (the
// fundamentals-widget bug), and a widget shoved below FIXED_ROWS by a neighbor
// disappears off the bottom. This clamps BOTH axes: x/w to the column count and
// y/h to the row count, shrinking to fit after first clamping the origin so at
// least the min size survives. Applied on load, add, template-open, seam-resize,
// and every RGL layout change before persist — the single guarantee that nothing
// leaves the visible canvas.
export function clampWidgetsToRows(widgets, defs = WIDGET_DEFAULTS) {
  return widgets.map(w => {
    const def = defs[w.type] || {}
    const minH = def.minH || 3
    const minW = def.minW || 2
    // Horizontal (columns).
    const x = Math.max(0, Math.min(w.x || 0, GRID_COLS - minW))
    let cw = Math.max(minW, Math.min(w.w || minW, GRID_COLS))
    if (x + cw > GRID_COLS) cw = GRID_COLS - x  // x ≤ GRID_COLS-minW ⇒ cw ≥ minW
    // Vertical (rows).
    const y = Math.max(0, Math.min(w.y || 0, FIXED_ROWS - minH))
    let h = Math.max(minH, Math.min(w.h || minH, FIXED_ROWS))
    if (y + h > FIXED_ROWS) h = FIXED_ROWS - y  // y ≤ FIXED_ROWS-minH ⇒ h ≥ minH
    return { ...w, x, y, w: cw, h }
  })
}

// ── Resize "yield": shrink a neighbour instead of blocking / ejecting it ──────
// When the user drags one widget's edge into a neighbour, the neighbour gives up
// exactly the space the active widget grew into — its FAR edge stays pinned (so it
// can never be pushed off-canvas), only the touched near-edge moves — down to the
// neighbour's own min size. Once the neighbour bottoms out at its min, the active
// widget's edge is pulled back so the resize STOPS there instead of overlapping.

// Resolution is DIRECTIONAL — it acts along the axis the user is dragging (the
// handle), never the "axis of least overlap". That distinction matters: a purely
// VERTICAL resize must not shrink a side-neighbour's width or drag the active
// sideways just because a widget sits beside it (the bug where a chart beside the
// watchlist blocked the watchlist's top-edge drag). `axis` is 'h' | 'v' derived
// from the handle; corners pass whichever the caller resolves first.
function _resizeAxis(handle) {
  const h = handle.includes('e') || handle.includes('w')
  const v = handle.includes('n') || handle.includes('s')
  return { h, v }
}

// Shrink neighbour B away from active widget A along the RESIZE axis. B's far edge
// stays pinned (never pushed off-canvas); only the touched near edge moves, down to
// B's own min. No overlap on the resize axis ⇒ B is untouched.
function shrinkAwayFromActive(B, A, handle, defs) {
  const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x)
  const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y)
  if (ox <= 0 || oy <= 0) return B  // no overlap → untouched
  const def = defs[B.type] || {}
  const minW = def.minW || 2
  const minH = def.minH || 3
  const { h: horiz, v: vert } = _resizeAxis(handle)
  const useH = horiz && (!vert || ox <= oy)   // corner → axis of least overlap
  if (useH) {
    // B is only in a HORIZONTAL resize's path if it substantially shares ROWS with
    // A (≥ half the smaller height). A widget merely beside A with a sliver of
    // vertical overlap must not be dragged into the resize.
    if (oy < 0.5 * Math.min(A.h, B.h)) return B
    if ((B.x + B.w / 2) >= (A.x + A.w / 2)) {   // B is to the RIGHT of A
      const right = B.x + B.w
      const nx = Math.min(A.x + A.w, right - minW)
      return { ...B, x: nx, w: right - nx }
    }
    return { ...B, w: Math.max(minW, A.x - B.x) }  // B is to the LEFT of A
  }
  if (vert) {
    // B is only in a VERTICAL resize's path if it substantially shares COLUMNS with
    // A (≥ half the smaller width) — the fix for a chart beside the watchlist
    // blocking the watchlist's top-edge drag on a 1-column artifact overlap.
    if (ox < 0.5 * Math.min(A.w, B.w)) return B
    if ((B.y + B.h / 2) >= (A.y + A.h / 2)) {    // B is BELOW A
      const bottom = B.y + B.h
      const ny = Math.min(A.y + A.h, bottom - minH)
      return { ...B, y: ny, h: bottom - ny }
    }
    return { ...B, h: Math.max(minH, A.y - B.y) } // B is ABOVE A
  }
  return B
}

// After neighbours have shrunk as far as they can, pull the ACTIVE widget's edge
// back out of any neighbour it STILL overlaps (that neighbour hit its min), along
// the resize axis, so the resize stops flush instead of overlapping.
function clampActiveToNeighbors(widgets, activeId, handle, defs) {
  const idx = widgets.findIndex(w => w.id === activeId)
  if (idx < 0) return widgets
  const A = { ...widgets[idx] }
  const aMinW = defs[A.type]?.minW || 2
  const aMinH = defs[A.type]?.minH || 3
  const { h: horiz, v: vert } = _resizeAxis(handle)
  for (const B of widgets) {
    if (B.id === activeId) continue
    const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x)
    const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y)
    if (ox <= 0 || oy <= 0) continue
    const useH = horiz && (!vert || ox <= oy)
    if (useH) {
      if (oy < 0.5 * Math.min(A.h, B.h)) continue   // beside, not stacked horizontally
      if ((A.x + A.w / 2) <= (B.x + B.w / 2)) {  // A grew RIGHT into B
        A.w = Math.max(aMinW, B.x - A.x)
      } else {                                    // A grew LEFT into B
        const aRight = A.x + A.w
        A.x = B.x + B.w
        A.w = Math.max(aMinW, aRight - A.x)
      }
    } else if (vert) {
      if (ox < 0.5 * Math.min(A.w, B.w)) continue   // beside, not stacked vertically
      if ((A.y + A.h / 2) <= (B.y + B.h / 2)) {   // A grew DOWN into B
        A.h = Math.max(aMinH, B.y - A.y)
      } else {                                     // A grew UP into B
        const aBot = A.y + A.h
        A.y = B.y + B.h
        A.h = Math.max(aMinH, aBot - A.y)
      }
    }
  }
  return widgets.map(w => (w.id === activeId ? A : w))
}

// Full resize resolution: apply the active item's new geometry, shrink neighbours
// to yield the space along the resize axis, stop the active at any neighbour that
// hit its min, and clamp to the viewport. `active` is {i,x,y,w,h}; `handle` gives
// the resize direction.
export function resolveResize(widgets, active, handle, defs = WIDGET_DEFAULTS) {
  const withActive = widgets.map(w =>
    (w.id === active.i ? { ...w, x: active.x, y: active.y, w: active.w, h: active.h } : w))
  const A = withActive.find(w => w.id === active.i)
  if (!A) return clampWidgetsToRows(withActive, defs)
  const shrunk = withActive.map(B => (B.id === active.i ? B : shrinkAwayFromActive(B, A, handle, defs)))
  return clampWidgetsToRows(clampActiveToNeighbors(shrunk, active.i, handle, defs), defs)
}

// Custom resize-handle geometry — 4 edges (thin strips) + 4 corners (small
// squares), positioned against each widget's RGL-item box. `dir` uses n/s/e/w
// letters that applyResize tests with String.includes.
const _RH = 8   // edge thickness (px)
const _RC = 14  // corner size (px)
export const CUSTOM_RESIZE_HANDLES = [
  { dir: 'n',  cursor: 'ns-resize',   style: { top: 0, left: _RC, right: _RC, height: _RH } },
  { dir: 's',  cursor: 'ns-resize',   style: { bottom: 0, left: _RC, right: _RC, height: _RH } },
  { dir: 'e',  cursor: 'ew-resize',   style: { top: _RC, bottom: _RC, right: 0, width: _RH } },
  { dir: 'w',  cursor: 'ew-resize',   style: { top: _RC, bottom: _RC, left: 0, width: _RH } },
  { dir: 'nw', cursor: 'nwse-resize', corner: true, style: { top: 0, left: 0, width: _RC, height: _RC } },
  { dir: 'ne', cursor: 'nesw-resize', corner: true, style: { top: 0, right: 0, width: _RC, height: _RC } },
  { dir: 'sw', cursor: 'nesw-resize', corner: true, style: { bottom: 0, left: 0, width: _RC, height: _RC } },
  { dir: 'se', cursor: 'nwse-resize', corner: true, style: { bottom: 0, right: 0, width: _RC, height: _RC } },
]

/**
 * The gesture. `getWidgets()`: the widgets on the board as the resize starts. `onCommit(widgets)`: those widgets with
 * their final boxes, once, on release; false from it puts them back. `gap`: the grid's gap in px. Returns { startResize(e, widget, dir), resizingId }.
 */
export function useBoardResize({ getWidgets, onCommit, gap, defs = WIDGET_DEFAULTS }) {
  const [resizingId, setResizingId] = useState(null)   // the widget being resized: its host draws the placeholder
  // ── Custom resize (replaces RGL's) ────────────────────────────────────────
  // RGL cannot shrink a neighbour during a live resize — it only blocks or
  // push-moves, and it ignores layout-prop changes while a drag is active
  // (getDerivedStateFromProps returns null). So we own the resize: our handles
  // drive layout state directly, resolveResize shrinks the neighbour we grow into
  // (far edge pinned → never off-canvas) and stops the active widget once the
  // neighbour hits its min. Because there's no RGL activeDrag, every tick renders.
  const resizeRef = useRef(null)
  // Turn a pointer position into the widget's clamped target geometry (grid units).
  const resizeGeomAt = useCallback((st, clientX, clientY) => {
    const dCols = Math.round((clientX - st.startX) / st.unitW)
    const dRows = Math.round((clientY - st.startY) / st.unitH)
    let { x, y, w, h } = st.geom
    const H = st.handle
    if (H.includes('e')) w = st.geom.w + dCols
    if (H.includes('s')) h = st.geom.h + dRows
    if (H.includes('w')) { x = st.geom.x + dCols; w = st.geom.w - dCols }
    if (H.includes('n')) { y = st.geom.y + dRows; h = st.geom.h - dRows }
    const def = defs[st.type] || {}
    const minW = def.minW || 2, minH = def.minH || 3
    if (w < minW) { if (H.includes('w')) x -= (minW - w); w = minW }   // keep anchored edge fixed
    if (h < minH) { if (H.includes('n')) y -= (minH - h); h = minH }
    if (x < 0) { w += x; x = 0 }
    if (y < 0) { h += y; y = 0 }
    if (x + w > GRID_COLS) w = GRID_COLS - x
    if (y + h > FIXED_ROWS) h = FIXED_ROWS - y
    return { i: st.id, x, y, w, h }
  }, [defs])
  // PIXEL-SMOOTH active widget: write the exact mouse-following box straight to the
  // widget's DOM element (no React, no grid-snap) so its corner tracks the cursor
  // 1:1 with zero lag — mirrors how react-grid-layout moved the real element during
  // a resize. Grid-snap only decides where NEIGHBOURS yield + where it lands on drop.
  const applyActivePx = useCallback((st) => {
    const p = st.pixel, el = st.el
    if (!p || !el) return
    // transition:none is ESSENTIAL — .react-grid-item ships a `transition: all
    // 200ms`, so without this every write animates over 200ms and the widget
    // visibly lags the cursor. (RGL kills it via a `.resizing` class during its
    // own drags; ours isn't RGL's, so we kill it ourselves — also via the
    // .charts-resizing container class for the neighbours.)
    el.style.transition = 'none'
    el.style.left = `${p.left}px`; el.style.top = `${p.top}px`
    el.style.width = `${p.width}px`; el.style.height = `${p.height}px`
    el.style.zIndex = '7'
  }, [])
  // Re-assert the pixel box AFTER any React re-render during the resize (a neighbour
  // shrink re-renders the grid, and RGL would repaint the active widget at its
  // snapped size for one frame → a visible stutter). Runs before paint, so no flicker.
  useLayoutEffect(() => { const st = resizeRef.current; if (st) applyActivePx(st) })
  const startResize = useCallback((e, widget, handle) => {
    e.preventDefault(); e.stopPropagation()
    const el = e.currentTarget.parentElement
    const op = el?.offsetParent
    if (!el || !op || !widget.w || !widget.h) return
    // The board's real gap (0 when merged) — the pitch and the pixel boxes use the same one.
    const unitW = (el.offsetWidth + gap) / widget.w   // column pitch (colWidth + gap)
    const unitH = (el.offsetHeight + gap) / widget.h  // row pitch
    const aL = el.offsetLeft, aT = el.offsetTop
    // Full-grid pixel bounds derived from the pitch — NOT op.clientHeight, which is
    // RGL's content-fit container height (a short widget → short container → the
    // pixel clamp would stop the bottom mid-canvas). originL/T is grid cell (0,0).
    const originL = aL - widget.x * unitW
    const originT = aT - widget.y * unitH
    const def = defs[widget.type] || {}
    // The layout at resize START — the STABLE base every tick resolves against, so
    // neighbour shrink never compounds and the resolve is deterministic.
    // (`getWidgets` leaves out whatever is not on the board: a floated or popped-out widget's slot is free space.)
    const baseWidgets = getWidgets()
    const st = {
      id: widget.id, type: widget.type, handle, baseWidgets,
      startX: e.clientX, startY: e.clientY,
      geom: { x: widget.x, y: widget.y, w: widget.w, h: widget.h },
      el, unitW, unitH,
      // Pixel-follow is bounded ONLY by the canvas (+ the widget's own min) so it
      // NEVER gets stuck against a neighbour mid-drag — it tracks the mouse the whole
      // way. The neighbour still shrinks live, and the RELEASE (resolveResize) snaps
      // the widget flush beside a genuine neighbour (or free of a side-neighbour).
      minL: originL, minT: originT,
      maxR: originL + GRID_COLS * unitW - gap,
      maxB: originT + FIXED_ROWS * unitH - gap,
      aL, aT, aW: el.offsetWidth, aH: el.offsetHeight,
      minWpx: (def.minW || 2) * unitW - gap,
      minHpx: (def.minH || 3) * unitH - gap,
      pixel: null, snapKey: '', resolved: null, raf: 0, gap, ptr: null,
    }
    // ── Ultra-smooth (owner 11-14) ──────────────────────────────────────────────
    // 1) Pointer events only RECORD the latest position; ONE requestAnimationFrame per
    //    screen frame applies it. A fast mouse fires several pointermoves per frame —
    //    writing the box on each made the widget (and the chart inside, via its resize
    //    observers) lay out several times a frame: the "skippy" feel.
    // 2) Neighbours yield by writing THEIR pixel boxes straight to the DOM too — no React
    //    re-render of the whole board on every grid-cell crossing. The board commits ONCE,
    //    on release (the same resolveResize result, so where things land is unchanged).
    const boxOf = (g) => ({
      left: st.minL + g.x * st.unitW, top: st.minT + g.y * st.unitH,
      width: g.w * st.unitW - st.gap, height: g.h * st.unitH - st.gap,
    })
    const elOf = (id) => (id === st.id ? el : op.querySelector(`[data-widget-id="${CSS.escape(String(id))}"]`))
    const writeBox = (node, bx) => {
      node.style.transition = 'none'
      node.style.left = `${bx.left}px`; node.style.top = `${bx.top}px`
      node.style.width = `${bx.width}px`; node.style.height = `${bx.height}px`
    }
    st.touched = new Set()
    const frame = () => {
      st.raf = 0
      if (resizeRef.current !== st || !st.ptr) return
      const { x: cx, y: cy } = st.ptr
      const dx = cx - st.startX, dy = cy - st.startY
      // a) The active widget's pixel box — exact cursor follow, bounded by the canvas only.
      let left = st.aL, top = st.aT, width = st.aW, height = st.aH
      if (handle.includes('e')) width = st.aW + dx
      if (handle.includes('s')) height = st.aH + dy
      if (handle.includes('w')) { left = st.aL + dx; width = st.aW - dx }
      if (handle.includes('n')) { top = st.aT + dy; height = st.aH - dy }
      if (width < st.minWpx) { if (handle.includes('w')) left -= (st.minWpx - width); width = st.minWpx }
      if (height < st.minHpx) { if (handle.includes('n')) top -= (st.minHpx - height); height = st.minHpx }
      if (left < st.minL) { width += left - st.minL; left = st.minL }
      if (top < st.minT) { height += top - st.minT; top = st.minT }
      if (left + width > st.maxR) width = st.maxR - left
      if (top + height > st.maxB) height = st.maxB - top
      st.pixel = { left, top, width, height }
      applyActivePx(st)
      // b) Neighbours: only when the snapped target crosses a grid cell, resolved against
      //    the STABLE start layout (shrink never compounds), written straight to the DOM.
      const g = resizeGeomAt(st, cx, cy)
      const key = `${g.x},${g.y},${g.w},${g.h}`
      if (key === st.snapKey) return
      st.snapKey = key
      const full = resolveResize(st.baseWidgets, g, handle, defs)
      const base = Object.fromEntries(st.baseWidgets.map(w => [w.id, w]))
      for (const w of full) {
        if (w.id === st.id) continue
        const b0 = base[w.id]
        const moved = !b0 || b0.x !== w.x || b0.y !== w.y || b0.w !== w.w || b0.h !== w.h
        if (!moved && !st.touched.has(w.id)) continue
        const node = elOf(w.id)
        if (!node) continue
        writeBox(node, boxOf(w))
        st.touched.add(w.id)
      }
    }
    const onMove = (ev) => {
      if (resizeRef.current !== st) return
      st.ptr = { x: ev.clientX, y: ev.clientY }
      if (!st.raf) st.raf = requestAnimationFrame(frame)
    }
    const onUp = (ev) => {
      if (resizeRef.current !== st) return
      if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0 }
      const g = resizeGeomAt(st, ev.clientX, ev.clientY)
      const resolved = resolveResize(st.baseWidgets, g, handle, defs)
      // Pin every element we moved (the active one + each neighbour) to its RESOLVED
      // pixel box, so the DOM already matches the committed grid geometry — React may
      // skip a no-op style write (a neighbour that ended where it began), and must never
      // be left showing an interim drag box. Then restore transitions — ⭐ (2026-11-29) only once the first frame has
      // painted the snapped box (resizeCommit.js): restored in this task, the snap ANIMATED over 200 ms after release.
      const landed = [], were = []
      for (const w of resolved) {
        if (w.id !== st.id && !st.touched.has(w.id)) continue
        const node = elOf(w.id)
        if (node) { landed.push([node, boxOf(w)]); were.push([node, boxOf(st.baseWidgets.find(b => b.id === w.id))]) }
      }
      commitResizeBoxes(landed, { stillOff: () => resizeRef.current != null })
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      resizeRef.current = null
      setResizingId(null)
      // Refused (false: the Screener takes no board with two widgets over each other): back where they were. Nothing saved
      // changed, so nothing would be drawn again and the boxes written above would stay.
      if (onCommit(resolved) === false) commitResizeBoxes(were, { stillOff: () => resizeRef.current != null })
    }
    resizeRef.current = st
    setResizingId(widget.id)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }, [resizeGeomAt, applyActivePx, getWidgets, onCommit, gap, defs])
  return { startResize, resizingId }
}
