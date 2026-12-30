// Weeks run from Sunday to Saturday, like the month. A week has the ISO number of its Monday (the server's `_iso_week_bounds`), so an
// address with a week number keeps its trading days.
// Apart from the calendar's words and tints (calendar.js): its feed needs only these, and the Dashboard loads the feed.
const DAY_MS = 86400000
const utc = (date) => { const [y, m, d] = String(date).split('-').map(Number); return Date.UTC(y, m - 1, d) }
const isoDay = ms => new Date(ms).toISOString().slice(0, 10)
/** The Monday of week 1: the week that holds January 4. */
const firstMonday = (year) => { const at = Date.UTC(year, 0, 4); return at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS }

/** The week a YYYY-MM-DD day is in: `{ year, week }`. A Sunday opens the week of the Monday after it, and the first days
 *  of January can belong to last year's last week. */
export function weekOf(date) {
  const at = utc(date)
  const monday = at + (1 - new Date(at).getUTCDay()) * DAY_MS
  const year = new Date(monday + 3 * DAY_MS).getUTCFullYear()
  return { year, week: Math.round((monday - firstMonday(year)) / (7 * DAY_MS)) + 1 }
}
/** 52, or 53 in a long year (2026). */
export const weeksIn = year => Math.round((firstMonday(year + 1) - firstMonday(year)) / (7 * DAY_MS))
/** The seven days of a week, Sunday first. */
export const weekDays = (year, week) => Array.from({ length: 7 }, (_, i) => isoDay(firstMonday(year) + ((week - 1) * 7 + i - 1) * DAY_MS))
