/* "Tap a price, alert here" (top-tier audit ROUND-3 #7, lane CH): on the phone and tablet chart shell a finger held
 * still on the PRICE AXIS offers "Set alert at 189.20". Tapping the offer opens the alert sheet with that level filled
 * in; nothing is ever created by the hold itself (the member still presses "Alert above" / "Alert below").
 *
 * Why the axis: on the plot a hold is the crosshair scrub (useTouchScrub.js) and a drag is the pan; on the axis a drag
 * scales the price and a double-tap resets it, but a still hold did nothing. TradingView mobile puts its "+" alert on
 * the same axis.
 *
 * Only the main (price) pane's stretch of the axis answers: a hold beside the volume or an indicator pane is not a
 * price. Off while a drawing tool is armed, and a second finger (a pinch) cancels it.
 *
 * Only the shell asks for it (StockChart passes `enabled` from its `touchScrub` prop: the phone and tablet chart
 * shell). The listener costs nothing until a finger lands on the axis.
 */
import { useEffect } from 'react'
import haptics from '../mobile/haptics'

export const AXIS_HOLD_MS = 500
export const AXIS_HOLD_SLOP_PX = 10

/** The price a container-relative `y` names on the main pane, or null (below the main pane, not a positive number). */
export function axisHoldPrice({ chart, series, y }) {
  if (!series || !Number.isFinite(y) || y < 0) return null
  let paneH = null
  try { paneH = chart?.panes?.()?.[0]?.getHeight?.() ?? null } catch { paneH = null }
  if (Number.isFinite(paneH) && paneH > 0 && y > paneH) return null
  let p = null
  try { p = series.coordinateToPrice(y) } catch { p = null }
  return Number.isFinite(p) && p > 0 ? p : null
}

export default function usePriceAxisAlertHold({
  enabled, chartReady, chartRef, containerRef, seriesRef, activeToolRef, axisWidthOf, onHoldRef,
}) {
  useEffect(() => {
    if (!enabled || !chartReady) return undefined
    const el = containerRef.current
    if (!el) return undefined
    let timer = null
    let start = null
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null } start = null }
    const onDown = (e) => {
      if (!e.pointerType || e.pointerType === 'mouse') return
      if (timer) { cancel(); return }                       // a second finger: a pinch, not a hold
      if (activeToolRef?.current) return
      let aw = 0
      try { aw = Number(axisWidthOf?.()) || 0 } catch { aw = 0 }
      if (aw <= 0) return
      const rect = el.getBoundingClientRect()
      const x = e.clientX - rect.left
      if (x < rect.width - aw - 2) return                   // the plot: its hold is the scrub
      const y = e.clientY - rect.top
      start = { id: e.pointerId, cx: e.clientX, cy: e.clientY, y, axisLeft: rect.right - aw }
      timer = setTimeout(() => {
        timer = null
        const s = start
        start = null
        if (!s || activeToolRef?.current) return
        const price = axisHoldPrice({ chart: chartRef.current, series: seriesRef.current, y: s.y })
        if (price == null) return
        try { haptics.impact() } catch { /* no haptics here */ }
        try { onHoldRef?.current?.({ price, clientY: s.cy, axisLeft: s.axisLeft }) } catch { /* the host's */ }
      }, AXIS_HOLD_MS)
    }
    const onMove = (e) => {
      if (!start || e.pointerId !== start.id) return
      if (Math.abs(e.clientX - start.cx) > AXIS_HOLD_SLOP_PX || Math.abs(e.clientY - start.cy) > AXIS_HOLD_SLOP_PX) cancel()
    }
    const onEnd = (e) => { if (start && e.pointerId === start.id) cancel() }
    el.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    return () => {
      cancel()
      el.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }
  }, [enabled, chartReady, chartRef, containerRef, seriesRef, activeToolRef, axisWidthOf, onHoldRef])
}
