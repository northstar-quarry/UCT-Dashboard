// ── SMOOTH ZOOM & SCROLL (owner 2026-12-29) ────────────────────────────────────────────────────────────────────────
// An opt-in movement feel, after the "smooth chart animations" TradingView shipped in its charting library v34
// (2026-12-22): the wheel zoom is eased, the chart coasts a little after a drag, and the auto price scale glides to its
// new fit instead of jumping. OFF unless the member turns it on (Chart Settings → Canvas → Margins → Zoom & scroll), and
// with it off and the zoom strength at 100% nothing in this file touches the chart: the library handles its own wheel.
//
// The constants are measured from TradingView's public v34.0.1 demo, sampled every frame:
//   wheel   10% of the bar width per notch (lightweight-charts' own step), approached exponentially, tau ~42 ms
//   drag    travels ~43 px per px/ms of release speed, tau ~75 ms; nothing when the pointer rested before the release
//   price   the same ~42 ms approach, only while the member is moving the chart (a programmatic jump stays a jump)
//
// ⛔ WHO OWNS THE WHEEL is read from the library's own options, never from a second flag: `navInteractionFor` turns
// `handleScale.mouseWheel` off when this module should zoom, and every temporary lock (measure, trend drag, frozen
// exhibit) turns ALL of handleScale off. So "mouseWheel off, pinch on" is ours and anything else is not.
//
// ⛔ EVERY STEP IS RELATIVE TO WHAT THE CHART SHOWS NOW. A live bar, a sync, a symbol switch or a preset can move the
// view between two frames; a bar width that is not the one we last set means somebody else framed the chart, and the
// glide ends there rather than pulling the view back.

import { libraryChart, barSpacingOf, inPane, panScrollOn } from './dragStartFollow'

export const ZOOM_TAU_MS = 42
export const COAST_TAU_MS = 75
export const COAST_PX_PER_SPEED = 43      // px travelled per px/ms of release speed, at glide 100%
export const COAST_MAX_SPEED = 5          // px/ms
const COAST_REST_MS = 50                  // the pointer rested this long before the release: no coast
const COAST_SAMPLE_MS = 100
const COAST_MIN_PX = 2
const MOTION_HOLD_MS = 150                // the price scale eases for this long after the last movement
const UNANSWERED_MAX = 5                  // redraws a pending ease may go unasked before it is dropped
const MAX_FRAME_MS = 50                   // a stalled frame continues the glide, it does not skip it

const clock = () => performance.now()
const approach = (dt, tau) => 1 - Math.exp(-dt / tau)

/** The share of one wheel notch, -1..1 (+ = zoom in): lightweight-charts' own reading of a wheel event. */
export function wheelNotch(e, win = typeof window !== 'undefined' ? window : null) {
  let k = 1
  if (e.deltaMode === 2) k = 120
  else if (e.deltaMode === 1) k = 32
  else {
    // Chromium on Windows scales wheel deltas with the display; the library corrects for it, so this must too
    const ua = win?.navigator?.userAgentData
    if (ua?.platform === 'Windows' && ua.brands?.some((b) => b.brand.includes('Chromium'))) k = 1 / (win.devicePixelRatio || 1)
  }
  const d = -(k * e.deltaY) / 100
  return Math.sign(d) * Math.min(1, Math.abs(d))
}

/** The bar-width factor of `notch` at a zoom strength in percent (100 = the library's 10% a notch). */
export function zoomFactor(notch, strength = 100) {
  return Math.pow(1 + 0.1 * notch, strength / 100)
}

/** Release speed (px/ms) of a drag from its pointer samples [{ t, x }], or 0 when the pointer rested. */
export function releaseSpeed(samples, now) {
  const last = samples[samples.length - 1]
  if (!last || now - last.t > COAST_REST_MS) return 0
  const first = samples.find((s) => now - s.t <= COAST_SAMPLE_MS)
  if (!first || last.t - first.t < 8) return 0
  const v = (last.x - first.x) / (last.t - first.t)
  return Math.max(-COAST_MAX_SPEED, Math.min(COAST_MAX_SPEED, v))
}

