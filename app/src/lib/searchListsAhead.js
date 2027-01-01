// app/src/lib/searchListsAhead.js
//
// ⭐ (2026-12-31) THE SEARCH'S LISTS, BEFORE THE FIRST LETTER. A typed ticker is known at its last key only while the three lists of
// lib/tickerUniverse are held, and they were asked for when the search first opened: they came 40 to 520 ms after the first letter. So the first
// ticker typed in a browser that had never typed one (a new member, a private window, cleared site data) was late. A chart that takes typed
// letters (chart/SymbolSearch) now has them asked for ahead, once a page, through the same functions (a day's copy, never twice, never rejecting).
//
// ⛔ THE RULES:
//   * never before a chart has painted, and then only AHEAD_AFTER_MS later, one list after the other;
//   * never while the member is at work: each step waits for AHEAD_QUIET_MS without a press or a typed character, then for idle time. An answer
//     is PARSED and sorted (about 14,000 names) in such a moment too, not when it happens to arrive;
//   * a search that opens waits for none of this: it asks at once as before, and from then on every answer is taken as it comes, also one
//     already asked for here (`searchListsNow`);
//   * nothing on a page without such a chart, nothing under the server's chart-speed kill. Lists younger than a day ask nothing.
import { ensureTickerUniverse, ensureCommonShares, ensureEtfs } from './tickerUniverse'
import { afterFirstChartPaint, firstChartPainted } from './firstChartPaint'
import { lastPress, ensurePressClock, PRESS_OR_TYPE } from './pressClock'
import { chartSpeedKilled } from './chartSpeed'

export const AHEAD_AFTER_MS = 2500
export const AHEAD_QUIET_MS = 2000
/** how long a page may take to its first chart; without one by then, the next chart that opens starts the wait again */
const PAINT_WAIT_MS = 10 * 60 * 1000
const LISTS = [ensureTickerUniverse, ensureCommonShares, ensureEtfs]

let _takers = 0      // the open charts that take typed letters
let _going = false
let _done = false
let _opened = false  // a search has opened on this page: no answer waits any more
let _release = null  // ...and the one that waits for a calm moment is taken

const _wanted = () => _takers > 0 && !chartSpeedKilled()
const _idle = () => new Promise((go) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => go()); else setTimeout(go, 0) })
/** ms of quiet still owed (<= 0: the page is quiet; a press later than now: the clock was set back, nothing is known to wait) */
const _owed = () => { const at = lastPress(PRESS_OR_TYPE), t = Date.now(); return at > t ? 0 : at + AHEAD_QUIET_MS - t }

/** The next calm moment: true. False as soon as nothing wants the lists any more. */
async function _calm() {
  while (_wanted()) {
    const ms = _owed()
    if (ms > 0) { await new Promise((go) => { setTimeout(go, ms) }); continue }
    await _idle()
    if (_owed() <= 0) return _wanted()
  }
  return false
}

async function _fetchCalm(url, init) {
  const r = await fetch(url, { ...init, priority: 'low' })
  if (!r?.ok) return r
  const text = await r.text()
  if (!_opened) await Promise.race([_calm(), new Promise((go) => { _release = go })])
  return { ok: true, json: () => JSON.parse(text) }
}

async function _run() {
  for (const ensure of LISTS) {
    if (!firstChartPainted() || !(await _calm())) { _going = false; return }
    await ensure({ fetchImpl: _fetchCalm })
  }
  _going = false
  _done = true
}

/** A chart that takes typed letters is open: its page's lists are asked for ahead. Returns the release (the chart is gone). */
export function searchListsAhead() {
  _takers += 1
  if (!_going && !_done) {
    _going = true
    ensurePressClock()
    afterFirstChartPaint(() => { setTimeout(_run, AHEAD_AFTER_MS) }, { maxWaitMs: PAINT_WAIT_MS })
  }
  let held = true
  return () => { if (held) { held = false; _takers -= 1 } }
}

/** A search opened: an answer that waits for a calm moment is taken now, a later one as it comes. */
export function searchListsNow() { _opened = true; _release?.() }

/** Tests: a new page. */
export function __resetSearchListsAheadForTests() { _takers = 0; _going = false; _done = false; _opened = false; _release = null }
