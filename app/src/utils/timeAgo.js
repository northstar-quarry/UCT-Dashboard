/**
 * The age and Eastern-time helpers the older screens import.
 *
 * ROUND-2 (Lane CTX): ONE style for each.
 *   • An age is `lib/presentation/relativeTime` ("just now", "5m ago", "2h ago", "3d ago"): `timeAgo` and
 *     `timeAgoShort` are that one function (the bell's "5m" and the "45s ago" are gone).
 *   • A clock time says "ET", never "EDT"/"EST" (`lib/presentation/marketTime`, the market's clock, read the same in
 *     July and December): formatET / formatETTime / formatETDate / formatETFull write through it.
 * Accepts unix seconds, unix ms, a Date or an ISO string; '' for anything that is not a time.
 * ⛔ The always-loaded bell imports relativeTime directly, not this file, so marketTime stays off the first open.
 */
import { relativeTime } from '../lib/presentation/relativeTime'
import { etDate, etDateTime, etDayKey, etTime, toInstant } from '../lib/presentation/marketTime'

export function timeAgo(ts) {
  return relativeTime(ts)
}

/**
 * Format a unix timestamp as a short Eastern-time absolute string.
 *
 *   Same ET day: "9:32 AM ET"   (the same label in July and December)
 *   Earlier day: "May 25, 9:32 AM ET"  ("May 25, 2025, 9:32 AM ET" in another year)
 *
 * Used by the catalyst table to show per-row synthesis time. Trading
 * clock is ET, so we always render in America/New_York regardless of
 * the user's locale.
 */
export function formatET(ts) {
  const d = toInstant(ts)
  if (!d) return ''
  return etDayKey(d) === etDayKey(new Date()) ? etTime(d) : etDateTime(d)
}

/**
 * Always render just the time-of-day in ET: "9:32 AM ET".
 * Unlike formatET, never includes the date — use for "Updated 9:32 AM ET"
 * or "Last refresh: 9:32 AM ET" displays.
 */
export function formatETTime(ts) {
  return etTime(toInstant(ts))
}

/**
 * Always render just the date in ET: "May 25, 2026".
 * Use for date-only displays where time isn't meaningful (e.g. "as of May 25").
 */
export function formatETDate(ts) {
  return etDate(toInstant(ts), { year: 'always' })
}

/**
 * Full date + time in ET: "May 25, 2026, 9:32 AM ET".
 * Use for tooltips, audit logs, or anywhere unambiguous absolute is required.
 */
export function formatETFull(ts) {
  return etDateTime(toInstant(ts), { year: 'always' })
}

/** The same age as `timeAgo` (it was the bell's "now / 5m"; one style now). */
export function timeAgoShort(ts) {
  return relativeTime(ts)
}