/**
 * Eases one series' autoscale range. `step` sits last in the series' `autoscaleInfoProvider`: idle, it hands the
 * library's own answer straight back (the same object); while the member is moving the chart it glides toward it.
 */
export function createRangeEase({ now = clock, tau = ZOOM_TAU_MS } = {}) {
  let cur = null
  let target = null
  let last = 0
  let until = 0
  let key = null
  let unanswered = 0
  const same = (a, b) => !!a && !!b && a.minValue === b.minValue && a.maxValue === b.maxValue
  return {
    /** The member moved the chart: a fit that changes from here until the hold runs out is eased. */
    motion() { until = now() + MOTION_HOLD_MS },
    /** Drop the glide: the next fit lands at once. */
    snap() { cur = null; target = null; until = 0; unanswered = 0 },
    pending: () => !!cur && !same(cur, target),
    /** A changed fit may still arrive (the library asks for it at its next draw). */
    holding: () => now() < until,
    /** A redraw was asked for. A series that was hidden or removed mid-glide never answers: drop its glide, or the
     *  chart would be redrawn every frame for good. */
    asked() { if (cur && !same(cur, target) && ++unanswered > UNANSWERED_MAX) this.snap() },
    step(info, k = null) {
      unanswered = 0
      const r = info && info.priceRange
      if (k !== key) { key = k; cur = null; until = 0 }          // another symbol / timeframe: never glide between them
      if (!r || !Number.isFinite(r.minValue) || !Number.isFinite(r.maxValue)) { cur = null; target = null; return info }
      const t = now()
      const gliding = !!cur && !same(cur, target)
      const next = { minValue: r.minValue, maxValue: r.maxValue }
      if (!cur || (!gliding && t >= until)) { cur = next; target = next; last = t; return info }
      target = next
      if (gliding) {
        const f = approach(Math.min(MAX_FRAME_MS, t - last), tau)
        cur = {
          minValue: cur.minValue + (target.minValue - cur.minValue) * f,
          maxValue: cur.maxValue + (target.maxValue - cur.maxValue) * f,
        }
      }
      last = t
      const eps = Math.abs(target.maxValue - target.minValue) * 0.0008
      if (Math.abs(cur.minValue - target.minValue) <= eps && Math.abs(cur.maxValue - target.maxValue) <= eps) {
        cur = target
        return info
      }
      return { ...info, priceRange: { ...cur } }
    },
  }
}

/**
 * Attach to a chart (a library chart or its render-window facade).
 *   getOptions() → { smooth, zoomStrength, glide, anchor }   read at every event, so a setting applies at once
 *     anchor: 'newest'  the newest candle's centre keeps its pixel distance from the price scale (wheelZoomKeepsNewest)
 *             'edge'    the same, from the candle's edge (rightGapLock, the Margin arrows style)
 *             'cursor'  the bar under the pointer stays put (a fixed historical frame)
 *   eases        the range eases to drive (createRangeEase)
 *   onSettle()   the glide ended (or the member caught it): the view is final, capture it
 */
