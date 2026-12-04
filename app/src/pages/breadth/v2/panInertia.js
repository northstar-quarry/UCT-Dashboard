/**
 * ⭐ PAN INERTIA (owner 2026-12-04: "click on the chart and just drag it … move extremely smoothly").
 * ECharts' inside zoom pans while the button is down and stops dead on release. A professional chart
 * keeps gliding: the release velocity carries on and decays. Pure math here; the chart wiring lives in
 * BreadthChartsV2's `onChartReady`.
 */

/** Only the last ~90 ms of movement decide the throw — an old fast stroke followed by a pause is no throw. */
export const SAMPLE_WINDOW_MS = 90
/** Below this release speed (px/ms) the chart simply stops where it was let go. */
export const MIN_THROW = 0.25
/** Fraction of speed kept per 16 ms frame. */
export const FRICTION = 0.92
/** The glide ends once it is slower than this (px/ms). */
export const STOP_SPEED = 0.02
/** A throw never moves faster than this (px/ms) — a flick should not fling the reader to 1998. */
export const MAX_SPEED = 6

/** Release velocity (px/ms, + = pointer moved right) from `[{x, t}]` samples; 0 when there was no throw. */
export function releaseVelocity(samples, now) {
  const recent = (samples ?? []).filter(s => now - s.t <= SAMPLE_WINDOW_MS)
  if (recent.length < 2) return 0
  const a = recent[0]
  const b = recent[recent.length - 1]
  const dt = b.t - a.t
  if (dt <= 0) return 0
  // the pointer stood still before letting go → no throw
  if (now - b.t > 40) return 0
  const v = (b.x - a.x) / dt
  if (Math.abs(v) < MIN_THROW) return 0
  return Math.max(-MAX_SPEED, Math.min(MAX_SPEED, v))
}

/**
 * One frame of glide. `zoom` is {start, end} in percent; `pxPerPct` converts the pointer's pixels into
 * percent of the loaded history. Moving the pointer RIGHT drags the chart right = earlier dates, so the
 * window moves left. Returns the next {zoom, v, done}; the window keeps its width and stops at either edge.
 */
export function inertiaStep({ zoom, v, pxPerPct }, dt) {
  const span = zoom.end - zoom.start
  const shift = -(v * dt) / pxPerPct
  let start = zoom.start + shift
  let end = zoom.end + shift
  let hitEdge = false
  if (start < 0) { start = 0; end = span; hitEdge = true }
  if (end > 100) { end = 100; start = 100 - span; hitEdge = true }
  const nextV = v * FRICTION ** (dt / 16)
  return { zoom: { start, end }, v: nextV, done: hitEdge || Math.abs(nextV) < STOP_SPEED }
}

/**
 * ⭐ SMOOTH WHEEL ZOOM (owner 2026-12-04). ECharts' own wheel zoom jumps a fixed step per notch. Here a notch moves a
 * TARGET window and the view eases to it every frame, anchored at the cursor (the date under the pointer stays under
 * the pointer). A horizontal wheel / trackpad swipe pans.
 */
/** Zoom speed: the span scales by e^(deltaY × this). One 100px notch ≈ 16%. */
export const WHEEL_ZOOM = 0.0018
/** Fraction of the remaining distance closed per 16 ms frame. */
export const WHEEL_EASE = 0.28

/** The next target window for one wheel event. `anchor` is the cursor's 0..1 across the plot. */
export function wheelTarget(zoom, { deltaY = 0, deltaX = 0, anchor = 0.5, pxPerPct = 1, minSpan = 0.5 }) {
  let { start, end } = zoom
  const span = end - start
  if (Math.abs(deltaX) > Math.abs(deltaY)) {
    // pan: a swipe right moves the view later in time
    const shift = deltaX / pxPerPct
    start += shift; end += shift
  } else {
    const nextSpan = Math.max(minSpan, Math.min(100, span * Math.exp(deltaY * WHEEL_ZOOM)))
    const at = start + span * Math.max(0, Math.min(1, anchor))
    start = at - (at - start) * (nextSpan / span)
    end = start + nextSpan
  }
  const w = end - start
  if (start < 0) { start = 0; end = w }
  if (end > 100) { end = 100; start = Math.max(0, 100 - w) }
  return { start, end }
}

/** One eased frame from `cur` toward `target`; `done` once it is within a hair. */
export function easeZoom(cur, target, dt) {
  const k = 1 - (1 - WHEEL_EASE) ** (dt / 16)
  const start = cur.start + (target.start - cur.start) * k
  const end = cur.end + (target.end - cur.end) * k
  const done = Math.abs(target.start - start) < 0.005 && Math.abs(target.end - end) < 0.005
  return { zoom: done ? { ...target } : { start, end }, done }
}
