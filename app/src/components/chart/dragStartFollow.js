// ⭐ A DRAG FOLLOWS THE POINTER FROM ITS FIRST MOVE (2026-11-28, chart-speed interactions lane, owner's bar: every
// interaction's first complete paint <= 40 ms).
//
// The library (lightweight-charts 5.2) starts a mouse pan two moves late:
//   * the first pressed move at least 5 px (Manhattan) from the press only records where the scroll starts
//     (PaneWidget._pressedMouseTouchMoveEvent: `_startScrollingPos = { x, y }`);
//   * the next move at a different position anchors the scroll THERE (`startScrollTime(localX)`) and scrolls by zero;
//   * only the third move moves the chart, by (third - second).
// So for two frames of a drag the chart stands still under a moving pointer (measured in a bare page with the library
// alone: mousedown at 0, moves at +2/+35/+68 ms, the first range change at +84 ms), and the grabbed bar then sits the
// travel of those two moves away from the pointer for the rest of the drag.
//
// This module puts the time scale, on EVERY pressed move of a mouse pan, where the library's own drag would put it
// had it anchored at the press: `rightOffset = atPress - (x - pressX) / barSpacing` (TimeScale.scrollTimeTo's own
// formula). The API's `scrollToPosition` is an invalidation applied at the next frame, after the library's own handler
// of the same move has set its (late-anchored) offset, so the frame paints this one; the library's anchor is never
// read back, so the follow cannot drift from the pointer. (Moving only the first two moves does not work: the second
// move's write lands after the library anchors on the offset before it, and the drag ends one move short; measured.)
// The pointer position decides the offset alone, so the release leaves the chart exactly where the last frame was.

// Only where the library itself will pan (the same conditions, read at each event):
//   * a left mouse button press (touch has its own path and is left alone) on one of the library's own canvases inside
//     a PANE: not an axis, not a pane separator, not an overlay drawn over the chart (a drawing, a measure);
//   * `handleScroll.pressedMouseMove` on at that move (a Shift+drag measure or a frozen exhibit turns it off);
//   * the time scale holds bars.
// Only the TIME axis is moved: the price axis of a manually scaled chart still starts at the second move, as before.
// Off: localStorage 'uct.dragStartFollow' = '0'.

const CANCEL_CLICK_MANHATTAN = 5   // lightweight-charts Constants.CancelClickManhattanDistance

function disabled() {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem('uct.dragStartFollow') === '0' } catch { return false }
}

/** The library chart behind the render-window facade (chart/windowedChart.js), or the chart itself. */
export function libraryChart(chart) {
  const w = chart && chart.window
  const raw = w && (typeof w.raw === 'function' ? w.raw() : w.raw)
  return raw || chart
}

function panScrollOn(lib) {
  let hs
  try { hs = lib.options().handleScroll } catch { return false }
  if (hs === false) return false
  if (hs && typeof hs === 'object' && hs.pressedMouseMove === false) return false
  return true
}

/** The library's bar spacing now, from its own visible range (TimeScale: to - from = width / barSpacing - 1). */
function barSpacingOf(ts) {
  const r = ts.getVisibleLogicalRange()
  const w = ts.width()
  if (!r || !(w > 0)) return null
  const bars = r.to - r.from + 1
  return bars > 0 ? w / bars : null
}

/** Is (clientX, clientY) inside a price PANE of the library chart (left of the right axis, right of the left one,
 *  above the time axis)? */
function inPane(lib, el, clientX, clientY) {
  const rect = el.getBoundingClientRect()
  const x = clientX - rect.left
  const y = clientY - rect.top
  let left = 0
  try { left = lib.priceScale('left').width() || 0 } catch { left = 0 }
  const ts = lib.timeScale()
  const w = ts.width()
  const axisH = (() => { try { return ts.height() || 0 } catch { return 0 } })()
  return x >= left && x < left + w && y >= 0 && y < rect.height - axisH
}

/**
 * Attach the first-move follow to `chart` (a library chart or its render-window facade). Returns the detach.
 * `win`: the window to listen on (tests pass their own).
 */
export function attachDragStartFollow(chart, { win = typeof window !== 'undefined' ? window : null } = {}) {
  const lib = libraryChart(chart)
  let el = null
  try { el = lib.chartElement() } catch { el = null }
  if (!lib || !el || !win) return () => {}
  let st = null   // { x, y, base, bs, cancel, ax, lx } (ax: the anchor x of `base`; lx: the last move's x)

  const onDown = (e) => {
    st = null
    if (e.button !== 0 || disabled()) return
    const t = e.target
    if (!t || t.tagName !== 'CANVAS' || !el.contains(t)) return
    if (!inPane(lib, el, e.clientX, e.clientY)) return
    let ts, base, bs
    try {
      ts = lib.timeScale()
      base = ts.scrollPosition()
      bs = barSpacingOf(ts)
    } catch { return }
    if (!Number.isFinite(base) || !(bs > 0)) return
    st = { x: e.clientX, y: e.clientY, base, bs, cancel: false, ax: e.clientX, lx: e.clientX }
  }

  // (review of #3178) the bar spacing is read at EVERY move: a wheel zoom during the drag changes it (and the offset with
  // it). On a change the anchor moves to where the view is now and the pointer was at the last move, so the drag goes on
  // from the zoomed view at the new spacing, as the library's own drag does, never from the press at the old one.
  const follow = (x) => {
    try {
      const ts = lib.timeScale()
      const bs = barSpacingOf(ts)
      if (!(bs > 0)) { st = null; return }
      if (Math.abs(bs - st.bs) > 1e-9 * st.bs) { st.base = ts.scrollPosition(); st.ax = st.lx; st.bs = bs }
      ts.scrollToPosition(st.base - (x - st.ax) / st.bs, false)
      st.lx = x
    } catch { st = null }
  }

  const onMove = (e) => {
    if (!st) return
    if ((e.buttons & 1) === 0) { st = null; return }
    if (!st.cancel) {
      if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) < CANCEL_CLICK_MANHATTAN) return
      st.cancel = true
    }
    // the library reads its options at each move: off now, it does not pan this move, and neither do we
    if (!panScrollOn(lib)) { st = null; return }
    follow(e.clientX)
  }

  const onUp = () => { st = null }

  el.addEventListener('mousedown', onDown, true)
  win.addEventListener('mousemove', onMove, true)
  win.addEventListener('mouseup', onUp, true)
  return () => {
    st = null
    try { el.removeEventListener('mousedown', onDown, true) } catch { /* gone */ }
    try { win.removeEventListener('mousemove', onMove, true) } catch { /* gone */ }
    try { win.removeEventListener('mouseup', onUp, true) } catch { /* gone */ }
  }
}
