// app/src/data/deviceStore/fresh.js — is a device copy recent enough to be a chart's whole first frame?
//
// Every device copy carries `through`: the unix second up to which it is complete (engine.js: the end of
// its seed's as-of day, or of the newest minute the live overlay applied; live.js holds only complete
// buckets). The handoff paints a device copy at once only when this says it is fresh
// (barStore/prefetch.devicePaints), for EVERY timeframe:
//   * during the regular session: complete through the last DEVICE_FRESH_MS (2 minutes). `through` is the
//     last CLOSED MINUTE the overlay applied (live.js), whatever the timeframe: a 5m-60m copy holding every
//     complete bucket passes mid-session and paints them; the forming bucket is not in it, and the server's
//     answer only adds it (store.deviceLive L1/L2). D passes THIS check too, but never paints mid-session: its
//     copy lacks today's developing bar, so the store's status rule refuses it (L6), and the server's answer
//     carries that bar. (W and M come from the device only from a WHOLE D copy whose period in progress is known:
//     resample.deriveServed, zero-network PR 3.3; their `through` is the D copy's.)
//   * outside it: complete through the end of the last closed session (intraday: its regular close, 13:00
//     on an NYSE early-close day; D/W/M: the end of that day, when its daily bar is whole, or, on the evening of
//     today's session, recent by the session's own D bound once past the close's settle: `dailyEveningFresh`).
// Small on purpose: barStore/prefetch.js imports it.

import { etDateLabel, etMinuteOfDay, fromChartTime } from '../../components/chart/barTime'
import { earlyCloseOn } from '../../lib/marketClock/nyseCalendar'
import { DAILY_CLOSE_SETTLE_MS, DAILY_TODAY_MAX_AGE_MS, sessionRunningAt, closedSessionCloseUnix, expectedDailyTailForPaintET } from '../../utils/marketSession'
import { prevSessionISO, sessionISO } from './sessions'

export const DEVICE_FRESH_MS = 120_000
const RTH_OPEN_MIN = 570
const DATE_TFS = new Set(['D', 'W', 'M'])

/** ET minute of the regular close of session `iso` (13:00 on an early-close day). */
export function closeMinuteOf(iso) {
  const e = earlyCloseOn(iso)
  return e ? e.closeHour * 60 + e.closeMinute : 960
}

const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000

// ⛔ (2026-12-08) NO DEFAULT CLOCK. Both rules below take the time from their caller, who reads the SERVER'S clock
// (lib/serverClock.serverNow: the bar store's registry, prefetch, persist, the chart). A default `Date.now()` was the
// member's clock, 48 s fast on the bench PC: a copy read 48 s older than it was, and a bucket began 48 s early. A
// caller that names no time gets "no": never fresh, never in session (the server's answer is waited for, as before).

/** Is the regular session open at `nowMs` (a session day, 09:30 to its close: 13:00 on an early-close day)? */
export function inRegularSession(nowMs) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false
  const nowSec = Math.floor(nowMs / 1000)
  const today = etDateLabel(nowSec)
  const mod = etMinuteOfDay(nowSec)
  return !!sessionISO(today) && mod >= RTH_OPEN_MIN && mod < closeMinuteOf(today)
}

/**
 * ⭐ (2026-12-10) IS A LOCAL W / M COPY (no server answer yet) TOO OLD TO BE A CHART'S FIRST FRAME? `savedAtMs` is when it was
 * written (a device copy's: its `through`). ONE rule for the chart (useBarSnapshotBars `_wmBehind`), the switch
 * (prefetch.dailyCopyRefused) and the device read (persist `_savedWm`). The newest week or month lacks trading it must hold:
 *   * in the regular session: written longer ago than the daily's own bound (DAILY_TODAY_MAX_AGE_MS)
 *   * outside it: written before the last session's close (+ DAILY_CLOSE_SETTLE_MS, the daily's own settle: before it the
 *     close may still change). ⛔ NEVER deviceCopyFresh's "the whole day" (midnight UTC): nothing saved between the close and
 *     19:00 ET passed, and Friday's 17:00 copy was refused all weekend.
 * A copy with no saved time, or no clock: too old (the server's answer is waited for).
 * `settleMs`: how long after a close the day may still change, where that is not the daily's own (answeredDayBehind, an index).
 */
