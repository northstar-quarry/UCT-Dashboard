// app/src/data/barStore/barsUrl.js — THE /api/bars URL and its bar count: the ONE builder (2026-11-29).
//
// ⭐ A LEAF, so the page's boot can import it STATICALLY: lib/bootChartBars.js builds the board's first chart URL the moment
// the preferences land. Its only imports are utils/barsBackfill.js (a one-module leaf of constants and pure counts) and
// components/chart/barTime.js (already in the entry). network.js `barsUrl` / `barsCountFor` parse the store key and call
// these, so the chart's request and the boot's ask cannot spell the URL two ways. (A dynamic import of network.js, or of
// any module in the /charts graph, resolved only when that whole graph had evaluated: rig 46280179137 / 46281405299.)
import { firstPaintBarsFor, fullBarsFor, dateCoverFor, FIRST_PAINT_MAX } from '../../utils/barsBackfill'
import { barsSessionQuery } from '../../components/chart/barTime'
import { COVER_ROWS } from './coverRows'

/** Bars to ask for a series: the first-paint count (intraday) or the view's date cover (D/W/M), raised to `depth`, capped
 *  at the timeframe's full depth. */
export function barsCountOf({ tf, intraday, eth = false, depth = 0, cover = 0 }) {
  const base = intraday ? firstPaintBarsFor(tf, eth) : dateCoverFor(tf, cover)
  const want = Math.max(base, Math.floor(Number(depth) || 0))
  return Math.min(want, fullBarsFor(tf) || want)
}

/** THE /api/bars URL. `intraday`: the session query applies (`eth`); `toDate`: an ET date the window ends at; `need`: the
 *  view's need in drawn rows (rthRowsOf). */
export function barsUrlOf({ sym, tf, intraday, eth = false, bars, since = null, toDate = null, need = 0 }) {
  const sess = intraday ? barsSessionQuery(tf, eth) : ''
  let u = `/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=${bars}${sess}`
  if (since != null) u += `&since=${since}`
  if (toDate) u += `&to=${encodeURIComponent(toDate)}`
  const rr = rthRowsOf({ sess, bars, since, toDate, need })
  if (rr) u += `&rth_rows=${rr}`
  return u
}

/**
 * ⭐ (2026-12-09, the 12-09 ledger: switches on an ANSWERED key waiting ~80 ms for the lake's depth) THE FIRST READ, IN
 * DRAWN ROWS. A regular-hours chart draws only the regular-session rows of an answer (barTime.keepRthBars) and `bars=`
 * counts stored rows, extended hours included: the first ask (firstPaintBarsFor, capped at FIRST_PAINT_MAX to stay under
 * the server's deep threshold) drew 390-468 rows (AAPL: 5m 1152 -> 468, 60m 1138 -> 402), under COVER_ROWS, so every
 * regular-hours first answer was short of the view and the switch waited for the lake. `rth_rows=N` asks the server for
 * the stored rows back to the Nth regular-session row when its store holds them (api/services/bars_rth_window.py: never
 * the deep fetch), and for exactly `bars` when it does not; a server without the param answers `bars`, as before.
 * N: the view's need (the prepare's `need`, viewNeed), at least COVER_ROWS; no need named (a warm, a list): no param. Only a native regular-hours intraday FIRST
 * read (`&session=rth`): no delta, no replay (`to`), no ETH (it draws every row), never a deep ask (past FIRST_PAINT_MAX).
 * One rule for every builder of the URL (the store's tail and the boot's ask: lib/bootChartBars, which must spell it
 * the same). Returns N or 0.
 */
export function rthRowsOf({ sess, bars, since = null, toDate = null, need = 0 }) {
  if (sess !== barsSessionQuery('5', false) || since != null || toDate) return 0
  if (!(Number.isFinite(bars) && bars > 0 && bars <= FIRST_PAINT_MAX)) return 0
  // ⛔ (review of #4460, a) NO VIEW NAMED, NO PARAM: a warm, a list, a poll (need 0 or unknown) paints no view, so it asks
  // the plain read exactly as before (a bigger answer there is bytes and server work for nobody)
  if (!(Number.isFinite(need) && need > 0)) return 0
  const want = Math.max(COVER_ROWS, Math.floor(need))
  // ⛔ (review of #4438) ROUNDED UP ONTO THE LADDER, never a value per pane width: the edge keeps one copy per URL, so a
  // width-exact N would split one symbol's answer into a copy per pane width. Past the top rung: the top rung.
  return RTH_ROWS_LADDER.find((v) => want <= v) ?? RTH_ROWS_LADDER[RTH_ROWS_LADDER.length - 1]
}
/** ⛔ THE ONE LADDER of `rth_rows` values (the server rounds up onto the same: api/services/bars_rth_window.py
 *  RTH_ROWS_LADDER; tests/test_bars_rth_rows_ladder_parity.py pins the two equal). Its first rung is COVER_ROWS. */
export const RTH_ROWS_LADDER = Object.freeze([600, 800, 1000, 1200, 1600, 2000])
/** (review of #4460, b) THE READ A URL IS, whatever view it asked for: the URL without its `rth_rows`. The boot's early
 *  answer is adopted by this (lib/bootChartBars `takeBootChartBars`): a chart whose view needs another rung takes the
 *  in-flight answer, and the store's short-of-the-view ask tops it up after it, never a second full read beside it. */
export function readOf(url) {
  return String(url).replace(/&rth_rows=\d+/, '')
}
