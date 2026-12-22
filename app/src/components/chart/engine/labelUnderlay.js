// app/src/components/chart/engine/labelUnderlay.js
//
// (2026-12-22, coordinator's ruling on Deepvue 768: "658.52" covered the peak it names and eight candles) A PASTED DEEPVUE
// INDICATOR'S LABELS ARE DRAWN UNDER THE CANDLES, as Deepvue draws them. Every other drawing stays on the object layer's
// canvas, which lies over the whole chart.
//
// One painter (`objectCanvas.paintObjects`), handed either everything but these labels (the canvas) or only them (this
// primitive, `zOrder: 'bottom'`, on the series whose price scale places them). The labels of one indicator are ported or
// not as a whole, so where each stands is worked out once, from all of them, in the one pass that draws them.
// The binder attaches it (`binder.syncLabelUnderlays`); the object layer feeds it and takes it off.
import { paintObjects } from './objectCanvas'

/** THE ONE PLACE the two passes are told apart: `[what the canvas draws, what is drawn under the candles or null]`. */
export function splitPortedLabels(state) {
  if (!state || state.portedLabels !== true || !(state.labels || []).length) return [state, null]
  return [{ ...state, labels: [] },
    { ...state, lines: [], boxes: [], fills: [], polylines: [], tables: [], tradeMarkers: [] }]
}

/**
 * @param {()=>void} [onPainted]  after each paint, which is the chart's own: it must not write to the chart
 * @returns {{primitive:object, set:Function, stats:()=>object|null}}
 */
export function createLabelUnderlay(onPainted) {
  let now = null
  let stats = null
  let series = null
  let chart = null
  let requestUpdate = null
  // ⛔ THE CHART PAINTS ON EVERY LIVE TICK, and a tick moves no label: where they stand is worked out again only when the
  // labels, the bars in view, the price scale or the pane's size have changed (measured, 280 labels: 2.4 ms a paint worked out, 1.1 ms held)
  let stands = { state: null, key: '', at: null }
  const once = (ts, width, height) => (work) => {
    const r = ts.getVisibleLogicalRange()
    const key = `${r ? `${r.from}|${r.to}` : ''}|${series.coordinateToPrice(0)}|${series.coordinateToPrice(height)}|${width}x${height}`
    if (stands.state !== now.state || stands.key !== key) stands = { state: now.state, key, at: work() }
    return stands.at
  }
  const draw = (target) => {
    if (!now || !chart || !series) return
    const ts = chart.timeScale()
    target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
      stats = paintObjects(context, now.state, {
        timeToX: (t) => ts.timeToCoordinate(now.adjustTime(t)),
        priceToY: (p) => series.priceToCoordinate(p),
        width, height, band: { top: 0, height }, ownPane: now.ownPane, once: once(ts, width, height),
      })
    })
    if (onPainted) onPainted()
  }
  const views = [{ zOrder: () => 'bottom', renderer: () => ({ draw }) }]
  return {
    primitive: {
      paneViews: () => views,
      attached: (p) => { series = p.series; chart = p.chart; requestUpdate = p.requestUpdate },
      detached: () => { series = null; chart = null; requestUpdate = null },
    },
    /** @param {{state:object, adjustTime:Function, ownPane:boolean}} next */
    set(next) {
      const same = now && next && now.state === next.state && now.adjustTime === next.adjustTime && now.ownPane === next.ownPane
      now = next
      if (!same && requestUpdate) requestUpdate()
    },
    stats: () => stats,
  }
}