export function savedWmBehind(savedAtMs, nowMs, settleMs = DAILY_CLOSE_SETTLE_MS) {
  if (typeof savedAtMs !== 'number' || !Number.isFinite(savedAtMs)) return true
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return true
  if (inRegularSession(nowMs)) return nowMs - savedAtMs > DAILY_TODAY_MAX_AGE_MS
  const nowSec = Math.floor(nowMs / 1000)
  const today = etDateLabel(nowSec)
  const last = sessionISO(today) && etMinuteOfDay(nowSec) >= closeMinuteOf(today) ? today : prevSessionISO(today)
  if (!last) return true
  return savedAtMs < fromChartTime(dayUnix(last) + closeMinuteOf(last) * 60) * 1000 + settleMs
}

/**
 * ⭐ (2026-12-30, pressSwitch `dayReturn`) IS THE SERVER'S OWN D / W / M ANSWER, HELD SINCE THIS PAGE READ IT, FROM BEFORE THE LAST CLOSE?
 * Read at 15:40 and shown at 17:05 its newest candle is 15:40's, not the day's; on Saturday, and on Monday before the open, still.
 * `answeredAtMs`: when the server last answered it (network.lastAnsweredAt); not known: not questioned.
 *   * outside the regular session: answered before the last session's close + DAILY_CLOSE_SETTLE_MS (savedWmBehind, the saved copies' own rule)
 *   * in it: the same, of the session BEFORE it (a page left open overnight: its last closed day is not the final one). Never for an
 *     answer of the same session: a press does not wait there, its candle takes the page's newer price (useBarSnapshotBars `_withDay`)
 *   * in the first DAILY_CLOSE_SETTLE_MS after the close, where the close may still move, an answer is good for
 *     DAILY_TODAY_MAX_AGE_MS: a member who arrows back and forth asks once in that time, not at every press. `ahead` (a warm): not
 *     then, the switch itself asks; its one ask is the settled close.
 * `settleMs`: an index's day is corrected once more half an hour after the close, so its five minutes are 45 (barStore/indexFeed
 * daySettleMs). In a time that long a warm asks as the switch does, or every press in it on a name the page expected would wait.
 * `againMs`: the later times after the close from which an index's day is asked for once more (barStore/indexFeed dayAgainMs): an answer from before
 * the last of them that has passed is behind, for a press and for a warm. Between two of them an answer is good.
 * `openMs`: how long after today's open the server may still have no candle of today for an index (barStore/indexFeed dayOpensMs). The page has no price of an index
 * to draw that candle with, so in the session its answer from before the open is behind too. In those first minutes an answer is good for DAILY_TODAY_MAX_AGE_MS,
 * at their end one from within them is asked for once more, and from then on one is good for `goodMs`, until the close (barStore/indexFeed dayGoodMs).
 */
export function answeredDayBehind(answeredAtMs, nowMs, { ahead = false, settleMs = DAILY_CLOSE_SETTLE_MS, againMs = [], openMs = 0, goodMs = Infinity } = {}) {
  if (!Number.isFinite(answeredAtMs) || !Number.isFinite(nowMs)) return false
  // (as of the minute before today's open: savedWmBehind names the session before it there)
  const at = inRegularSession(nowMs) ? nowMs - (etMinuteOfDay(Math.floor(nowMs / 1000)) - RTH_OPEN_MIN + 1) * 60_000 : nowMs
  if (againMs.some((ms) => !savedWmBehind(at, at, ms) && savedWmBehind(answeredAtMs, at, ms))) return true
  const open = (Math.floor(at / 60_000) + 1) * 60_000   // (today's, in the session)
  if (at < nowMs && openMs > 0) return answeredAtMs < (nowMs < open + openMs ? Math.max(open, nowMs - DAILY_TODAY_MAX_AGE_MS) : Math.max(open + openMs, nowMs - goodMs))
  if (at < nowMs) return savedWmBehind(answeredAtMs, at, settleMs)
  if (!savedWmBehind(answeredAtMs, nowMs, settleMs)) return false
  if (!savedWmBehind(nowMs, nowMs, settleMs)) return true
  return (!ahead || settleMs > DAILY_CLOSE_SETTLE_MS) && nowMs - answeredAtMs > DAILY_TODAY_MAX_AGE_MS
}

