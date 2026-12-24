// app/src/lib/presentation/marketTime.js
//
// ─── MARKET DATES AND TIMES: en-US, AMERICA/NEW_YORK, "ET" ──────────────────────────────────────────────────────
//
// Top-tier audit round 2 §1 (Lane F): the phone screens wrote dates with `toLocale*(undefined, …)` and the device's
// clock, so a phone set to German read "25.02.2026, 14:32" and a phone in California filed a 10 PM ET story under the
// wrong "Today". A quote, an alert and a news story happen at a MARKET time: every phone screen now writes it here,
// in New York time, in US form, and says "ET" wherever a clock time is shown (Robinhood and TradingView both do).
//
//   etTime(t)           "9:32 AM ET"
//   etDate(t)           "Feb 25"  ("Feb 25, 2025" when not this ET year)
//   etDateTime(t)       "Feb 25, 9:32 AM ET"  ("Feb 25, 2025, 9:32 AM ET" when not this ET year)
//   etDayLabel(t, now)  "Today" / "Yesterday" / "Feb 25", by the ET calendar day
//   etDayKey(t)         "2026-02-25", the ET calendar day (for grouping and comparing)
//   etHour(t)           0-23 in ET
//   etEndOfDay(t)       the instant 11:59:59 PM ET on t's ET day (an alert's "Ends today"; the server's bare date)
//   etLongDate(t)       "Tuesday, December 22"
//   calendarDate(iso)   "Feb 25" from a server's 'YYYY-MM-DD' (a day, not an instant: never shifted by a zone)
//
// `t` is a Date, epoch MILLISECONDS or SECONDS (a number under 1e12 is seconds), or an ISO string. Anything that is
// not a real instant returns the `absent` option ('' by default), never "Invalid Date".
//
// ⛔ "ET", NEVER "EDT"/"EST": the label names the market's clock, which a member reads the same in July and December.
// ⛔ Relative times ("5m", "2h ago") are not here and stay relative: `utils/timeAgo.js` and the news model own them.
// Pure; the Intl formatters are built once per shape.

import { LOCALE, MARKET_TIME_ZONE } from './presentationPrimitives'

/** The instant in `t`, or null. */
export function toInstant(t) {
  let d = null
  if (t instanceof Date) d = t
  else if (typeof t === 'number' && Number.isFinite(t)) d = new Date(t < 1e12 ? t * 1000 : t)
  else if (typeof t === 'string' && t.trim()) d = new Date(t)
  return d && Number.isFinite(d.getTime()) ? d : null
}

const SHAPES = {
  time: { hour: 'numeric', minute: '2-digit', hour12: true },
  monthDay: { month: 'short', day: 'numeric' },
  monthDayYear: { month: 'short', day: 'numeric', year: 'numeric' },
  parts: { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' },
  longDate: { weekday: 'long', month: 'long', day: 'numeric' },
  // A calendar date is a day, not an instant: it is written in UTC, where its midnight sits, never shifted.
  utcMonthDay: { month: 'short', day: 'numeric', timeZone: 'UTC' },
  utcMonthDayYear: { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' },
}
const formats = {}
function fmt(shape) {
  return formats[shape] || (formats[shape] = new Intl.DateTimeFormat(LOCALE, { timeZone: MARKET_TIME_ZONE, ...SHAPES[shape] }))
}

function etParts(d) {
  const out = {}
  for (const p of fmt('parts').formatToParts(d)) out[p.type] = p.value
  return { year: out.year, month: out.month, day: out.day, hour: Number(out.hour) % 24 }
}

/** The ET calendar day of `t`, "YYYY-MM-DD", or `absent`. */
export function etDayKey(t, { absent = '' } = {}) {
  const d = toInstant(t)
  if (!d) return absent
  const p = etParts(d)
  return `${p.year}-${p.month}-${p.day}`
}

/** The ET hour of `t`, 0-23, or null. */
export function etHour(t) {
  const d = toInstant(t)
  return d ? etParts(d).hour : null
}

/** "9:32 AM ET". `zone: false` drops the label, for a line that already says ET once. */
export function etTime(t, { zone = true, absent = '' } = {}) {
  const d = toInstant(t)
  if (!d) return absent
  const text = fmt('time').format(d)
  return zone ? `${text} ET` : text
}

const sameEtYear = (d, now) => {
  const n = toInstant(now)
  return !n || etParts(d).year === etParts(n).year
}

/** "Feb 25", or "Feb 25, 2025" when `t` is not in `now`'s ET year. `year: 'always'` always names it. */
export function etDate(t, { now = new Date(), year = 'auto', absent = '' } = {}) {
  const d = toInstant(t)
  if (!d) return absent
  return fmt(year === 'always' || (year === 'auto' && !sameEtYear(d, now)) ? 'monthDayYear' : 'monthDay').format(d)
}

/** "Feb 25, 9:32 AM ET" (with the year when it is not `now`'s ET year). */
export function etDateTime(t, { now = new Date(), year = 'auto', absent = '' } = {}) {
  const d = toInstant(t)
  if (!d) return absent
  return `${etDate(d, { now, year })}, ${etTime(d)}`
}

/** "Tuesday, December 22": the market's day, spelled out (a page heading). */
export function etLongDate(t, { absent = '' } = {}) {
  const d = toInstant(t)
  return d ? fmt('longDate').format(d) : absent
}

/**
 * A CALENDAR date the server sends as 'YYYY-MM-DD' (an earnings day, a session): "Feb 25", or "Feb 25, 2027" when it
 * is not `now`'s ET year. A day, not an instant, so no zone can move it to the day before.
 */
export function calendarDate(iso, { now = new Date(), absent = '' } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof iso === 'string' ? iso : '')
  if (!m) return absent
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return absent
  const n = toInstant(now)
  const sameYear = !n || etParts(n).year === m[1]
  return fmt(sameYear ? 'utcMonthDay' : 'utcMonthDayYear').format(d)
}

/** Whole ET calendar days from `t`'s day to `now`'s day (0 = the same ET day, 1 = yesterday), or null. */
export function etDaysAgo(t, now = new Date()) {
  const a = etDayKey(t)
  const b = etDayKey(now)
  if (!a || !b) return null
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
}

/** "Today", "Yesterday", else `etDate` ("Feb 25" / "Feb 25, 2025"), by the ET calendar day. */
export function etDayLabel(t, now = new Date(), { absent = '' } = {}) {
  const ago = etDaysAgo(t, now)
  if (ago == null) return absent
  if (ago === 0) return 'Today'
  if (ago === 1) return 'Yesterday'
  return etDate(t, { now })
}

/**
 * The last second of `t`'s ET calendar day, 11:59:59 PM in New York, as a Date (null for no instant). What an alert's
 * "Ends today" means, whatever zone the phone is set to, and what the server reads a bare 'YYYY-MM-DD' expiry as
 * (`api/services/watchlist_alert_service.utc_iso`); both are railed on one table, `__fixtures__/etEndOfDay.json`.
 * New York is UTC-4 or UTC-5 at that hour (a DST switch happens at 2 AM, never near midnight): the offset whose
 * reading is that day's 23h is the one.
 */
export function etEndOfDay(t) {
  const key = etDayKey(t)
  if (!key) return null
  const base = Date.parse(`${key}T23:59:59Z`)
  for (const h of [4, 5]) {
    const d = new Date(base + h * 3600e3)
    if (etDayKey(d) === key && etHour(d) === 23) return d
  }
  return null
}
