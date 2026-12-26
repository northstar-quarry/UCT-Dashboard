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
//
// ⭐⭐ ENGINE 152 — SO ARE A PINE SCRIPT'S ON THE PRICE CHART (`state.behind`; TradingView, `hist-check-504`, `-506`): `overlay = true` puts all a script
// draws behind the candles unless it says `behind_chart = false` (`-505`). They stand over the script's own plots, so they hang on a series of the
// script's, painted in its turn (`zOrder: 'normal'`; `binder.syncPortedUnderlays`), and not under the whole pane, where the grid would cross them.
import { paintObjects } from './objectCanvas'

// a fill lies between two lines of the same paint, so it goes where they go
const UNDER = ['boxes', 'lines', 'fills', 'labels']
const PINE_UNDER = [...UNDER, 'polylines']
const underOf = (state) => (state.behind === true ? PINE_UNDER : UNDER)
const none = (keys) => Object.fromEntries(keys.map((k) => [k, []]))

/** Is there anything in `state` to draw under the candles? */
export const drawsUnder = (state) => underOf(state).some((k) => (state[k] || []).length > 0)

/** THE ONE PLACE the two passes are told apart: `[what the canvas draws, what is drawn under the candles or null]`. */
export function splitPorted(state) {
  if (!state || (state.ported !== true && state.behind !== true) || !drawsUnder(state)) return [state, null]
  const under = underOf(state)
  return [{ ...state, ...none(under) }, { ...state, ...none(['polylines', 'tables', 'tradeMarkers'].filter((k) => !under.includes(k))) }]
}

/**
 * @param {()=>void} [onPainted]  after each paint, which is the chart's own: it must not write to the chart
 * @param {string} [zOrder]  under the whole pane, or (`'normal'`) in the turn of the series it hangs on
 * @returns {{primitive:object, set:Function, stats:()=>object|null}}
 */
export function createPortedUnderlay(onPainted, zOrder = 'bottom') {
  let now = null
  let stats = null
  let series = null
  let chart = null
  let requestUpdate = null
  // ⛔ THE CHART PAINTS ON EVERY LIVE TICK, and a tick moves no label: where they stand is worked out again only when the
  // labels, the bars in view, the price scale or the pane's size have changed (measured, 280 labels: 2.4 ms a paint worked out, 1.1 ms held)
  let stands = { state: null, key: '', at: null }
  const once = (ts, scale, width, height) => (work) => {
    const r = ts.getVisibleLogicalRange()
    const key = `${r ? `${r.from}|${r.to}` : ''}|${scale.coordinateToPrice(0)}|${scale.coordinateToPrice(height)}|${width}x${height}`
    if (stands.state !== now.state || stands.key !== key) stands = { state: now.state, key, at: work() }
    return stands.at
  }
  const draw = (target) => {
    if (!now || !chart || !series) return
    const ts = chart.timeScale(), scale = now.scale || series
    target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
      stats = paintObjects(context, now.state, {
        timeToX: (t) => ts.timeToCoordinate(now.adjustTime(t)),
        priceToY: (p) => scale.priceToCoordinate(p),
        width, height, band: { top: 0, height }, ownPane: now.ownPane, once: once(ts, scale, width, height),
      })
    })
    if (onPainted) onPainted()
  }
  const views = [{ zOrder: () => zOrder, renderer: () => ({ draw }) }]
  return {
    primitive: {
      paneViews: () => views,
      attached: (p) => { series = p.series; chart = p.chart; requestUpdate = p.requestUpdate },
      detached: () => { series = null; chart = null; requestUpdate = null },
    },
    /** @param {{state:object, adjustTime:Function, ownPane:boolean, scale?:object}} next  `scale`: the series whose prices place it, where that is not the one it hangs on */
    set(next) {
      const same = now && next && now.state === next.state && now.adjustTime === next.adjustTime && now.ownPane === next.ownPane && now.scale === next.scale
      now = next
      if (!same && requestUpdate) requestUpdate()
    },
    stats: () => stats,
  }
}
