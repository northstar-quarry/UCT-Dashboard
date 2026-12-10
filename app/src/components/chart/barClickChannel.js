// app/src/components/chart/barClickChannel.js
//
// ⭐ (2026-12-09) A CLICKED BAR, FOR A READER BESIDE THE CHART: the dock's "Why did it fire?" / "Inspect a bar"
// (`builder/studio/DockInsight.jsx`) picks the bar the member clicks on the chart.
//
// The chart's click subscription stays private to `StockChart.jsx`. It owns ONE channel per chart and hands readers
// a subscribe function on `engineChart` (`onBarClick`): a getter-style closure built HERE, at module level, so the
// memoised `engineChart` keeps its identity and its dependency list (`engineChart.test.js`).
//
// ⛔ CLICK ONLY, NEVER THE CROSSHAIR: nothing moves on hover. ⛔ NOTHING IS SET IN REACT STATE BY THE CHART: with no
// reader listening (no inspector open) a click is one `size === 0` check and the chart is exactly what it was.
import { chartAdjustTime } from './barTime'

/** One chart's channel: who is listening, and the click handed to them. */
export function createBarClickChannel() {
  const listeners = new Set()
  return {
    size: () => listeners.size,
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {}
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    emit(evt) {
      for (const fn of [...listeners]) { try { fn(evt) } catch { /* a reader's own failure is not the chart's */ } }
    },
  }
}

/** `engineChart.onBarClick`: `(fn) => unsubscribe`, read through the ref at call time. */
export function barClickSubscriber(channelRef) {
  return (fn) => (channelRef.current ? channelRef.current.subscribe(fn) : () => {})
}

const dayOfObject = (t) => (t && typeof t === 'object' && Number.isInteger(t.year) && Number.isInteger(t.month) && Number.isInteger(t.day)
  ? `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}` : null)

/**
 * The index in `bars` (the chart's bars, oldest first, `{t}`) of the bar drawn at chart time `time` (the library's
 * click `param.time`), or -1. A click with no bar under it (the blank space past the newest candle) is -1.
 */
export function barIndexOfChartTime(bars, time) {
  if (!Array.isArray(bars) || !bars.length || time === null || time === undefined) return -1
  const day = dayOfObject(time)
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    const b = bars[i]
    if (!b) continue
    if (day !== null) { if (String(b.t).slice(0, 10) === day) return i; continue }
    if (chartAdjustTime(b.t) === time) return i
  }
  return -1
}
