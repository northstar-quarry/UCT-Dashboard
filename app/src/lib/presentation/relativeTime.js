// app/src/lib/presentation/relativeTime.js
//
// ─── ONE RELATIVE TIME: "just now", "5m ago", "2h ago", "3d ago" ────────────────────────────────────────────────
//
// Top-tier audit round 2 §1 ("Relative time", PARTIAL): some screens wrote "5m ago" (utils/timeAgo, Pick up), others
// "5m" (the bell, Today, the news model) and "now" vs "45s ago" under a minute. Every phone and desktop surface that
// shows an age now writes it here, in one style, the one Robinhood and TradingView use:
//
//   under a minute (or a clock a little ahead)  "just now"
//   under an hour                               "5m ago"
//   under a day                                 "2h ago"
//   after that                                  "3d ago"
//
// A surface that wants a DATE once a story is old (the news feeds, past `ageDays`) writes that date through
// `marketTime.etDate`; this file has no dates and no imports, because the always-loaded bell (AlertBell, entry chunk,
// the Notebook's first open) uses it.
// ⛔ Absolute times are `marketTime.js` ("9:32 AM ET"), never here. Rail: `relativeTime.census.test.js`.

/** Epoch ms of `t` (a Date, epoch ms, epoch SECONDS when under 1e12, or an ISO / "YYYY-MM-DD HH:MM:SS" string), or NaN. */
export function toMs(t) {
  if (t instanceof Date) return t.getTime()
  if (typeof t === 'number') return Number.isFinite(t) ? (t < 1e12 ? t * 1000 : t) : NaN
  if (typeof t === 'string' && t.trim()) return Date.parse(t.trim().replace(/^(\d{4}-\d\d-\d\d) /, '$1T'))
  return NaN
}

/** Whole days since `t` (0 for a future time), or null. */
export function ageDays(t, now = Date.now()) {
  const ms = toMs(t)
  return Number.isFinite(ms) ? Math.max(0, Math.floor((toMs(now) - ms) / 86400000)) : null
}

/** "just now" / "5m ago" / "2h ago" / "3d ago"; '' when `t` is not a time. */
export function relativeTime(t, now = Date.now()) {
  const ms = toMs(t)
  if (!Number.isFinite(ms)) return ''
  const mins = Math.floor((toMs(now) - ms) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}
