import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeAll } from '../../utils/chartBus'

/**
 * The chart bus's indicator listener, LOADED WHEN IT IS FIRST NEEDED (2026-12-21, phone speed pass).
 *
 * `hooks/useChartIndicatorBus` turns a spoken "add ATR" into a chart-settings write, and to do that it
 * imports the indicator catalog and both registries. Mounted directly in `GlobalVoiceLayer` (as it was),
 * that import rode the voice chunk onto EVERY page of every paid member: measured on production, cold,
 * phone profile, the voice layer's own code was 13 KB and the chart engine behind this one hook was
 * 746 KB of 759 KB compressed (2.7 MB of JavaScript to parse) on Today, Journal, Community, Settings...
 * more than twice the entry bundle, for an event that fires only when a member asks Compass by voice to
 * add an indicator.
 *
 * So this gate is all that is mounted. It listens to the bus with nothing but `chartBus.js` (already in
 * the entry chunk), and on the FIRST add-indicator event it loads the real listener and hands it every
 * event that arrived while the code was loading. Nothing is dropped: the events are replayed, in order,
 * through the same listener that would have heard them.
 *
 * A load that fails (offline, or a build replaced under this page) never reaches an error boundary: the
 * asks collected for it are let go, and the next ask tries the load again. That is why this is a plain
 * `import()` held in state and not `React.lazy`, whose rejection would throw through the voice layer.
 *
 * ⛔ Do not import `hooks/useChartIndicatorBus`, `utils/chartBusIndicators` or anything under
 * `components/chart` from this file: that is the edge this file exists to remove
 * (`utils/chartBus.test.jsx` holds it).
 */
// Through its door (chartIndicatorBusDoor.js), so the listener's preload list stays out of the voice layer's chunk.
const loadListener = () => import('./chartIndicatorBusDoor').then((m) => m.open())

export default function ChartIndicatorBusGate({ load = loadListener }) {
  const [Listener, setListener] = useState(null)
  const queueRef = useRef([])
  const loadingRef = useRef(false)
  const handedOverRef = useRef(false)
  const loadRef = useRef(load)
  useEffect(() => { loadRef.current = load })

  useEffect(() => {
    let alive = true
    const off = subscribeAll({
      onIndicator: (detail) => {
        // once the real listener is mounted it hears the bus itself
        if (handedOverRef.current) return
        queueRef.current.push(detail)
        if (loadingRef.current) return
        loadingRef.current = true
        Promise.resolve().then(() => loadRef.current()).then(
          (mod) => { if (alive) setListener(() => mod.default) },
          () => { loadingRef.current = false; queueRef.current = [] },
        )
      },
    })
    return () => { alive = false; off() }
  }, [])

  // Called by the real listener AFTER it has subscribed: from here on this gate stays silent.
  const takeQueued = useCallback(() => {
    handedOverRef.current = true
    const queued = queueRef.current
    queueRef.current = []
    return queued
  }, [])

  return Listener ? <Listener takeQueued={takeQueued} /> : null
}
