// app/src/data/barStore/liveSoonSwitch.js — the switch of a chart's own live connection (2026-12-29).
//
// WHAT IT SWITCHES. A chart's pair that no live connection carries gets a small connection of its own right after the press
// has painted, instead of waiting until the other charts' changes have settled (lib/barsStreamManager `soon` and `want`; why,
// the numbers and the bound: lib/streamRebuildDelay.js QUICK_*). Off, the live stream pool waits exactly as it did before.
//
// ON by default. Per browser: localStorage 'uct.liveSoon' = '0' turns it off, from the next page load. The server's chart speed
// kill (lib/chartSpeed, CHART_SPEED_ENABLED=0) turns it off in every browser, and on a page left open too: it opens streams on
// the server, so once every KILL_REREAD_MS an asking chart reads the cookie again, and a kill it sees holds for the page.
//
// ⭐ (2026-12-30) AND A SECOND ONE, of one rule of it: a live candle that does not follow the chart's copy waits for the server's
// answer for LATER_FIRST_MS after the press (liveFeed `_atMost`), not only ANSWER_FIRST_MS. ON by default; per browser:
// localStorage 'uct.wholeFirst' = '0' goes back to ANSWER_FIRST_MS for every candle, from the next page load.
//
// ⭐ (2026-12-30) AND A THIRD, of what a copy this browser kept says of itself until the server has answered for it: its proof
// reaches no further than `provenTo` (reducer `_gapsUnder`), and a live candle that came before the copy was read is looked at
// again when its chart takes it over (liveFeed attach). ON by default; per browser: localStorage 'uct.shortProof' = '0'. Both ride
// on the first: with that one off, or killed by the server, they are off.
//
// ⭐ (2027-01-01) AND A FOURTH: a daily, weekly or monthly chart that hears its ticker trade on a day it has no candle of asks for it
// soon, not at its next five-minute turn (liveFeed `_oweDay`). ON by default; per browser: localStorage 'uct.dayOpens' = '0', from the next
// page load. It rides on the first too.
//
// ⭐ (2027-01-01) AND A FIFTH: the running candle of a daily, weekly or monthly chart goes on from what the page holds, and
// takes what a later answer knows more of (liveFeed header, "THE RUNNING DAY KEEPS UP"). ON by default since 2027-01-05; per browser:
// localStorage 'uct.dayLive' = '0', from the next page load. It rides on the first too.
//
// ⭐ (2026-12-31) AND A SIXTH: a live connection is replaced before the servers' host ends it at 15 minutes, and one lost all the same
// is asked for again within a second (lib/barsStreamManager `_renew`, LOST_*). ON by default; per browser: localStorage
// 'uct.liveRenew' = '0' goes back to the host's cut and the five seconds after it, from the next page load. It rides on the first too,
// and the pool ASKS it each time (a chart's subscription carries the question): a page left alone for hours hears the server's kill.
import { chartSpeedKilled, cookieKillsChartSpeed } from '../../lib/chartSpeed'

export const LIVE_SOON_KEY = 'uct.liveSoon'
export const WHOLE_FIRST_KEY = 'uct.wholeFirst'
export const SHORT_PROOF_KEY = 'uct.shortProof'
export const DAY_OPENS_KEY = 'uct.dayOpens'
export const DAY_LIVE_KEY = 'uct.dayLive'
export const RENEW_KEY = 'uct.liveRenew'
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

let _whole = null    // this page's answer for the second one
/** Does a live candle that does not follow the chart's copy wait on for the server's answer? Never throws. */
export function wholeFirstOn() {
  if (_whole === null) { try { _whole = globalThis.localStorage?.getItem(WHOLE_FIRST_KEY) !== '0' } catch { _whole = true } }
  return _whole
}

let _short = null    // and for the third
/** Is the proof of a copy the server has not answered for read as short as it is? Never throws. */
export function shortProofOn() {
  if (_short === null) { try { _short = globalThis.localStorage?.getItem(SHORT_PROOF_KEY) !== '0' } catch { _short = true } }
  return _short && liveSoonOn()
}

let _day = null      // and for the fourth
/** Does a D / W / M chart ask soon for the candle of a day that trades already? Never throws. */
export function dayOpensOn() {
  if (_day === null) { try { _day = globalThis.localStorage?.getItem(DAY_OPENS_KEY) !== '0' } catch { _day = true } }
  return _day && liveSoonOn()
}

let _dayLive = null  // and for the fifth
/** Does the running candle of a D / W / M chart keep up with its day? Never throws. */
export function dayLiveOn() {
  if (_dayLive === null) { try { _dayLive = globalThis.localStorage?.getItem(DAY_LIVE_KEY) !== '0' } catch { _dayLive = true } }
  return _dayLive && liveSoonOn()
}

let _renew = null    // and for the sixth
/** Is a live connection replaced before the host ends it? Never throws. */
export function renewOn() {
  if (_renew === null) { try { _renew = globalThis.localStorage?.getItem(RENEW_KEY) !== '0' } catch { _renew = true } }
  return _renew && liveSoonOn()
}

/** Tests: a new page load. */
export function __resetLiveSoonForTests() { _on = null; _readAt = 0; _whole = null; _short = null; _day = null; _dayLive = null; _renew = null }
