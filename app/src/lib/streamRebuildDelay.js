// When a live-stream pool (barsStreamManager, priceStreamManager) reconnects after its subscriptions change.
//
// ⚡ A SINGLE SWITCH CONNECTS AT ONCE (owner, 2026-11-20: typing SPY / QQQ / IWM on a 1m chart "loads a candle or two
// behind", then takes a second to reach the live candle). Every subscription change waited a flat 400 ms before the
// pool reconnected, so the new symbol's live candle could not arrive before ~400 ms + connect + first frame (measured
// on production: the stream itself answered 45 ms after it opened).
//
// The rule, per pool (barsStreamManager / priceStreamManager _scheduleRebuild; two module variables, kept tiny:
// both pools ride the notebook's first-open bytes budget, tools/notebook_perf_budgets.py):
//   - a change on a QUIET pool (no change and no reconnect within `debounceMs`) gathers for REBUILD_GATHER_MS — long
//     enough for every subscriber of one switch (the chart's writer, the legend, the header price) to share one
//     reconnect — and connects;
//   - a change while that gather is still pending keeps gathering;
//   - any other change (the pool was busy moments ago: a member scanning a list by keyboard, a board mounting its
//     charts over a few hundred ms) waits the full debounce from THIS change, exactly as before: a scan reconnects
//     once, after it stops, never per row. "Busy" counts the last change as well as the last reconnect.
export const REBUILD_GATHER_MS = 30

// ⚡ ONE TIMER PER BURST (2026-11-26, the 4h board's switch: ~4 ms of its key task was clearTimeout + setTimeout, once per
// subscription change, every subscriber of both pools). A change moves the reconnect's DEADLINE (the gather or the
// debounce from the last change, exactly as before); the timer armed by a burst's first change re-arms at fire time for
// what is left. A wall clock moved back or forward since the change reads as due now: never later than before.
/** ms until a pool's reconnect is due, from its last change at `at` (Date.now ms); <= 0: due now. */
export function rebuildLeft(gathering, at, debounceMs) {
  const e = Date.now() - at
  const d = gathering ? REBUILD_GATHER_MS : debounceMs
  return e < 0 || e > d ? 0 : d - e
}

// ⚡ A CHART'S OWN PAIR NEVER WAITS FOR THE OTHERS TO SETTLE (2026-12-29, a member: "every time i switch to new chart on
// intraday timeframe there is a little lag in loading the current price and correct current candle"). Measured on
// production that day (cloud run 52572876659, 48 charts after typed switches, market open): the chart was on screen 5-15 ms
// after the press, but its pair was asked of the stream only ~600 ms after it, so the candle stood still for 0.78 s (p50;
// 1.1 s at most), and on 1m the running minute was missing. The stream itself answered in 170-200 ms. The hidden charts
// share the pool: each one moving on to its next target is a change that starts the 400 ms above again.
//
// So a pair a CHART asks for and no connection carries gets a small connection of its own, REBUILD_GATHER_MS after the ask and
// never before the press has painted (barsStreamManager `_quick`), beside the open one, which goes on untouched; the regroup
// into one connection comes with the quiet, exactly as above. THE BOUND: QUICK_MAX_SHOWN times in any QUICK_WINDOW_MS, the
// last ones only for a chart ON SCREEN (a hidden chart, the next one the member may go to, stops at QUICK_MAX). A held arrow
// key gets 2.5 a second at most, never one per row; each is one connection, or two on a board with a 60m chart in extended
// hours beside the others (the server takes the session per connection). The switch: data/barStore/liveSoonSwitch.js.
// (2026-12-30) A name being typed may take one more than a hidden chart, one a letter: typed at 250 ms a letter, 83 of 3,597 tickers
// (PAYC through P, PAYX and PAY) had their three behind them at their last letter, and their price came 160 ms after Enter.
// (2026-12-31) ...and those of the names typed and the list rows pointed at are counted apart: they take no chart's turn, nor a chart theirs.
export const QUICK_WINDOW_MS = 2000
export const QUICK_MAX = 3
export const QUICK_MAX_EARLY = 4
export const QUICK_MAX_SHOWN = 5
/** ms until a pair asked at `since` (Date.now ms) may get its own connection; <= 0: now. `opened`: the last times one was
 *  opened, oldest first; `max`: how many of them QUICK_WINDOW_MS may hold. */
export function quickLeft(since, opened, max) {
  const nth = opened[opened.length - max]
  return Math.max(rebuildLeft(true, since, 0), nth === undefined ? 0 : rebuildLeft(false, nth, QUICK_WINDOW_MS))
}