/**
 * @param {number} through   unix s the copy is complete up to
 * @param {string} tf        store tf ('1' ... '60', 'D', 'W', 'M')
 * @param {number} nowMs    the SERVER'S time now (lib/serverClock.serverNow), never the member's clock
 * @param {object} [o]
 * @param {boolean} [o.extended]  an intraday copy judged for an EXTENDED view: the last 2 minutes while 04:00 to the extended
 *                          close runs, else through the last extended close (20:00, or 17:00 on an early-close day)
 */
export function deviceCopyFresh(through, tf, nowMs, { extended = false } = {}) {
  if (typeof through !== 'number' || !Number.isFinite(through)) return false
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false
  const nowSec = Math.floor(nowMs / 1000)
  if (extended && !DATE_TFS.has(String(tf))) {
    if (sessionRunningAt(nowSec, true)) return through * 1000 >= nowMs - DEVICE_FRESH_MS
    const end = closedSessionCloseUnix(nowSec, true)
    return end != null && through >= end
  }
  const today = etDateLabel(nowSec)
  const mod = etMinuteOfDay(nowSec)
  const close = closeMinuteOf(today)
  if (inRegularSession(nowMs)) {
    // ⛔ D/W/M: NEVER FRESHER THAN THE CHART WILL PAINT (review of #2407). The chart has its own age rule for a
    // today-dated daily bar (marketSession.isDailyTodayBarStaleForPaint, read with the copy's saved time, which
    // is this `through`): DAILY_TODAY_MAX_AGE_MS. A daily copy older than that and inside DEVICE_FRESH_MS was
    // committed by the handoff and then refused by the chart: a blank chart. The chart's bound, by name.
    const maxAge = DATE_TFS.has(String(tf)) ? Math.min(DEVICE_FRESH_MS, DAILY_TODAY_MAX_AGE_MS) : DEVICE_FRESH_MS
    return through * 1000 >= nowMs - maxAge
  }
  const last = sessionISO(today) && mod >= close ? today : prevSessionISO(today)
  if (!last) return false
  const closeUnix = fromChartTime(dayUnix(last) + closeMinuteOf(last) * 60)   // the regular close of that session
  if (!DATE_TFS.has(String(tf))) return through >= closeUnix
  if (through >= dayUnix(last) + 86400) return true               // the whole day (the seed's own stamp)
  return dailyEveningFresh(through, closeUnix, nowMs)
}

/**
 * ⭐ (2026-12-30) IS A D / W / M COPY LAST NIGHT'S: complete through the last session BEFORE today (ET)? That is the newest nightly
 * pack there can be, all day long, the session included, where `deviceCopyFresh` refuses the same copy for lacking today's bar.
 * ⛔ NOT A RULE FOR PAINTING. It says only that what the copy SAYS of its series (where it starts: persist.wholeStart) is last
 * night's word and not an older night's. No number, no clock: no.
 */
export function deviceCopyOfLastNight(through, nowMs) {
  if (typeof through !== 'number' || !Number.isFinite(through)) return false
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false
  const last = prevSessionISO(etDateLabel(Math.floor(nowMs / 1000)))
  return !!last && through >= fromChartTime(dayUnix(last) + closeMinuteOf(last) * 60)
}

