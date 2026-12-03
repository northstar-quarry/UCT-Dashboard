// ── A WHEEL ZOOM KEEPS THE NEWEST CANDLE WHERE IT IS (owner 12-02) ─────────────────────────────────────────────────
// "when i use the mouse and scroll in and scroll out the bottom one moves and i want that locked so the most recent candle
// stays where it is unless i fully scroll back".
//
// lightweight-charts zooms a wheel with `rightBarStaysOnScroll` by changing the bar width and keeping the right offset in
// BARS (timeScale zoom: setBarSpacing, no setRightOffset). The gap in PIXELS is offset x width, so it grows on a zoom in
// and shrinks on a zoom out: the newest candle, and the gap arrow on it, slide. This keeps the PIXEL gap instead:
//   capture phase (before the library's own listener, which sits on an element inside the container): note the gap in px
//   bubble phase (after it): if the bar width changed, put the offset back at that many px in the new width
// Left alone: a pan (any sideways wheel), a zoom the library clamped (width unchanged), and a chart scrolled back so the
// newest candle is past the right edge (offset < 0): there is nothing on screen to hold.
// The saved gap (scaleTime.rightMargin, in bars) is not written: only a drag of the gap arrow saves it.
// Railed: wheelZoomKeepsNewest.test.js.

/** Install on the chart's container. `getChart` returns the live chart (or null mid-mount). Returns the cleanup. */
export function keepNewestOnWheelZoom(el, getChart) {
  let before = null
  const timeScale = () => {
    try { return getChart()?.timeScale?.() || null } catch { return null }
  }
  const onCapture = (e) => {
    before = null
    if (!e.deltaY || e.deltaX) return                      // a pan, or a diagonal gesture: the member is moving the chart
    const ts = timeScale()
    if (!ts) return
    try {
      const pos = ts.scrollPosition()
      const spacing = ts.options()?.barSpacing
      // the newest candle's CENTRE sits (offset + 1/2) bars in from the right edge: hold that, not its edge (the half bar
      // scales with the width too)
      if (Number.isFinite(pos) && pos >= 0 && spacing > 0) before = { px: (pos + 0.5) * spacing, spacing }
    } catch { /* mid-load: leave the library's zoom as it is */ }
  }
  const onBubble = () => {
    const b = before
    before = null
    if (!b) return
    const ts = timeScale()
    if (!ts) return
    try {
      const spacing = ts.options()?.barSpacing
      if (!(spacing > 0) || spacing === b.spacing) return
      ts.scrollToPosition(b.px / spacing - 0.5, false)
    } catch { /* mid-load */ }
  }
  el.addEventListener('wheel', onCapture, { passive: true, capture: true })
  el.addEventListener('wheel', onBubble, { passive: true })
  return () => {
    el.removeEventListener('wheel', onCapture, { capture: true })
    el.removeEventListener('wheel', onBubble)
  }
}
