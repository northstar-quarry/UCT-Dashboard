// app/src/components/chart/chartIq/chartIqFrame.js — when Chart IQ may move the chart's view.
//
// ⭐ (2026-12-31, the chart-speed sprint, lane 5 "Every chart screen"; JAB1230) A STOCK OPENED WITH CHART IQ ON KEEPS THE VIEW IT WAS PAINTED WITH.
// Chart IQ set the view of every stock it answered for: the picture was up, and 0.1 to 2 s later, when the answer came, the chart moved under the
// member's eyes (25 of 67 trades opened in the Journal, and the same on the ticker popup and the research page). Where its answer held few days it
// even narrowed the chart: 829 days loaded, 12 shown; and the next stock was then opened that narrow.
//
//   THE FRAME IS THE ANSWER TO A PRESS ON CHART IQ'S OWN BUTTON (`askChartIqFrame`), for the stock it was pressed on, once: the pattern it has just
//     found is brought into view when it began left of it. Counted from the chart's own newest candle, never fewer candles than the view held, and
//     not at all when the chart shows it already, the member moved the view since the press, the answer ends on another day than the chart, or it
//     comes later than ASK_LIVES_MS after the press (one that failed, and was asked again by itself, moves nothing).
//   A VIEW CHART IQ SET IS THAT STOCK'S ALONE (`carriedView`): the next one opens as wide as the member's own view was before it, and from then on
//     the frame is forgotten (`leaveView`): a zoom by hand to just that width is the member's.
//
// ON for everyone. '0' in `uct.chartIq.frameOnPress` brings the old behaviour back in this browser, the server's chart speed kill for all.
import { useEffect, useRef } from 'react'
import { chartSpeedKilled } from '../../../lib/chartSpeed'
import { newestRealLogicalIndex } from '../newestSeriesBar'
import { VIEW_PAD_BARS } from './chartIqPlan'

export const CHART_IQ_FRAME_KEY = 'uct.chartIq.frameOnPress'
let _on = null
export function chartIqFrameOnPress() {
  if (chartSpeedKilled()) return false
  if (_on === null) { try { _on = globalThis.localStorage?.getItem(CHART_IQ_FRAME_KEY) !== '0' } catch { _on = true /* (storage refused) */ } }
  return _on
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setChartIqFrameOnPressForTests(v) { _on = v === null || v === undefined ? null : !!v }

const RIGHT_PAD = 3
export const ASK_LIVES_MS = 90_000   // how long after its press an answer may still move the chart
const upper = (s) => String(s || '').toUpperCase()
const spanOf = (r) => r.to - r.from
const pxOf = (chart) => { try { const w = chart.timeScale().width?.(); return w > 0 ? w : null } catch { return null } }

/** The first frame (plan.viewBars sessions, plus a few empty bars on the right). Pure over the time scale's logical range API. */
export function frameRange(n, viewBars, rightPad = RIGHT_PAD) {
  if (!(n > 0)) return null
  const bars = Math.max(1, Math.min(n, viewBars || n))
  return { from: n - bars - 0.5, to: n - 1 + rightPad }
}

/** What the chart shows: { from, to, last: its newest candle's place, lastT: that candle's day }, or null while it cannot say. */
function viewOf(chart, series) {
  try {
    const r = chart.timeScale().getVisibleLogicalRange()
    const last = newestRealLogicalIndex(chart, series)
    return r && last != null ? { from: r.from, to: r.to, last, lastT: series.dataByIndex(Number.MAX_SAFE_INTEGER, -1).time } : null
  } catch { return null }
}

/** The view a press asks for: `want` sessions up to the chart's newest candle, or null when the view holds them (all but the empty days before the
 *  pattern). Never narrower than the view. Pure. */
export function pressFrame(view, want) {
  if (!view || !(view.last >= 0) || !(want > 0)) return null
  const bars = Math.min(want, view.last + 1)
  if (view.to >= view.last && view.last - view.from + 1 >= bars - VIEW_PAD_BARS) return null
  const to = Math.max(view.to, view.last + RIGHT_PAD)
  return { from: Math.min(view.last + 0.5 - bars, to - spanOf(view)), to }
}

const asked = new WeakMap()    // chart -> { sym, view, at }: its button was pressed on (then), and Chart IQ has not answered yet
const framed = new WeakMap()   // chart -> { span, px, was }: the view Chart IQ set, how wide the plot was, and the member's span before it

/** Chart IQ's button was pressed on this chart: on for `sym`, or off (null). */
export function askChartIqFrame(chart, series, sym) {
  if (!chart) return
  if (sym && chartIqFrameOnPress()) asked.set(chart, { sym: upper(sym), view: viewOf(chart, series), at: Date.now() })
  else asked.delete(chart)
}

/** The view `r` as the next stock takes it over: the member's own span where Chart IQ set this one. (The axis or the window may have changed since:
 *  a chart keeps its candles' width then, so both spans grow or shrink with the plot. A zoom is the member's, and stays.) */
export function carriedView(chart, r) {
  const f = r && chart ? framed.get(chart) : null
  if (!f) return r
  const px = pxOf(chart), k = px && f.px ? px / f.px : 1
  return Math.abs(spanOf(r) - f.span * k) <= 0.05 + f.span * k * 0.003 ? { ...r, from: r.to - f.was * k } : r
}

/** carriedView, as the chart goes over to another stock or timeframe: the frame was the last one's, and is forgotten. */
export function leaveView(chart, r) { const v = carriedView(chart, r); if (chart) framed.delete(chart); return v }

const moved = (a, b) => !!a && (Math.abs(spanOf(a) - spanOf(b)) > 0.5 || Math.abs((a.to - a.last) - (b.to - b.last)) > 0.5)

export function useChartIqFrame(chart, series, plan) {
  const done = useRef(null)
  const key = plan ? `${plan.lastT}|${plan.n}|${plan.viewBars}` : null
  useEffect(() => {
    if (!chart || !plan) return
    try {
      const ts = chart.timeScale()
      if (!chartIqFrameOnPress()) {
        // as before 2026-12-31: every stock it answers for, once a payload
        const r = done.current === key ? null : frameRange(plan.n, plan.viewBars)
        if (r && typeof ts.setVisibleLogicalRange === 'function') { ts.setVisibleLogicalRange(r); done.current = key }
        return
      }
      const ask = asked.get(chart)
      if (!ask) return
      if (ask.sym !== upper(plan.source?.ticker) || Date.now() - ask.at > ASK_LIVES_MS) { asked.delete(chart); return }   // another stock was opened since the press, or it is long ago
      const view = viewOf(chart, series)
      if (!view || view.lastT !== plan.lastT) return   // (its candles are still coming: the plan is drawn again with them)
      asked.delete(chart)
      const r = moved(ask.view, view) ? null : pressFrame(view, plan.viewBars)
      if (!r) return
      const was = spanOf(carriedView(chart, view))
      ts.setVisibleLogicalRange(r)
      framed.set(chart, { span: spanOf(r), px: pxOf(chart), was })
    } catch { /* a chart that cannot frame keeps its own */ }
  }, [chart, series, plan, key])
}