/**
 * ⭐ (2026-12-23, boards brief B2: 28 normal-PC board misses a D/W/M member refused `not-fresh` at 18:39-19:04 ET) THE
 * EVENING OF TODAY'S SESSION: A D / W / M COPY HOLDING THE SERVER'S OWN DAY ROW, AS RECENT AS THE SESSION'S OWN BOUND.
 * After the close the device's D copy is the seed through the last session plus today's row from the minute frames (live.js:
 * the server's own day row, `forming: 'D'` until the 20:00 end of the D bucket), complete through the newest frame. The
 * whole-day rule above wants the stamp at the UTC midnight after the session: 19:00 ET in winter, 20:00 in summer, a
 * timezone artifact, not a fact about the row. So from 16:00 until then every D / W / M switch to a name not opened today
 * waited on the server, although the device held the very row /api/bars appends, while from 19:00 (winter) the SAME copy
 * painted. In between it is fresh exactly as during the session (the D branch above): within the chart's own age bound for a
 * today-dated daily bar (DAILY_TODAY_MAX_AGE_MS), and only once complete past the close + DAILY_CLOSE_SETTLE_MS (the
 * closing cross: the settle every daily rule uses, savedWmBehind and marketSession.isDailyTodayCloseProvisionalForPaint).
 * ⛔ NOTHING ELSE IS LOOSENED. A copy WITHOUT today's row (the seed alone, the overlay's rollup path, `noDayRow`) passes this
 * clock rule as it does mid-session and is refused by the store's status rule (status.js: its tail is behind
 * expectedDailyTailForPaintET, today once the session closed: PROVISIONAL), as before. A stalled feed (no frame for 90 s)
 * or a page whose overlay is another day's fails here: the server's answer is waited for, as before. (Only today's
 * evening can pass it: a copy as recent as the bound on a later day is past the whole-day stamp already.) ⛔ IT IS NOT A
 * FINAL ROW, AND MUST NOT BE MADE ONE. It is the very row bars-api serves at that moment: the snapshot `day` row, which bars-api
 * REWRITES on every poll from the open to 20:00 ET (after-hours prints move it, its volume above all: #6190 measured KO's
 * volume 12% off the final and 94% of 200 tickers changed after the close), delivered in every frame's DAILY section and
 * marked `forming: 'D'` until the 20:00 end of the D bucket (live.js). So the store files it as the DEVELOPING bar, exactly
 * the mid-session contract: it may trail /api/bars by one poll plus one frame, and a later change reaches the chart through
 * the answer and the live path, as any forming bar's (a live move, never a staged paint). The FINAL row is the vendor's
 * grouped daily from ~20:10 ET, which only the nightly pack (or #6190's evening D) carries, under the whole-day rule above.
 * (Half day: the frames stop at the 17:00 extended close, so this passes 13:05 to ~17:01 only; from then until 00:00 UTC
 * the copy is refused again and the server answers, as before.)
 */
function dailyEveningFresh(through, closeUnix, nowMs) {
  if (through * 1000 < closeUnix * 1000 + DAILY_CLOSE_SETTLE_MS) return false
  return through * 1000 >= nowMs - Math.min(DEVICE_FRESH_MS, DAILY_TODAY_MAX_AGE_MS)
}

/**
 * ⭐ (2026-12-29) IS A D COPY WHOSE NEWEST ROW IS BEFORE THE PAINT FRONTIER THE SERVER'S WHOLE DAILY NOW? A ticker that did not
 * trade in the last session: its copy lacks no bar, yet its last day is not the one every daily rule expects, so each of
 * them refused it and the switch waited for the server to send the same rows (5 of 75 cold misses, 2026-12-29).
 * Only the build's own word proves it (`dayOk`, engine.js `_dayOkOf`): the server was asked for this ticker once the pack of
 * that session was out, and its newest row was this copy's. ⛔ The pack alone proves nothing (KAZR, LVWR: the server held a
 * row for a day their packs lacked), and the word is for ONE day: the frontier's. From the next session's open the
 * frontier is that session's day, and the server answers, as before.
 * @param {{tailISO:string, through:number|null, dayOk?:string|null}} copy
 * @param {number} nowMs  the SERVER'S time (lib/serverClock.serverNow); none: false
 */
export function deviceDayProven({ tailISO, through, dayOk = null } = {}, nowMs) {
  if (typeof dayOk !== 'string' || typeof tailISO !== 'string' || tailISO.length < 10) return false
  if (typeof through !== 'number' || !Number.isFinite(through)) return false
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false
  const frontier = expectedDailyTailForPaintET(nowMs)
  return dayOk === frontier && tailISO.slice(0, 10) < frontier && through >= dayUnix(frontier) + 86400
}
