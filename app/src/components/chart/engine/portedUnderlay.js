// app/src/components/chart/engine/portedUnderlay.js
//
// (2026-12-22, read off Deepvue's own charts) A PASTED DEEPVUE INDICATOR'S LINES, BOXES AND LABELS ARE DRAWN UNDER THE
// CANDLES, as Deepvue draws them: 768's label covered the peak it names, 413's vertical line and 24's box pass behind the
// candles there, and 768's and 76's labels lie over the lines. Bottom to top: boxes, lines, labels, candles. Every other
// script's drawings stay on the object layer's canvas, which lies over the whole chart; so do a port's tables, trade
// markers and polylines (the part of a shifted output past the newest bar: no picture shows one, and no candle is there).
//
// One painter (`objectCanvas.paintObjects`), which already draws boxes, then lines, then labels, handed either what stays
// on the canvas or what goes under (this primitive, `zOrder: 'bottom'`, on the series whose price scale places them). An
// indicator is ported or not as a whole, so where its labels stand is worked out once, from all of them, in the one pass
// that draws them. The binder attaches it (`binder.syncPortedUnderlays`); the object layer feeds it and takes it off.
import { paintObjects } from './objectCanvas'

// a fill lies between two lines of the same paint, so it goes where they go
const UNDER = ['boxes', 'lines', 'fills', 'labels']
const none = (keys) => Object.fromEntries(keys.map((k) => [k, []]))

/** Is there anything in `state` to draw under the candles? */
export const drawsUnder = (state) => UNDER.some((k) => (state[k] || []).length > 0)

/** THE ONE PLACE the two passes are told apart: `[what the canvas draws, what is drawn under the candles or null]`. */
export function splitPorted(state) {
  if (!state || state.ported !== true || !drawsUnder(state)) return [state, null]
  return [{ ...state, ...none(UNDER) }, { ...state, ...none(['polylines', 'tables', 'tradeMarkers']) }]
}

/**
 * @param {()=>void} [onPainted]  after each paint, which is the chart's own: it must not write to the chart
 * @returns {{primitive:object, set:Function, stats:()=>object|null}}
 */
export function createPortedUnderlay(onPainted) {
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