export function attachSmoothNav(chart, {
  getOptions, eases = [], onSettle = () => {},
  win = typeof window !== 'undefined' ? window : null, now = clock,
} = {}) {
  const lib = libraryChart(chart)
  let el = null
  try { el = lib.chartElement() } catch { el = null }
  const idle = { cancel() {}, motion() {}, detach() {} }
  if (!lib || !el || !win) return idle

  let raf = 0
  let lastT = 0
  let zoom = null     // { target, set, x }          target / last-set bar width, pointer x
  let coast = null    // { left, set, spacing }      px still to travel, last-set scroll position, bar width
  let press = null    // { x, y, samples, pan }
  let moved = false   // something else moved the chart since the last frame (a drag, a synced view)

  const ts = () => lib.timeScale()
  const opts = () => getOptions() || {}
  const motion = () => { if (opts().smooth) for (const e of eases) e.motion() }   // Classic with a zoom strength never glides
  const easing = () => eases.some((e) => e.pending())
  // ⛔ Not `easing()` alone: the library fits at its NEXT draw, which can come after this frame, so a glide is not known yet
  // when the movement that causes it is. Stopping there left the scale part-way (review of #6809).
  const awake = () => eases.some((e) => e.pending() || e.holding())
  const schedule = () => { if (!raf) raf = win.requestAnimationFrame(tick) }

  /** Put the bar width at `spacing`, holding the anchor. False when the chart cannot answer. */
  function applySpacing(spacing) {
    const t = ts()
    const r = t.getVisibleLogicalRange()
    const w = t.width()
    const pos = t.scrollPosition()
    const cur = barSpacingOf(t)
    if (!r || !(w > 0) || !(cur > 0) || !Number.isFinite(pos)) return false
    const anchor = opts().anchor
    let shift = 0
    if (anchor === 'cursor') {
      const fromRight = w - zoom.x
      shift = fromRight / spacing - fromRight / cur
    } else if (pos >= 0) {
      const half = anchor === 'edge' ? 0 : 0.5
      shift = (pos + half) * (cur / spacing) - half - pos
    }                                                              // scrolled back: the right edge holds, as the library does
    const to = r.to + shift
    t.setVisibleLogicalRange({ from: to - w / spacing + 1, to })   // the library's own width: w / spacing = to - from + 1
    return true
  }

  function stepZoom(dt) {
    const cur = barSpacingOf(ts())
    if (!(cur > 0) || (zoom.set != null && Math.abs(cur / zoom.set - 1) > 1e-4)) { zoom = null; return }   // reframed by another hand
    let next = opts().smooth ? cur + (zoom.target - cur) * approach(dt, ZOOM_TAU_MS) : zoom.target
    const done = Math.abs(next / zoom.target - 1) < 0.0015
    if (done) next = zoom.target
    if (!applySpacing(next)) { zoom = null; return }
    motion()
    zoom.set = next
    if (done) { zoom = null; onSettle() }
  }

  function stepCoast(dt) {
    const t = ts()
    const pos = t.scrollPosition()
    const spacing = barSpacingOf(t)
    if (!Number.isFinite(pos) || !(spacing > 0) || Math.abs(spacing / coast.spacing - 1) > 1e-4) { coast = null; return }
    // held at the end of the history (or a new bar landed): the glide is over, the view is the member's
    if (coast.set != null && Math.abs(pos - coast.set) > 1e-3) { coast = null; onSettle(); return }
    const px = Math.abs(coast.left) < 0.5 ? coast.left : coast.left * approach(dt, COAST_TAU_MS)
    coast.left -= px
    coast.set = pos - px / spacing
    t.scrollToPosition(coast.set, false)
    motion()
    if (coast.left === 0) { coast = null; onSettle() }
  }

  function tick() {
    raf = 0
    const t = now()
    const dt = Math.max(4, Math.min(MAX_FRAME_MS, t - lastT))
    lastT = t
    try {
      if (zoom) stepZoom(dt)
      else if (coast) stepCoast(dt)
      else if (easing() && !moved) {
        // The time view rests while the price scale is still gliding: ask for a fresh fit without moving anything. Not in
        // a frame something else moved (its own redraw refits, and a second position would override it).
        const pos = ts().scrollPosition()
        if (Number.isFinite(pos)) { ts().scrollToPosition(pos, false); for (const e of eases) e.asked() }
      }
    } catch { zoom = null; coast = null }
    moved = false
    if (zoom || coast || awake() || press?.pan) schedule()
  }

  function stop({ settle }) {
    const was = !!(zoom || coast)
    zoom = null
    coast = null
    if (was && settle) onSettle()
  }

  const onWheel = (e) => {
    if (!e.deltaY) { if (opts().smooth) { motion(); moved = true; schedule() } return }
    let hs
    try { hs = lib.options().handleScale } catch { return }
    if (!hs || hs.mouseWheel !== false || !hs.pinch) return          // the library's wheel, or a locked chart
    if (e.cancelable) e.preventDefault()
    let cur, lo, hi
    try {
      const t = ts()
      cur = barSpacingOf(t)
      const o = t.options()
      lo = o.minBarSpacing > 0 ? o.minBarSpacing : 0.01
      hi = o.maxBarSpacing > 0 ? o.maxBarSpacing : t.width() * 0.5
    } catch { return }
    if (!(cur > 0)) return
    coast = null
    const o = opts()
    const x = Math.max(1, Math.min(ts().width(), e.clientX - el.getBoundingClientRect().left))
    const fresh = !zoom
    const target = Math.max(lo, Math.min(hi, (zoom ? zoom.target : cur) * zoomFactor(wheelNotch(e, win), o.zoomStrength)))
    zoom = { target, set: zoom ? zoom.set : null, x }
    // the first notch answers in the very next paint; the rest of the glide is one step a frame
    if (fresh && !raf) { lastT = now(); try { stepZoom(16) } catch { zoom = null } }
    if (zoom || awake()) schedule()
  }

  const onDown = (e) => {
    stop({ settle: true })                                           // a press catches a moving chart where it is
    press = null
    let hit = false
    try { hit = inPane(lib, el, e.clientX, e.clientY) } catch { hit = false }
    if (!hit) { for (const x of eases) x.snap(); return }            // an axis: its drag reads the scale as drawn
    if (e.button !== 0 || !opts().smooth) return
    if (e.target?.tagName !== 'CANVAS') return                       // a drawing or a control over the chart
    press = { x: e.clientX, y: e.clientY, samples: [{ t: now(), x: e.clientX }], pan: false }
  }
  const onMove = (e) => {
    if (!press) return
    if ((e.buttons & 1) === 0 || !panScrollOn(lib)) { press = null; return }
    if (!press.pan && Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) < 5) return
    press.pan = true
    const t = now()
    press.samples.push({ t, x: e.clientX })
    while (press.samples.length > 2 && t - press.samples[0].t > COAST_SAMPLE_MS) press.samples.shift()
    moved = true
    motion()
    schedule()
  }
  const onUp = () => {
    const p = press
    press = null
    if (!p || !p.pan || !panScrollOn(lib)) return
    const o = opts()
    const left = releaseSpeed(p.samples, now()) * COAST_PX_PER_SPEED * ((o.glide ?? 100) / 100)
    if (!o.smooth || Math.abs(left) < COAST_MIN_PX) return
    let spacing = null
    try { spacing = barSpacingOf(ts()) } catch { return }
    if (!(spacing > 0)) return
    zoom = null
    coast = { left, set: null, spacing }
    lastT = now()
    schedule()
  }
  /** Something else is moving this chart for the member (a synced chart): its price scale glides too. */
  const follow = () => { if (opts().smooth) { moved = true; motion(); schedule() } }

  el.addEventListener('wheel', onWheel, { passive: false })
  el.addEventListener('mousedown', onDown, true)
  el.addEventListener('touchmove', follow, { capture: true, passive: true })
  win.addEventListener('mousemove', onMove, true)
  win.addEventListener('mouseup', onUp, true)
  const cancel = () => { stop({ settle: false }); press = null; for (const e of eases) e.snap() }
  return {
    cancel,
    motion: follow,
    detach() {
      cancel()
      if (raf) win.cancelAnimationFrame(raf)
      raf = 0
      el.removeEventListener('wheel', onWheel, { passive: false })
      el.removeEventListener('mousedown', onDown, true)
      el.removeEventListener('touchmove', follow, { capture: true })
      win.removeEventListener('mousemove', onMove, true)
      win.removeEventListener('mouseup', onUp, true)
    },
  }
}
