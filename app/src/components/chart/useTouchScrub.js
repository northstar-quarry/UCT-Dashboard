/* The phone chart's touch scrub (Robinhood / TradingView mobile): hold on the chart and the crosshair follows the
 * finger, the price readout follows the crosshair, a light haptic tick marks every bar crossed, and lifting the finger
 * ends it. Plus a double-tap on the plot, which the host turns into "fit the view".
 *
 * The crosshair itself is the chart library's own tracking mode: a still touch of ~240 ms enters it and the crosshair
 * then moves with the finger (lightweight-charts `trackingMode`). This hook only
 *   1. makes lifting the finger END the scrub (`exitMode: OnTouchEnd`; the library default keeps the crosshair up
 *      until the next tap),
 *   2. reports each bar under the finger to the host (`onScrub(payload)`, `onScrub(null)` when the finger lifts), with
 *      the first bar on screen as the base the host can show a change from,
 *   3. fires one haptic tick per bar crossed (components/mobile/haptics: the app's Taptic engine through the native
 *      bridge, else navigator.vibrate, else nothing), at most one per SCRUB_TICK_MIN_MS so a fast sweep across a
 *      dense chart does not buzz continuously,
 *   4. reports a double-tap on the plot (not the price axis, which has its own double-tap reset in StockChart).
 *
 * Off while a drawing tool is armed: drawing keeps its own touch semantics. Two fingers (a pinch) never scrub.
 * Pinch and pan are untouched: a touch that moves before the hold time pans exactly as before.
 *
 * Only a host that asks for it gets it (StockChart's `touchScrub` prop: the phone and tablet chart shell).
 */
import { useEffect } from 'react'
import haptics from '../mobile/haptics'

export const SCRUB_TICK_MIN_MS = 30
export const DOUBLE_TAP_MS = 320
export const DOUBLE_TAP_SLOP_PX = 24
export const TAP_STILL_PX = 10
export const TAP_MAX_MS = 260
// lightweight-charts TrackingModeExitMode.OnTouchEnd (a const enum in its typings: the number is the API)
export const EXIT_ON_TOUCH_END = 0

const timeKey = (t) => (t && typeof t === 'object' ? `${t.year}-${t.month}-${t.day}` : String(t))

/** The value a bar shows: its close, or a line/area point's value. */
export function barClose(d) {
  if (!d) return NaN
  if (Number.isFinite(d.close)) return d.close
  return Number.isFinite(d.value) ? d.value : NaN
}

/** The first bar on screen, the base a scrub's change is measured from (its open, else its value). */
export function firstVisibleBase(chart, series) {
  try {
    const r = chart?.timeScale?.()?.getVisibleLogicalRange?.()
    if (!r || !Number.isFinite(r.from) || !series?.dataByIndex) return null
    const d = series.dataByIndex(Math.max(0, Math.ceil(r.from)), 1 /* MismatchDirection.NearestRight */)
    if (!d) return null
    const v = Number.isFinite(d.open) ? d.open : barClose(d)
    return Number.isFinite(v) ? v : null
  } catch { return null }
}

export default function useTouchScrub({
  enabled, chartReady, chartRef, containerRef, seriesRef, activeToolRef, onScrubRef, onDoubleTapRef, axisWidthOf,
}) {
  useEffect(() => {
    if (!enabled || !chartReady) return undefined
    const chart = chartRef.current
    const el = containerRef.current
    if (!chart || !el) return undefined
    try { chart.applyOptions({ trackingMode: { exitMode: EXIT_ON_TOUCH_END } }) } catch { /* a chart mid-teardown */ }

    const down = new Map()      // touch pointerId -> {x, y, t}
    let scrubbing = false
    let lastKey = null
    let lastTickAt = -Infinity
    let base = null
    let moved = false           // the current touch travelled (a pan, a pinch): not a tap
    let lastTap = null

    const endScrub = () => {
      if (!scrubbing) return
      scrubbing = false
      lastKey = null
      base = null
      try { onScrubRef?.current?.(null) } catch { /* the host's */ }
    }

    const onDown = (e) => {
      if (e.pointerType !== 'touch') return
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() })
      if (down.size > 1) { moved = true; endScrub() }
      else moved = false
    }
    const onMove = (e) => {
      if (e.pointerType !== 'touch') return
      const s = down.get(e.pointerId)
      if (s && (Math.abs(e.clientX - s.x) > TAP_STILL_PX || Math.abs(e.clientY - s.y) > TAP_STILL_PX)) moved = true
    }
    const onUp = (e) => {
      if (e.pointerType !== 'touch') return
      const s = down.get(e.pointerId)
      down.delete(e.pointerId)
      const wasScrub = scrubbing
      if (down.size === 0) endScrub()
      if (e.type !== 'pointerup' || !s || moved || wasScrub || down.size > 0) { lastTap = null; return }
      const now = performance.now()
      if (now - s.t > TAP_MAX_MS) { lastTap = null; return }
      // a tap on the price axis is the axis's own double-tap (StockChart), never the plot's
      let axisW = 0
      try { axisW = Number(axisWidthOf?.()) || 0 } catch { axisW = 0 }
      const rect = el.getBoundingClientRect()
      if (axisW > 0 && e.clientX - rect.left >= rect.width - axisW - 2) { lastTap = null; return }
      if (activeToolRef?.current) { lastTap = null; return }
      const prev = lastTap
      lastTap = { t: now, x: e.clientX, y: e.clientY }
      if (prev && now - prev.t <= DOUBLE_TAP_MS
        && Math.abs(prev.x - e.clientX) <= DOUBLE_TAP_SLOP_PX && Math.abs(prev.y - e.clientY) <= DOUBLE_TAP_SLOP_PX) {
        lastTap = null
        try { onDoubleTapRef?.current?.() } catch { /* the host's */ }
      }
    }

    const onCrosshair = (param) => {
      if (down.size !== 1 || activeToolRef?.current) return
      if (!param || !param.point || param.time == null) return
      const series = seriesRef?.current
      const d = series && param.seriesData ? param.seriesData.get(series) : null
      const close = barClose(d)
      if (!Number.isFinite(close)) return
      if (!scrubbing) {
        scrubbing = true
        base = firstVisibleBase(chart, series)
      }
      const key = timeKey(param.time)
      if (key === lastKey) return
      lastKey = key
      const now = performance.now()
      if (now - lastTickAt >= SCRUB_TICK_MIN_MS) {
        lastTickAt = now
        try { haptics.tap() } catch { /* no haptics here */ }
      }
      try {
        onScrubRef?.current?.({
          time: param.time,
          open: Number.isFinite(d.open) ? d.open : null,
          high: Number.isFinite(d.high) ? d.high : null,
          low: Number.isFinite(d.low) ? d.low : null,
          close,
          base,
        })
      } catch { /* the host's */ }
    }

    el.addEventListener('pointerdown', onDown, true)
    el.addEventListener('pointermove', onMove, true)
    el.addEventListener('pointerup', onUp, true)
    el.addEventListener('pointercancel', onUp, true)
    chart.subscribeCrosshairMove(onCrosshair)
    return () => {
      el.removeEventListener('pointerdown', onDown, true)
      el.removeEventListener('pointermove', onMove, true)
      el.removeEventListener('pointerup', onUp, true)
      el.removeEventListener('pointercancel', onUp, true)
      try { chart.unsubscribeCrosshairMove(onCrosshair) } catch { /* chart gone */ }
      endScrub()
    }
  }, [enabled, chartReady, chartRef, containerRef, seriesRef, activeToolRef, onScrubRef, onDoubleTapRef, axisWidthOf])
}
