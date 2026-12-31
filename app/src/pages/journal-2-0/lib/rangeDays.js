// The days a date range stands for, as the server counts them (widget_engine/plan.py resolve_range): New York days, both ends counted,
// weeks from Monday. A board keeps a range by its name; a page keeps two days in its address. Pure.
// The same cases are read by this file's test and by tests/test_journal_board_catalogue.py: rangeDays.cases.json.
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

/** `[from, to]` for a range by its name, or null for one that two days cannot say ("All time", "Last 20 trades"). */
export function rangeDays(range, today = todayET()) {
  const from = Object.hasOwn(FROM, range) ? FROM[range] : null
  if (!from) return null
  const [y, m, d] = today.split('-').map(Number)
  return [from(y, m - 1, d), today]
}

/** The name of the range that says the same as two days, or 'all': no days are all time, and so are days that no range can say. `now`: the
 *  range chosen already, which stays when it says the same (on a Monday "Today" and "This week" are one day). */
export function rangeOf(from, to, now = null, today = todayET()) {
  if (!from || (to && to < today)) return 'all'
  const says = range => rangeDays(range, today)?.[0] === from
  return says(now) ? now : Object.keys(FROM).find(says) || 'all'
}
