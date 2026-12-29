// app/src/lib/firstChartPaint.js
//
// The page's first chart paint, as a signal a module can wait on WITHOUT importing the bar-pack client (the writer census
// counts every bar-cache import: components/chart/rails/writerCensus). StockChart calls markFirstChartPaint, which leaves a
// buffered performance mark and dispatches a window event under FIRST_CHART_PAINT_EVENT. A leaf: no imports.
// ⭐ (2026-12-10) markFirstChartPaint / afterFirstChartPaint came here from lib/barsPackClient.js, which the charts imported
// only for them: that module (the bar packs' downloader) is loaded on demand now, out of the page's first chunk.

export const FIRST_CHART_PAINT_EVENT = 'uct:first-chart-paint'

function painted() {
  try { return typeof performance !== 'undefined' && performance.getEntriesByName(FIRST_CHART_PAINT_EVENT).length > 0 } catch { return false }
}

/** Run `fn` once the page's first chart has painted (now, if it has), or after `maxWaitMs` whatever happens. Returns a
 *  cancel. `checkMark: false`: the caller has asked "painted yet?" its own way (the flag below); only the wait. */
export function whenFirstChartPainted(fn, { maxWaitMs = 15000, checkMark = true } = {}) {
  if (checkMark && painted()) { fn(); return () => {} }
  let done = false
  let timer = null
  const go = () => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    try { window.removeEventListener(FIRST_CHART_PAINT_EVENT, go) } catch { /* no window */ }
    fn()
  }
  timer = setTimeout(go, maxWaitMs)
  try { window.addEventListener(FIRST_CHART_PAINT_EVENT, go) } catch { /* no window: the timer runs it */ }
  return () => {
    done = true
    if (timer) clearTimeout(timer)
    try { window.removeEventListener(FIRST_CHART_PAINT_EVENT, go) } catch { /* no window */ }
  }
}

export const PACK_START_MAX_WAIT_MS = 15000
let _firstChartPainted = false

/** Called by StockChart when a page's first chart has been created (its bars are in). Once. */
export function markFirstChartPaint() {
  if (_firstChartPainted) return
  _firstChartPainted = true
  // Also a performance mark: real-user reports (lib/perfBeacon.js `candles`) and the desktop launch
  // proofs read "time to first candles" from it. Marks are buffered, so a late reader still sees it.
  try { performance.mark(FIRST_CHART_PAINT_EVENT) } catch { /* no performance API */ }
  try { window.dispatchEvent(new Event(FIRST_CHART_PAINT_EVENT)) } catch { /* no window */ }
}

/** Runs `fn` after the first chart paint, or after `maxWaitMs`, whichever comes first. Once. */
export function afterFirstChartPaint(fn, { maxWaitMs = PACK_START_MAX_WAIT_MS } = {}) {
  if (_firstChartPainted) { fn(); return }
  // ONE wait (the event, else the timer), not two implementations of it
  whenFirstChartPainted(fn, { maxWaitMs, checkMark: false })
}

/** Has a chart painted on this page (StockChart's own word, above)? For a reader that must not run on the timer:
 *  afterFirstChartPaint also runs after `maxWaitMs` on a page where no chart ever paints. */
export function firstChartPainted() { return _firstChartPainted }

/** Test seam: forget that a chart painted. */
export function __resetFirstChartPaint() { _firstChartPainted = false }
