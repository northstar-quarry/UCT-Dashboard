// ⭐ AN INDEX NAME'S HELD COPY IS JUDGED BY WHEN THE SERVER READ IT (2026-12-30, the chart-speed sprint; switch: chart/pressSwitch `indexClock`)
//
// The server says nothing of the tail of SPX, NDX, RUT, DJX, XSP, XND and VIX: no `verified_through`, no `tail_status` (their source lags, so it can prove
// nothing: api/index_bars.py `_freshness`). Every rule of the switch that ends with the server's word never ended for them. Outside regular hours each
// press on one asked again for a copy that could not change before the next open, and VIX, whose source is 15 minutes late, was "behind" at every press of
// the day. The answer does say when the source was read (`refreshed_at`, kept as the reducer's `refreshedAt`), and three things follow from it:
//
//   SAME     the server would answer with the very copy that is held: it answers from one copy a name and timeframe, INDEX_KEPT_S old at most, and reads
//            again in the request once a candle has ended that was not whole, or not there, in it (api/index_bars.py `_cached_series`)
//   BEHIND   a candle its source has finished is missing, or was not finished when it was read. Counted at the source's own time: VIX's 10:30 minute is
//            over at 10:46. ⛔ A newest candle that is over by the clock and was read before its source had finished it is HALF-MADE: it does not count. So is
//            one read in the session without the candle after it (the source is later than known here), and the day's last, read just after the close
//   DONE     the regular session is over and the source was read long enough after it that nothing more comes before the next one. The margin holds for a
//            source a quarter of an hour late, listed below or not. The next one begins at the source's own time: RUT has nothing new before 09:45
//
// ⛔ FOR THE CHARTS WITHIN THE DAY INDEX_LATE_S IS FOR SPEED, NEVER FOR RIGHTNESS: a late name that is not in it is asked again whenever the server would read
// again. For today's candle on a D, W or M chart it has to be right (`dayOpensMs`).
import { isIntradayTf } from './types'
import { sessionClampApplies } from './extendedSession'
import { barsBehindFrontier, closedSessionCloseUnix, sessionRunningAt, DAILY_CLOSE_SETTLE_MS } from '../../utils/marketSession'
import { etMinuteOfDay, isRthBar, rthCloseMinuteOf } from '../../components/chart/barTime'
import { pressIndexClockOn, pressIndexDayOn } from '../../components/chart/pressSwitch'

/** How long the server answers an index from the copy it holds, seconds (api/index_bars.py `_TTL`; indexFeed.test.js reads that file). */
export const INDEX_KEPT_S = Object.freeze({ 1: 120, 5: 300, 15: 300, 30: 300, 60: 300 })
/** The index names whose source is late, and by how much, seconds. RUT (2026-12-31): its last hour of 12-30 had its final price in the read 18 minutes after the
 *  close, those of SPX and NDX in the one after 6; on 12-31 the server had its candle of the day 16 minutes after the open, as VIX's, the others' within 2.5. */
export const INDEX_LATE_S = Object.freeze({ VIX: 900, RUT: 900 })
/** DONE, seconds after the regular close: 15 minutes late and 2 to spare; with extended hours 15 more, for VIX, which trades to 16:15. */
const DONE_S = Object.freeze({ rth: 1020, eth: 1920 })
/** The names the server serves as an index (api/index_bars.py INDEX_MAP; indexFeed.test.js reads that file). */
export const INDEX_NAMES = Object.freeze(new Set(['SPX', 'NDX', 'RUT', 'DJX', 'XSP', 'XND', 'VIX']))
const INDEX_DAY_SETTLE_MS = 45 * 60_000, INDEX_DAY_AGAIN_MS = Object.freeze([190 * 60_000, 370 * 60_000]), NEVER_AGAIN = Object.freeze([])
const lateDay = (sym) => INDEX_NAMES.has(sym) && pressIndexClockOn()
/**
 * How long after the regular close the candle of the day (the week, the month) of `sym` may still change, ms: a stock's 5 minutes, an index's 45. The server
 * builds an index's candle from its five-minute bars and takes the source's own row 30 minutes after the close (api/index_bars.py SETTLED_AFTER_CLOSE_S, the
 * next of its rounds, five minutes apart). On 12-30 five of five were corrected then, SPX from 7331.52 to 7334.10, the last 31.2 minutes after the close, and
 * an answer read before that was shown as it was at a later press.
 */
export const daySettleMs = (sym) => (lateDay(sym) ? INDEX_DAY_SETTLE_MS : DAILY_CLOSE_SETTLE_MS)
/**
 * ...and the times after the close from which it is asked for once more, ms: 3 h 10 and 6 h 10, an index's alone. The server reads the source again each hour from
 * the second to the sixth (api/index_bars.py SETTLED_AGAIN_S, in rounds five minutes apart; W and M are made from the day). Two hours after the close SPX's day was
 * not final on 12-10 nor on 12-30. On 12-30 it was after three (7334.10, then 7331.44), and no price changed in the three reads after that; for 12-10 the hour is not
 * known, so the server's last read of the evening is asked for too.
 */
export const dayAgainMs = (sym) => (lateDay(sym) ? INDEX_DAY_AGAIN_MS : NEVER_AGAIN)
/**
 * ...and how long after the open the server may still have no candle of today for it, ms: 7 minutes, VIX and RUT 22; 0 for any other name. The server makes that candle from the
 * index's five-minute bars (api/index_bars.py `todays_index_daily_bar`), which it reads again every five minutes; theirs come 15 minutes late. Two minutes to spare.
 */
