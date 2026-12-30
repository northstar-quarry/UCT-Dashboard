// app/src/data/barStore/drawnRows.js — a regular-hours chart's first read, asked in the rows it DRAWS (2026-12-30).
//
// WHY. `bars=` counts stored rows, those before and after regular hours too, and a regular-hours chart draws none of them: of a
// liquid name's first page it draws 468 of 1,152 rows at 5m and 510 of 1,138 at 1h, under the 600 a view needs (coverRows.js).
// So a switch to a name nobody had open waited for its answer AND for a piece of the history lake. Measured on the live page,
// pre-market 2026-12-30, twelve liquid names typed by a first-time member at 5m + 1h: 173 ms at p50 and 492 at p90 in regular
// hours, 7 and 16 in extended hours, where the first page covers the view.
// `rth_rows=N` asks the server for its stored rows back to the Nth regular one (api/services/bars_rth_window.py: where its store
// holds them, else exactly `bars`; never a deep fetch). The server has answered it since 2026-12-09; this is the page's half.
//
// WHO ASKS IT. A read for a chart the member sees or is about to: it names the rows that view needs (prefetch `ensure`, `need`).
// The switch's own ask, the ticker being typed and the likeliest one, their linked charts, the row the pointer rests on. A
// list's or a neighbour's warm, a poll, a `since=` delta, a window at a date, extended hours: the URL as it was.
//
// OFF by default (DRAWN_ROWS_DEFAULT). Per browser: localStorage 'uct.drawnRows' = '1' turns it on, '0' off, from the next page
// load; the server's chart speed kill (lib/chartSpeed, CHART_SPEED_ENABLED=0) turns it off in every browser.
// ⛔ Not in barsUrl.js: that is in the page's entry (lib/bootChartBars), and the first chart's early ask stays the plain URL, the
// one the chart's own subscribe adopts.
import { barsSessionQuery } from '../../components/chart/barTime'
import { FIRST_PAINT_MAX } from '../../utils/barsBackfill'
import { chartSpeedKilled } from '../../lib/chartSpeed'

export const DRAWN_ROWS_KEY = 'uct.drawnRows'
export const DRAWN_ROWS_DEFAULT = false

let _on = null       // this page's answer (null: not read yet)

/** Does a read name the drawn rows its view needs? Read once a page load. Never throws. */
export function drawnRowsOn() {
  if (_on !== null) return _on
  _on = false
  if (chartSpeedKilled()) return _on
  let own = null
  try { own = globalThis.localStorage?.getItem(DRAWN_ROWS_KEY) ?? null } catch { own = null }
  _on = own === '1' || (DRAWN_ROWS_DEFAULT && own !== '0')
  return _on
}

/** ⛔ THE ONE LADDER of `rth_rows` values: a need is rounded UP onto it, never sent as a pane's exact width (the edge keeps a copy
 *  per URL). Its first step is COVER_ROWS: no view needs less. The server rounds onto the same (api/services/bars_rth_window.py;
 *  tests/test_bars_rth_rows_ladder_parity.py). */
export const RTH_ROWS_LADDER = Object.freeze([600, 800, 1000, 1200, 1600, 2000])

/** The `rth_rows` of a read, or 0: only a native intraday first read in regular hours whose caller named a view's `need`. */
export function rthRowsOf({ tf, eth = false, bars, since = null, toDate = null, need = 0 }) {
  if (!(Number.isFinite(need) && need > 0) || eth || since != null || toDate || !barsSessionQuery(tf, false)) return 0
  if (!(bars > 0 && bars <= FIRST_PAINT_MAX)) return 0      // (a deep read holds the view whatever it draws)
  return RTH_ROWS_LADDER.find((v) => need <= v) ?? RTH_ROWS_LADDER[RTH_ROWS_LADDER.length - 1]
}

/** Tests: a new page load. */
export function __resetDrawnRowsForTests() { _on = null }
