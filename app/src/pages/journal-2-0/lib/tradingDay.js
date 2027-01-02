// The trading day. Apart from the calendar's words and tints (calendar.js, which hands these on): an option trade's days need only this, and
// the Dashboard's Journal tile loads those.

// Intl resolves the Eastern offset for the instant it is handed, so this stays right across
// both daylight-saving changes. en-CA renders YYYY-MM-DD.
const ET_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * The Eastern TRADING day of a moment, as YYYY-MM-DD, or null.
 * Reads a leading `YYYY-MM-DD` string as that day, and a number as epoch seconds or
 * milliseconds. ⛔ Never `toISOString()` for this: UTC is already tomorrow from 8 pm Eastern
 * in summer and 7 pm in winter, which is when a trader reviews.
 * This is the ONE place that turns a moment into an Eastern day: `todayET` below, the chart
 * block's cutoff (`tsToAnchorDay`) and the plan panel's as-of day all answer through it.
 */
export function etDayOf(v) {
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const d = new Date(v > 10_000_000_000 ? v : v * 1000)
  return Number.isNaN(d.getTime()) ? null : ET_DAY.format(d)
}

const TYPED_DAY = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00))?$/
/** The trading day a trade closed on, as the server counts it: a day typed without a time (stored as midnight UTC) is that
 *  day, a moment is its day in New York. YYYY-MM-DD, or null. */
export function tradeDay(iso) {
  if (typeof iso !== 'string') return null
  if (TYPED_DAY.test(iso)) return iso.slice(0, 10)
  const at = Date.parse(iso)
  return Number.isNaN(at) ? null : ET_DAY.format(at)
}

/** Returns YYYY-MM-DD for "today" in America/New_York (consistent with backend).
 *  `now` is the instant to read (default: the clock), so a caller that already
 *  holds an instant gets its Eastern day from this ONE place. */
export function todayET(now = new Date()) {
  return ET_DAY.format(now)
}

/** The last day a trade can stand on: New York's today, or the next one where that has come already. It comes first where the member lives
 *  (Sydney, Tokyo, London after midnight), and for a coin, whose daily candle turns at midnight in London. The server takes them
 *  (timeutil.not_come_yet). Until 2027-01-02 the forms refused a member in Sydney their own today. */
export function lastTradeDay(now = new Date()) {
  const own = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  return [todayET(now), own, now.toISOString().slice(0, 10)].sort().at(-1)
}
