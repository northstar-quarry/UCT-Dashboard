// app/src/data/barStore/liveSoonSwitch.js — the switch of a chart's own live connection (2026-12-29).
//
// WHAT IT SWITCHES. A chart's pair that no live connection carries gets a small connection of its own right after the press
// has painted, instead of waiting until the other charts' changes have settled (lib/barsStreamManager `soon` and `want`; why,
// the numbers and the bound: lib/streamRebuildDelay.js QUICK_*). Off, the live stream pool waits exactly as it did before.
//
// ON by default. Per browser: localStorage 'uct.liveSoon' = '0' turns it off, from the next page load. The server's chart speed
// kill (lib/chartSpeed, CHART_SPEED_ENABLED=0) turns it off in every browser, and on a page left open too: it opens streams on
// the server, so once every KILL_REREAD_MS an asking chart reads the cookie again, and a kill it sees holds for the page.
import { chartSpeedKilled, cookieKillsChartSpeed } from '../../lib/chartSpeed'

export const LIVE_SOON_KEY = 'uct.liveSoon'
export const KILL_REREAD_MS = 60_000

let _on = null       // this page's answer (null: not read yet)
let _readAt = 0      // when the kill was last read (Date.now ms)

/** Does a chart's own pair ask for its live candle at once? Never throws. */
export function liveSoonOn() {
  const t = Date.now()
  if (_on === null) {
    _on = !chartSpeedKilled()
    if (_on) { try { _on = globalThis.localStorage?.getItem(LIVE_SOON_KEY) !== '0' } catch { /* storage refused: on */ } }
    _readAt = t
  } else if (_on && Math.abs(t - _readAt) >= KILL_REREAD_MS) {
    _readAt = t
    try { if (cookieKillsChartSpeed(document.cookie)) _on = false } catch { /* no jar: not killed */ }
  }
  return _on
}

/** Tests: a new page load. */
export function __resetLiveSoonForTests() { _on = null; _readAt = 0 }
