// app/src/components/chart/sideAfterDraw.js
//
// ⚡ (2026-12-30, the chart-speed sprint, typed presses on a slow PC) A HIDDEN CHART DRAWS FIRST; ITS HEADER'S QUESTIONS
// LEAVE RIGHT AFTER.
// A typed ticker is drawn on the hidden charts before Enter, all of them in one task, and Enter waits behind that task.
// On its way to a ticker's bars each hidden pane also STARTED the small reads its header and marks use (name and sector,
// listing date, delisted, the leveraged family, the company snapshot). Starting a request is work: 2 to 3 ms each at 3x
// CPU, 11 to 12 ms of a 143 ms task (37 typed presses, CPU profiles). None of them draws a bar, and none can answer
// inside the task.
//
// So in a HIDDEN layer those five reads of a TYPED ticker leave after the next paint (utils/afterPaint: one frame later as a rule, never
// more than its 250 ms backstop, at once where no frame is coming).
//
// ⭐ ONLY THE SENDING WAITS. SWR has the read, reports it as loading, and shares it with every other reader of the key, all
// from the same moment as before: a chart sees the states it always saw (a listing date on its way still reads
// PENDING, hooks/useTickerIpo). Pausing the reader instead (`isPaused`) would have told the chart "no answer" for a frame.
// ⭐ AN ANSWER STAYS ITS TICKER'S. It is kept under its own key; a layer that has moved on by then reads another key.
//
// ⛔ NEVER THE BARS AND NEVER THE PRICES: the list below is by address, and what is not on it leaves as it did.
// ⛔ NEVER ON THE CHART A MEMBER SEES: a shown layer, and a chart with no layers, ask at once.
// ⛔ TYPED TICKERS ONLY (chart/neighborFrames publishTypedNext). A click does not have this cost: its hidden charts were drawn
// before it, and its row's facts asked for ahead (0.1 ms of a click's own work was starting requests, 19 clicks at 3x).
// ⛔ What the browser already holds, and a read a list row pre-loaded, never comes here: SWR and its `preload` answer first.
//
// ON FOR EVERYONE. '0' in localStorage 'uct.press.sideAfterDraw' turns it off in that browser (from the next page load), and
// the server's chart-speed kill turns it off everywhere (lib/chartSpeed: CHART_SPEED_ENABLED=0), over a member's own '1'.
import { afterPaint } from '../../utils/afterPaint'
import { chartSpeedKilled } from '../../lib/chartSpeed'
import { boardHiddenNow } from './boardVisibility'
import { isTypedNext } from './neighborFrames'
import { resolvePressSwitchOn } from './pressSwitch'

export const PRESS_SIDE_AFTER_DRAW_KEY = 'uct.press.sideAfterDraw'

function _stored() {
  try { return globalThis.localStorage?.getItem(PRESS_SIDE_AFTER_DRAW_KEY) ?? null } catch { return null }
}

let _on = null
/** Do a hidden chart's side reads leave after its drawing? Read once a page; the server's kill wins. */
export function sideAfterDrawOn() {
  if (chartSpeedKilled()) return false
  if (_on === null) _on = resolvePressSwitchOn({ stored: _stored() })
  return _on
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setSideAfterDrawForTests(v) { _on = v === null || v === undefined ? null : !!v }

// The five reads, by their hooks' own keys (hooks/tickerMetaKey, tickerIpoKey, delistedKey, singleStockEtfsKey,
// fundamentalSnapshotKey): sideAfterDraw.test.jsx asks each key function.
const SIDE_READ = /^\/api\/(?:ticker-meta|ticker-ipo|delisted|single-stock-etfs|research\/snapshot)\//

/** Is this SWR key one of a chart's five side reads? */
export const isSideRead = (key) => typeof key === 'string' && SIDE_READ.test(key)

const tickerOf = (key) => { const s = key.slice(key.lastIndexOf('/') + 1); try { return decodeURIComponent(s) } catch { return s } }

const _uses = new WeakMap()
const NONE = Object.freeze([])

/**
 * SWR's `use` for the charts on one layer. The same array for the same handle, and never undefined: a config's own
 * `use: undefined` would drop the middleware of the config around it.
 *
 * @param {object|null} vis the layer's visibility handle (chart/boardVisibility); null: a chart with no layers
 */
export function sideAfterDraw(vis) {
  if (!vis) return NONE
  let use = _uses.get(vis)
  if (!use) {
    const wait = (key, fetcher) => (...args) => {
      if (!boardHiddenNow(vis) || !isTypedNext(tickerOf(key)) || !sideAfterDrawOn()) return fetcher(...args)
      return new Promise((resolve, reject) => {
        afterPaint(() => { try { resolve(fetcher(...args)) } catch (e) { reject(e) } })
      })
    }
    use = Object.freeze([(useSWRNext) => (key, fetcher, config) => useSWRNext(key, fetcher && isSideRead(key) ? wait(key, fetcher) : fetcher, config)])
    _uses.set(vis, use)
  }
  return use
}