export const dayOpensMs = (sym) => (lateDay(sym) ? (INDEX_KEPT_S[5] + 120 + (INDEX_LATE_S[sym] ?? 0)) * 1000 : 0)
/**
 * ...and how long an answer is good for after that, until the close, ms: 5 minutes, for ever for any other name. The page has no price of an index, so its candle is as old
 * as the answer, and the server has a newer one only once it has read those five-minute bars again. The index clock at 'open' leaves this out (pressSwitch pressIndexDayOn).
 */
export const dayGoodMs = (sym) => (lateDay(sym) && pressIndexDayOn() ? INDEX_KEPT_S[5] * 1000 : Infinity)
/** The newest candle held, the forming one included. */
const newestOf = (s) => Math.max(s.bars[s.bars.length - 1].t, s.developing?.t ?? -Infinity)

/**
 * `startOf` / `endOf` (unix s, parsed key): the candle's bounds on the key's own grid; `clockHours(p)`: is that grid the clock's hours (the extended 1h
 * chart); `sessionOpen(ms, ext)`: today's open, once it has passed. All read the caller's clock.
 */
export function createIndexFeed({ now, startOf, endOf, clockHours, sessionOpen }) {
  /** Does the newest regular-hours candle held start where one of this chart starts? (VIX's 1h bars were the clock's hours until the server made them from
   *  09:30, api/index_bars.py `_vix_hours`: such a copy is not judged.) */
  const onItsHours = (s, p) => {
    for (let i = s.bars.length - 1; i >= 0; i--) { const t = s.bars[i].t; if (isRthBar(t)) return startOf(t, p) === t }
    return true
  }

  /** The server's own answer held for an index: { at: when its source was read, late } (unix s, s), else null (the switch off, a copy no answer
   *  confirmed, a name the server judges, a window, an error, a correction on its way). */
  function copy(s, p) {
    if (s?.refreshedAt == null || !s.restSeen || !s.bars.length || s.verifiedThrough != null || s.tailStatus != null) return null
    if (s.error != null || s.needsFull || s.pendingHistoryRev != null || !p || p.window || !isIntradayTf(p.tf)) return null
    if (!sessionClampApplies(p.sym) || !pressIndexClockOn()) return null
    // (⛔ not a 1h chart counted on other hours than its candles are made on: the extended one with `extHour` off, and `onItsHours`)
    if (Number(p.tf) >= 60 && !clockHours(p) && (p.grid === 'clock' || !onItsHours(s, p))) return null
    return { at: s.refreshedAt, late: INDEX_LATE_S[p.sym] ?? 0 }
  }

  function same(ix, s, p, ext) {
    const sec = now() / 1000
    if (!(sec - ix.at < INDEX_KEPT_S[p.tf])) return false
    const since = (t) => t > ix.at && t <= sec
    const newest = newestOf(s), end = endOf(newest, p)
    // ⛔ (the day's first candle: over between the read and the answer, the server leaves it out, and yesterday's newest says nothing of it)
    const opened = sessionOpen(ix.at * 1000, ext)
    if (opened != null && newest < opened && since(endOf(startOf(ix.at, p), p))) return false
    // (the candle after it: only inside the session, as the server asks it)
    return !since(end) && !(etMinuteOfDay(end) < rthCloseMinuteOf(end) && since(endOf(end, p)))
  }

  /** How many candles the copy is behind its source (0: shown at once). `ext`: the view's session. */
  function behind(ix, s, p, ext) {
    if (same(ix, s, p, ext)) return 0
    const sec = Math.floor(now() / 1000), feed = sec - ix.late, rows = s.bars, dev = s.developing
    const close = closedSessionCloseUnix(feed, false)
    const least = close != null && ix.at < close + DONE_S.rth ? 1 : 0   // (one read too soon after the close can still change)
    let t = rows[rows.length - 1].t
    if (dev && endOf(dev.t, p) > feed) t = dev.t                        // (one its source has finished since is as old as the read: not held)
    else if (!dev && endOf(t, p) <= feed) {
      const read = ix.at - ix.late   // HALF-MADE, and finished since?
      if (endOf(t, p) > read || (sessionRunningAt(read, false) && t < startOf(read, p))) {
        if (rows.length < 2) return 1
        t = rows[rows.length - 2].t
      }
    }
    const n = barsBehindFrontier(t, p.tf, feed * 1000, { session: ext ? 'extended' : 'rth' })
    if (n >= 1) return n
    const opened = sessionOpen(feed * 1000, ext)
    return opened != null && t < opened ? 1 : least   // (the session's first candle: nothing of today is held, prefetch `_bucketsBehind`)
  }

  function done(ix, s, p, ext) {
    const sec = Math.floor(now() / 1000), close = closedSessionCloseUnix(sec - ix.late, false)   // (null while its regular session runs)
    if (close == null || !(ix.at >= close + (ext ? DONE_S.eth : DONE_S.rth))) return false
    const last = startOf(close - 1, p), newest = newestOf(s)
    // ⛔ (before the open only a copy that ENDS with that candle: SPX has nothing before 09:30 either, VIX trades from 03:15)
    const opened = ext ? sessionOpen((sec - ix.late) * 1000, true) : null
    return opened != null && opened > close ? newest === last : newest >= last
  }

  return { copy, same, behind, done }
}
