// app/src/components/chart/anchorHistory.js
//
// ⭐ (review of #2947, M2; rail LOW 1) "NO BARS AT THE DATE" ONLY ONCE THE WHOLE HISTORY IS HERE. A date before the loaded
// rows frames the earliest HELD bars (StockChart `anchorEarliest`), and D/W/M then ask their full depth: while it loads, a
// name that has bars at the date said it had none. Done: a host's own bars (no longer pending); intraday, its window
// answered; D/W/M, the full depth asked, settled, and (bar store) no deep history still due.

import { parseTf } from './timeframes'

/**
 * @param {object} o
 * @param {boolean} o.anchorEarliest  the date is before the held rows
 * @param {boolean} o.hasOverride     a host supplies the bars (barsOverride)
 * @param {boolean} o.overridePending the host's bars are still loading
 * @param {boolean} o.intraday
 * @param {boolean} o.validating      a read of the chart's bars is in flight
 * @param {number}  o.fetchDepth      D/W/M: the depth asked
 * @param {number}  o.fullTarget      D/W/M: the full depth
 * @param {boolean} o.store           the bar store serves the chart
 * @param {() => boolean} o.deepPending  (bar store) is the key's deep history still due? A throw reads as not due.
 * @returns {boolean} the whole history is here (the "no bars at the date" note may show)
 */
export function anchorHistoryDone({ anchorEarliest, hasOverride, overridePending, intraday, validating, fetchDepth, fullTarget, store, deepPending }) {
  if (!anchorEarliest) return true
  if (hasOverride) return !overridePending
  if (intraday) return !validating
  if (fetchDepth !== fullTarget || validating) return false
  if (!store) return true
  let due = false
  try { due = !!deepPending?.() } catch { due = false }
  return !due
}

/**
 * ⭐ (2026-12-10, a popular-names sweep: SNDK at 10/14/2018 drew its bars of May 2016, DELL at 2/7/2018 those of 2013, and said
 * nothing) DID THE SYMBOL NOT TRADE AT THE DATE the chart went to (taken private, and listed again later)? The newest bar
 * at or before it, the one the view ends on, is further back than any market closure leaves one.
 * @param {number} dateMs  the date gone to
 * @param {number} barMs   the bar the view ends on
 * @param {string} tf      the chart's timeframe code
 */
export function anchorInGap(dateMs, barMs, tf) {
  if (!Number.isFinite(dateMs) || !Number.isFinite(barMs)) return false
  const { unit, count } = parseTf(tf) || {}
  const n = Number.isFinite(count) && count > 0 ? count : 1
  const days = unit === 'months' ? 31 * n + 31 : unit === 'weeks' ? 7 * n + 14 : unit === 'days' ? n + 10 : 10
  return dateMs - barMs > days * 86_400_000
}

/** A run of bars this many days from the next is a listing of its own: the server's number and the lake's
 *  (api/services/listing_break.py GAP_STANDALONE_DAYS, tools/history_lake/identity.py DARK_DAYS). */
export const GAP_STANDALONE_DAYS = 150
/**
 * ⛔ (review of #4626) ...AND IS IT PROVED? The chart may say "no bars at the date" only from rows whose silence means
 * something: a window still filling, a failed read, a saved copy's first draw and intraday rows we simply lack leave the
 * same gap on the screen. So (two exceptions in the body, a symbol's later listing): the rows of this chart are settled, and a series of whole days (its own, or an intraday
 * chart's held D) has a bar on EACH side of the date and the same gap between them; an intraday chart's own newest bar
 * must be of that last day. Anything else says nothing.
 * @param {object} o
 * @param {number} o.dateMs  the date gone to
 * @param {number} o.barMs   the bar the view ends on
 * @param {string} o.tf
 * @param {Array|null} o.ownRows  a host's own bars, all of them in (no store), or null
 * @param {(tf: string) => Array|null} o.settledRows  the rows held for a timeframe, only where settled (prefetch settledRows)
 * @param {(t: any) => number} o.toMs  a bar's time in ms
 * @param {number|null} [o.listedMs]  the symbol's FINAL first-trade day (`/api/ticker-ipo`, first_trade_final), in ms, or null
 */
