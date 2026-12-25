// app/src/components/chart/engine/jsLane/scriptWindow.js
//
// ⭐⭐ (2026-12-12, lane V) A CHART LONGER THAN ONE RUN READS RUNS A JAVASCRIPT INDICATOR ON ITS NEWEST BARS, AND SAYS WHERE
// IT STARTS. In the background worker a run reads every depth a chart loads (`scriptLimits.js::SCRIPT_MAX_BARS`), so this
// is met only past that, or where no worker could be started and the run is the page's (`SCRIPT_PAGE_BARS`).
//
// The sandbox reads at most `SCRIPT_WINDOW_BARS` bars a run, and the chart handed it every bar it held: a daily chart of a
// stock listed 20 years ago (AAPL: 11,588 bars) or a deep intraday chart was refused WHOLE (`script:too-many-bars`), so an
// indicator drawn on the first 600 bars disappeared when the older bars landed. Now the run takes the newest bars it may
// read, its columns and drawings are put back on the candles they were computed for, and the chart says where they start.
// ⭐ THE VALUES HOLD STILL WHILE OLDER BARS LOAD: past the window the newest bars are the same bars, so the same run
// answers (`scriptColumns.js`'s memo is keyed on the bars' content).
// ⛔ NEVER SILENT: every answer that left bars out carries its note (`scriptWindowNoteOf`).
// (This module imports no sandbox: it is in the registry's graph, which a worker built as one file also imports.)
import { columnErrors, withColumnErrors, otherSymbolReport, withOtherSymbolReport } from '../astColumns.js'
import { runtimeObjectsOf, withRuntimeObjects } from '../runtime/runtimeObjects.js'
import { SCRIPT_PAGE_BARS } from './scriptLimits.js'
import { movedDrawings } from '../calcBarsWindow.js'

export const SCRIPT_WINDOW_CODE = 'script:newest-bars'
const NOTE_KEY = '__scriptWindowNote'
const REACH_KEY = '__scriptReach'

/** ⭐ (2026-12-24) The bars a run's longest window takes, where that is more than the bars it ran on (`prelude.js`, `meta.reach`). ⛔ Not
 *  carried by `onChartBars`: a run on the newest bars of a longer chart is short of what a run may read, not of older bars. */
export function withScriptReach(cols, reach) { return Object.defineProperty(cols, REACH_KEY, { value: reach, enumerable: false }) }
export const scriptReachOf = (cols) => (cols && cols[REACH_KEY]) || 0

const _slices = new WeakMap()      // bars array -> its newest bars (one array per chart array: memos key on it)
/** The bars a run reads: all of them, or the newest `most`. */
export function scriptWindowOf(bars, most = SCRIPT_PAGE_BARS) {
  if (bars.length <= most) return bars
  let s = _slices.get(bars)
  if (!s || s.length !== most || s[s.length - 1] !== bars[bars.length - 1]) { s = bars.slice(-most); _slices.set(bars, s) }
  return s
}

/** A bar's day as a member reads it ("Jan 3, 2007"): a D/W/M bar's own date, an intraday bar's New York day. */
export function barDayText(t) {
  const iso = typeof t === 'string' ? Date.parse(t.slice(0, 10)) : null
  const ms = iso !== null ? iso : (t < 1e11 ? t * 1000 : t)
  if (!Number.isFinite(ms)) return null
  return new Intl.DateTimeFormat('en-US', { timeZone: iso !== null ? 'UTC' : 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' }).format(ms)
}

export function scriptWindowSentence(t, count, fitted = false) {
  const day = barDayText(t)
  return `This JavaScript indicator is calculated from ${day || 'a later bar'}: the newest ${count.toLocaleString('en-US')} bars on this chart. `
    + (fitted ? 'Its code looks back over every earlier bar on each bar, so the whole history is more work than an indicator may do. ' : '')
    + 'Nothing is drawn before that, and a running total or count starts there.'
}

const _widened = new WeakMap()     // a run's columns -> the last chart they were put back on
/** A run's answer over `win` (the newest bars of `bars`) put back on `bars`: each value on the candle it was computed for,
 *  nothing before the window, drawings moved by the same count. An answer with no column (computing, refused) is itself. */
export function onChartBars(cols, win, bars, fitted = false) {
  const by = bars.length - win.length
  const drawn = runtimeObjectsOf(cols)
  if (by <= 0 || (!Object.keys(cols).length && !drawn)) return cols
  const hit = _widened.get(cols)
  if (hit && hit.by === by && hit.first === win[0] && hit.fitted === fitted) return hit.out
  let out = {}
  for (const [k, col] of Object.entries(cols)) {
    const wide = new Float64Array(bars.length).fill(NaN)
    wide.set(col, by)
    out[k] = wide
  }
  const errs = columnErrors(cols)
  if (Object.keys(errs).length) out = withColumnErrors(out, { ...errs })
  if (drawn) withRuntimeObjects(out, movedDrawings(drawn, by))
  withOtherSymbolReport(out, otherSymbolReport(cols))     // (2026-12-13) a read that had no data is still said
  Object.defineProperty(out, NOTE_KEY, { value: { code: SCRIPT_WINDOW_CODE, reason: scriptWindowSentence(win[0].t, win.length, fitted) }, enumerable: false })
  _widened.set(cols, { by, first: win[0], out, fitted })
  return out
}

/** The note an answer over the newest bars carries (`{code, reason}`), or null. */
export const scriptWindowNoteOf = (cols) => (cols && cols[NOTE_KEY]) || null
