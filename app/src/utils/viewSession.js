// The session of the chart view the member is looking at — the one place outside
// StockChart that knows whether the extended-hours (clock-grid) 60m series is the one
// on screen. StockChart publishes it (`setPrefetchShowExtended`); cache peeks outside
// the chart (symbol handoff, warm checks, the warmers) read the key through here.
import { seriesCacheTf } from '../components/chart/barTime'

let _ext = false
export function setViewShowExtended(on) { _ext = !!on }
export function viewShowExtended() { return _ext }
/** Does ANY mounted chart show the overnight session too (the 24-hour view)? Each holds this while it does: its night
 *  bars are a series of their own, so what another chart may paint at once it may not (prefetch.deviceRefusalOf). */
let _overnight = 0
export function holdOvernightView() {
  let held = true
  _overnight++
  return () => { if (held) { held = false; _overnight-- } }
}
export function viewShowOvernight() { return _overnight > 0 }

/** ⭐ THE rule for whether a chart shows extended hours — the ONE derivation (StockChart's
 *  `showExtended`, and every surface that must name the same view: ChartWidget's handoff key,
 *  ChartPane / GridChartCell's EXT toggle). `forceExtendedHours` (when not null / undefined)
 *  wins; else the `extendedHoursShading` setting, default ON. */
export function resolveShowExtended(cs, forceExtendedHours) {
  if (forceExtendedHours !== null && forceExtendedHours !== undefined) return !!forceExtendedHours
  return cs?.extendedHoursShading ?? true
}
/** ⭐ WHAT THE INTRADAY SESSION TOGGLE WRITES (ChartPane setExtHours): the blob the canvas shows (`canvasCs`) with the
 *  session set. ONE derivation: the double buffer's session layer (E1, useDoubleBuffer `stores`) is drawn with exactly
 *  the blob the toggle would write, so a press can show it. */
export function sessionToggleWrite(canvasCs, on, overnight = false) {
  // `overnightSession` is the toggle's third state (24H): written only with extended hours on, removed by the other two.
  const { overnightSession: _drop, ...rest } = canvasCs || {}
  return { ...rest, extendedHoursShading: !!on, ...(on && overnight ? { overnightSession: true } : {}), preset: 'custom' }
}
/** ⭐ Does the member's session choice include the overnight session (the toggle's 24H)? Extended hours on AND the
 *  `overnightSession` key. Whether a given chart can SHOW it (intraday, a US stock, not a replay) is the chart's call. */
export function resolveShowOvernight(cs, forceExtendedHours) {
  return resolveShowExtended(cs, forceExtendedHours) && cs?.overnightSession === true
}
/** The mem/IDB key a chart in the current view reads for `tf` ('60e' = 60m, EXT on). */
export function viewCacheTf(tf) { return seriesCacheTf(tf, _ext) }