export function anchorGapProved({ dateMs, barMs, tf, ownRows = null, settledRows, toMs, listedMs = null }) {
  const intraday = !['days', 'weeks', 'months'].includes(parseTf(tf)?.unit)   // (a custom one too: 2h, 4h)
  if (!anchorInGap(dateMs, barMs, tf)) return false
  const own = ownRows ?? settledRows?.(tf)
  if (!own?.length) return false
  const days = !intraday ? own : ownRows ? null : settledRows?.('D')
  // ⭐ (2026-12-22, the goal scorecard OFFHRS1222: BEZ 1m at 5/19/2023 drew 1/27/2011, BTQ 5m at 5/1/2012 drew 12/15/2010, and
  // said nothing) A DATE BEFORE THE SYMBOL'S CURRENT LISTING. A reused symbol's intraday rows run on under it from before its
  // current listing (BEZ's end 1/27/2011; its current listing began 2/10/2026), while its days start at that listing
  // (listing_break): no day is held at or before the date, so the rule below can never prove the gap and the chart drew the
  // earlier rows as if they were the date's. The listing is the second witness, ONLY where the held days agree with it: no
  // held day at or before the date (none held, or all after it). A held day there (an uplisting after OTC trading, a vendor
  // `list_date` later than real trading) contradicts it, and the rule below decides as before (review of #6008, F2). Only a
  // FINAL listing (StockChart `_firstTradeDate`; never a provisional one), only after the date (a listing before it, MGLD's
  // 1996 over bars from 2022, proves nothing), and the rows settled, as above. Days are oldest first (the loop below too).
  if (Number.isFinite(listedMs) && listedMs > dateMs && !(days?.length && toMs(days[0]?.t) <= dateMs)) return true
  // ⭐ (2026-12-28, the goal scorecard CLEAN1222: BRR 1m at 9/11/2015 drew 8/9/2007 and said nothing) ...AND WHERE THE LISTING IS NOT
  // FINAL. A symbol whose settled days START after the date did not trade as itself then, and rows that end 150 days or more
  // before the date are an earlier run's. Both, or nothing is said: a day held at or before the date (its own history), or a
  // shorter gap (a quiet name, intraday rows we lack), leaves the decision to the rule below. The held weeks stand in where no
  // day is held (a 1m and a weekly chart on the board), their first one a whole week past the date. A FINAL listing is not asked
  // twice: one after the date was believed or contradicted above, one at or before it (MGLD) says the symbol WAS listed then.
  if (intraday && !ownRows && !Number.isFinite(listedMs) && dateMs - barMs >= GAP_STANDALONE_DAYS * 86_400_000) {
    const weeks = days?.length ? null : settledRows?.('W')
    const first = days?.length ? toMs(days[0]?.t) : weeks?.length ? toMs(weeks[0]?.t) - 7 * 86_400_000 : NaN
    if (first > dateMs) return true
  }
  if (!days?.length) return false
  let before = NaN
  let after = NaN
  for (const b of days) {
    const ms = toMs(b?.t)
    if (!Number.isFinite(ms)) continue
    if (ms <= dateMs) before = ms
    else { after = ms; break }
  }
  if (!Number.isFinite(before) || !Number.isFinite(after) || !anchorInGap(dateMs, before, intraday ? 'D' : tf)) return false
  return !intraday || barMs >= before
}

/**
 * ⭐ (2026-12-29, the goal scorecard GOAL1228N2: BSAAU 1m at 9/24/2026 drew its last bars of 9/17, RCLY 5m at 6/6/2026 its last of
 * 5/4, both the right ones, and said nothing) DO AN INTRADAY CHART'S BARS STOP A WHOLE SESSION OR MORE BEFORE THE DATE? Then it says
 * where they stop. `anchorGapProved` speaks past ten days, and only of a gap the days prove; a thin name has shorter ones, and
 * days whose minutes we lack.
 * ⛔ This says where OUR bars end, never that nothing traded: it asks no daily rows, so its sentence is the same whether or not
 * they are in yet.
 * False: the bars reach the date's own session (on a weekend or a holiday, the last one before it), or the chart's rows are not
 * settled (a window still filling, a failed read).
 * @param {object} o
 * @param {string} o.date    the date gone to, 'YYYY-MM-DD'
 * @param {string} o.barDay  the ET day of the bar the view ends on, 'YYYY-MM-DD'
 * @param {string} o.tf
 * @param {(tf: string) => Array|null} o.settledRows  the rows held for a timeframe, only where settled (prefetch settledRows)
 * @param {(day: string) => boolean} o.tradingDay     the exchange's calendar (lib/marketClock/sessionCalendar isTradingDay)
 */
export function intradayBarsStopShort({ date, barDay, tf, settledRows, tradingDay }) {
  if (!date || !barDay || !(barDay < date)) return false
  let last = date
  for (let i = 0; i < 14 && last > barDay && !tradingDay(last); i++) last = new Date(Date.parse(`${last}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return barDay < last && (settledRows?.(tf)?.length || 0) > 0
}
