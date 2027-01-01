// The days a date range stands for, as the server counts them (widget_engine/plan.py resolve_range): New York days, both ends counted,
// weeks from Monday. A board keeps a range by its name, or as two days of the member's own; a page keeps two days in its address. Pure.
// The same cases are read by this file's test and by tests/test_journal_board_catalogue.py: rangeDays.cases.json.
import { dateWord } from '../../../lib/journal-2-0/format'
import { todayET } from './tradingDay'

const dayOf = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)      // a day or month past its end counts on
// The first day of each range that has one, in the order of the boards' menu. Every one of them ends today.
const FROM = Object.freeze({
  today: dayOf,
  this_week: (y, m, d) => dayOf(y, m, d - (new Date(Date.UTC(y, m, d)).getUTCDay() + 6) % 7),
  last_7d: (y, m, d) => dayOf(y, m, d - 6),
  this_month: (y, m) => dayOf(y, m, 1),
  last_30d: (y, m, d) => dayOf(y, m, d - 29),
  last_90d: (y, m, d) => dayOf(y, m, d - 89),
  this_quarter: (y, m) => dayOf(y, m - (m % 3), 1),
  ytd: y => dayOf(y, 0, 1),
  last_12m: (y, m, d) => dayOf(y - 1, m, (m === 1 && d === 29 ? 28 : d) + 1),
})

const DAY = '(?:19[7-9]\\d|20\\d\\d)-\\d\\d-\\d\\d'      // a year half typed ("0202") is none yet
const OWN = new RegExp(`^(${DAY})?\\.\\.(${DAY})?$`)
const exists = day => !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day      // there is no February 30

/** Two days of the member's own, "2026-03-01..2026-03-31", as `[from, to]`, or null for anything else. Without its first day (null) it begins
 *  with the first trade, without its last it ends today, whatever day that is. */
export function ownDays(range) {
  const own = typeof range === 'string' ? OWN.exec(range) : null
  const from = own?.[1] || null, to = own?.[2] || null
  return [from, to].some(Boolean) && [from, to].every(day => !day || exists(day)) && !(from && to && from > to) ? [from, to] : null
}
/** Two days as such a range, or null when they are none: no day at all, half a one, or the first after the last. */
export const ownRange = (from, to) => { const range = `${from || ''}..${to || ''}`; return ownDays(range) && range }
/** In words: "Mar 1 to Mar 31", with the year when it is not this one, "From Mar 1", "Until Mar 31". */
export function ownWords(range, today = todayET()) {
  const [from, to] = ownDays(range)
  const thisYear = Number(today.slice(0, 4))
  if (!from || !to) return from ? `From ${dateWord(from, thisYear)}` : `Until ${dateWord(to, thisYear)}`
  if (from === to) return dateWord(from, thisYear)
  // Both in one year: it is said once, at the end.
  return `${dateWord(from, from.slice(0, 4) === to.slice(0, 4) ? Number(to.slice(0, 4)) : thisYear)} to ${dateWord(to, thisYear)}`
}

/** `[from, to]` for a range, or null for one that two days cannot say ("All time", "Last 20 trades"). */
export function rangeDays(range, today = todayET()) {
  const own = ownDays(range)
  if (own) return own
  const from = Object.hasOwn(FROM, range) ? FROM[range] : null
  if (!from) return null
  const [y, m, d] = today.split('-').map(Number)
  return [from(y, m - 1, d), today]
}

/** The ranges a page of the Journal offers by name (components/scope/ScopeBar.jsx). */
export const PAGE_RANGES = Object.freeze(['today', 'last_7d', 'last_30d', 'last_90d', 'ytd'])
/** The range that says the same as two days: one with a name when there is one, else the two days themselves. No days are all time. `now`: the
 *  range chosen already, which stays when it says the same (on a Monday "Today" and "This week" are one day). Then the names a page offers:
 *  two days come from there, and in January "Year to date" and "This month" are the same days until February. */
export function rangeOf(from, to, now = null, today = todayET()) {
  const own = ownRange(from, to)
  if (own && own === now) return now
  const untilToday = !to || to >= today
  if (!from && untilToday) return 'all'
  const says = range => untilToday && Object.hasOwn(FROM, range) && rangeDays(range, today)[0] === from
  return says(now) ? now : [...PAGE_RANGES, ...Object.keys(FROM)].find(says) || own || 'all'
}
