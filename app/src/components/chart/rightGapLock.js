// ── RIGHT GAP PIXEL LOCK (owner 12-03, the TC2000 "Margin arrows" movement style) ──────────────────────────────────
//
// The owner, on the bottom arrow it replaces: when you zoomed out with the wheel, "the current candle would move to the
// right and get squished up against the price scale". lightweight-charts keeps the right gap constant in BARS through a
// zoom (`rightBarStaysOnScroll`), so as bars shrink the newest candle slides into the scale. In the arrows style the gap
// is kept constant in PIXELS instead: after a member's zoom, the time scale is scrolled so the newest candle sits the
// same distance from the price scale as before.
//
// ⛔ ONLY A MEMBER'S ZOOM ON THIS CHART. A symbol / timeframe switch or a reset view also changes the bar spacing; the
// host arms the lock only from the chart's own wheel / pinch / time-axis gestures, and an unarmed spacing change just
// re-reads the gap. A pan (same spacing) re-reads the gap too, so dragging left and right sets the new distance.
// A chart scrolled back into history (the newest candle off screen) is left alone.

/** A fresh lock state. */
export const newGapLock = () => ({ spacing: null, gapPx: null })

/**
 * One visible-range change. Returns the scroll position to apply (`timeScale().scrollToPosition`), or null.
 * `armed` = a member's zoom gesture on this chart is in progress.
 */
export function gapLockStep(state, spacing, scrollPos, armed) {
  if (!(spacing > 0) || !Number.isFinite(scrollPos)) return null
  if (state.spacing == null || !armed || spacing === state.spacing || !(state.gapPx >= 0)) {
    state.spacing = spacing
    state.gapPx = scrollPos * spacing
    return null
  }
  // a member's zoom with the newest candle on screen: keep its pixel distance from the price scale
  state.spacing = spacing
  const target = state.gapPx / spacing
  return Math.abs(target - scrollPos) > 0.01 ? target : null
}
