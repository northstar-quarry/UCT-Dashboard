// app/src/components/chart/engine/__tests__/vendorHarness/captureClock.js
//
// WHAT TIME IT WAS WHEN A CAPTURE WAS TAKEN, for the one bar state that needs it: a day's, a week's or a month's bar has
// closed and TradingView still says `barstate.isconfirmed` = false, until 20:00 New York on its last session (0 at 19:59:41
// and 1 at 20:00:17 on 2026-12-23; 17:00 on an early-close day is the same four hours after the close, not a reading). The
// server tells the page this (`newest_bar_unconfirmed`); here the capture's own stamp does.
import { closeTime, covers, isTradingDay } from '../../../../../lib/marketClock/sessionCalendar.js'

const AFTER_CLOSE_MS = 4 * 3600 * 1000
const NY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
const plusDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/** The last session of the day, week or month `iso` is in, or null outside the calendar. */
export function lastSessionOf(iso, tf) {
  let end = iso
  if (tf === 'W') end = plusDays(iso, (12 - new Date(`${iso}T12:00:00Z`).getUTCDay()) % 7)                 // that Friday
  if (tf === 'M') end = plusDays(`${iso.slice(0, 8)}01`, 31).slice(0, 8) + '01', end = plusDays(end, -1)   // the month's last day
  for (let k = 0; k < 10 && end >= iso; k += 1, end = plusDays(end, -1)) {
    if (!covers(end)) return null
    if (isTradingDay(end)) return end
  }
  return null
}

/** Had TradingView not confirmed this capture's newest bar when it was taken? A US listing's D, W or M chart only. */
export function newestBarUnconfirmedAt(capture, tf) {
  if (!['D', 'W', 'M'].includes(tf) || capture.newestBarIsForming !== false) return false
  const session = String((capture.symbol && (capture.symbol.session_display || capture.symbol.session)) || '')
  if (session && !/^(0930-1600|0400-2000)/.test(session)) return false
  if (!/^(NYSE|NASDAQ|AMEX|BATS|CBOE|NYSE Arca)\b/i.test(String((capture.symbol && (capture.symbol.pro_name || capture.symbol.exchange)) || ''))) return false
  const taken = Date.parse(capture.capturedAtUTC || '')
  const rows = (capture.bars && capture.bars.rows) || []
  if (!Number.isFinite(taken) || !rows.length) return false
  const day = lastSessionOf(NY.format(new Date(rows[rows.length - 1][0] * 1000)), tf)
  const close = day && closeTime(day)
  return !!close && taken < close.getTime() + AFTER_CLOSE_MS
}
