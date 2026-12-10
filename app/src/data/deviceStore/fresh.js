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
//     on an NYSE early-close day; D/W/M: the end of that day, when its daily bar is whole).
// Small on purpose: barStore/prefetch.js imports it.

import { etDateLabel, etMinuteOfDay, fromChartTime } from '../../components/chart/barTime'
import { earlyCloseOn } from '../../lib/marketClock/nyseCalendar'
import { DAILY_CLOSE_SETTLE_MS, DAILY_TODAY_MAX_AGE_MS, sessionRunningAt, closedSessionCloseUnix } from '../../utils/marketSession'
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
 */
export function savedWmBehind(savedAtMs, nowMs) {
  if (typeof savedAtMs !== 'number' || !Number.isFinite(savedAtMs)) return true
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return true
  if (inRegularSession(nowMs)) return nowMs - savedAtMs > DAILY_TODAY_MAX_AGE_MS
  const nowSec = Math.floor(nowMs / 1000)
  const today = etDateLabel(nowSec)
  const last = sessionISO(today) && etMinuteOfDay(nowSec) >= closeMinuteOf(today) ? today : prevSessionISO(today)
  if (!last) return true
  return savedAtMs < fromChartTime(dayUnix(last) + closeMinuteOf(last) * 60) * 1000 + DAILY_CLOSE_SETTLE_MS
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
  const need = DATE_TFS.has(String(tf))
    ? dayUnix(last) + 86400                                       // the whole day (the seed's own stamp)
    : fromChartTime(dayUnix(last) + closeMinuteOf(last) * 60)     // the regular close of that session
  return through >= need
}
